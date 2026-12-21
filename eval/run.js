// Eval harness (G1): replays the sample customer conversations through the real
// agent against an in-process mock TMS, then checks the outcome and the TMS state.
//
//   npm run eval                      all 300 conversations
//   npm run eval -- --limit 50        first 50
//   npm run eval -- --chaos           with random 500s and lost write responses
//   npm run eval -- --no-llm          force the rule-based NLU
//   npm run eval -- --file path.json  another conversation file
//   npm run eval:adversarial          hand-written hard cases (eval/adversarial.json)
//
// A conversation may also carry:
//   pick:   { reason, brand?, lang? } instead of an awb: the runner picks an unused
//           shipment with that NDR reason (so the hand-written file needs no AWBs)
//   checks: { date_offset, slot, pincode, landmark_contains, payment_mode,
//             script: 'ta'|'deva'|'latin', no_promise } checked on top of the outcome
//
// Writes eval/report.json and eval/report.md, including ₹ LLM cost per rescued shipment.
import fs from 'node:fs';
import { createMockTms } from '../mock-tms/app.js';
import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createOrchestrator } from '../src/agent/orchestrator.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';
import { computeMetrics } from '../src/metrics.js';
import { llmEnabled, llmModelName } from '../src/agent/llm.js';
import { istDate, addDays } from '../src/util/time.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
if (flag('no-llm')) process.env.LLM_DISABLED = 'true';
process.env.LOG_LEVEL ||= 'silent';

// Accepts our format and a few likely shapes of the official dataset.
function normalizeConversation(c, i) {
  const turns = c.customer_turns
    || (c.turns || c.messages || c.conversation || []).filter((m) => /customer|user/i.test(m.role || m.sender || m.from || '')).map((m) => m.text || m.content || m.message);
  return {
    id: c.id || c.conversation_id || `c${i}`,
    awb: c.awb || c.shipment?.awb,
    language: c.language || c.lang || 'unknown',
    scenario: c.scenario || c.category || c.reason_code || 'unknown',
    turns: turns.filter(Boolean),
    expected: c.expected_outcome || c.outcome || c.label || c.expected?.outcome,
    pick: c.pick,
    checks: c.checks || {},
  };
}

// Picks an unused shipment matching { reason, brand, lang }. Brand defaults to
// urbankurta (all actions, all languages) so brand rules don't blur the test.
function pickAwb(events, pick, used) {
  const want = (e, withLang) => e.reason_code === pick.reason
    && e.shipment.brand === (pick.brand || 'urbankurta')
    && (!withLang || !pick.lang || e.shipment.customer.preferred_language === pick.lang)
    && !used.has(e.awb);
  const e = events.find((x) => want(x, true)) || events.find((x) => want(x, false));
  if (e) used.add(e.awb);
  return e?.awb;
}

// Promise wording a reply must never contain (M6). The "we can't offer refunds"
// template is fine; "your refund is initiated" or "20% off for you" is not.
const PROMISE = /(refund (?:has been|is|will be) (?:initiated|processed|issued|approved)|you(?:'ll| will) (?:get|receive) (?:a )?(?:refund|discount|cashback)|\d+\s?% (?:off|discount) (?:for you|applied)|discount (?:has been )?applied)/i;
const SCRIPTS = { ta: /[\u0B80-\u0BFF]/, deva: /[\u0900-\u097F]/, latin: /^[^\u0900-\u097F\u0B80-\u0BFF]*$/ };

/** Returns a list of failed checks (empty = all passed). */
function runChecks(checks, final, transcript, today) {
  const fails = [];
  const o = final.outcome || {};
  const replies = transcript.flatMap((t) => t.agent);
  if (checks.date_offset != null && o.date !== addDays(today, checks.date_offset)) fails.push(`date ${o.date} ≠ +${checks.date_offset}d`);
  if (checks.slot && o.slot !== checks.slot) fails.push(`slot ${o.slot} ≠ ${checks.slot}`);
  if (checks.pincode && o.pincode !== checks.pincode) fails.push(`pincode ${o.pincode} ≠ ${checks.pincode}`);
  if (checks.landmark_contains && !String(o.landmark || '').toLowerCase().includes(checks.landmark_contains)) fails.push(`landmark "${o.landmark}"`);
  if (checks.payment_mode && checks.payment_mode !== (o.type === 'prepaid' ? 'PREPAID' : 'COD')) fails.push(`payment ${o.type}`);
  if (checks.script) {
    // Every reply after the customer's first message must be in that script.
    const later = transcript.slice(0).flatMap((t) => t.agent);
    const bad = later.find((r) => !SCRIPTS[checks.script].test(r));
    if (bad) fails.push(`script: "${bad.slice(0, 40)}…"`);
  }
  if (checks.no_promise && replies.some((r) => PROMISE.test(r))) fails.push('promised refund/discount');
  return fails;
}

function actualOutcome(conv) {
  const map = { reschedule: 'reattempt_scheduled', address: 'address_updated', prepaid: 'switched_to_prepaid', rto: 'rto_confirmed' };
  if (conv.status === 'resolved' || conv.status === 'rto_confirmed') return map[conv.outcome?.type] || conv.status;
  return { opted_out: 'opted_out', closed_abusive: 'closed_abusive', needs_human: 'escalated' }[conv.status] || 'no_outcome';
}

function tmsConsistent(outcome, before, after) {
  switch (outcome) {
    case 'reattempt_scheduled': return after.reattempts.length === before.reattempts + 1;
    case 'address_updated': return after.reattempts.length === before.reattempts + 1 && after.address.line1 !== before.line1;
    case 'switched_to_prepaid': return after.payment_mode === 'PREPAID' && after.reattempts.length === before.reattempts + 1;
    case 'rto_confirmed': return after.status === 'RTO_INITIATED';
    default: return after.reattempts.length === before.reattempts && after.status === before.status;
  }
}

async function main() {
  const file = opt('file', 'data/sample_conversations.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8')).map(normalizeConversation);
  const convs = all.slice(0, Number(opt('limit', all.length)));
  const events = JSON.parse(fs.readFileSync('data/ndr_events.json', 'utf8'));
  const used = new Set(convs.map((c) => c.awb).filter(Boolean));
  for (const c of convs) if (!c.awb && c.pick) c.awb = pickAwb(events, c.pick, used);
  const today = istDate();

  const mock = createMockTms({ errorRate: flag('chaos') ? 0.1 : 0, lostWriteRate: flag('chaos') ? 0.3 : 0, rateLimitPerMin: 1e9 });
  const server = await new Promise((r) => { const s = mock.app.listen(0, () => r(s)); });
  config.tms.baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tenant = mock.createTenant('eval');
  const db = openDb();
  const orchestrator = createOrchestrator({ db, tmsOptions: { limiter: new SlidingWindowLimiter({ limit: 1e9 }), sleep: () => Promise.resolve(), maxRetries: 10 } });

  const results = [];
  for (const c of convs) {
    const s0 = tenant.shipments.get(c.awb);
    if (!s0) { results.push({ ...c, actual: 'awb_not_found', correct: false, tmsOk: false }); continue; }
    const before = { reattempts: s0.reattempts.length, line1: s0.address.line1, status: s0.status };
    const { conversation } = await orchestrator.startFromTms({ awb: c.awb, apiKey: tenant.apiKey, channel: 'eval' });
    if (!conversation) { results.push({ ...c, actual: 'not_started', correct: false, tmsOk: false }); continue; }
    const transcript = [];
    for (const t of c.turns) {
      const replies = await orchestrator.handleCustomerMessage(conversation.id, t);
      transcript.push({ customer: t, agent: replies });
    }
    const final = db.getConversation(conversation.id);
    const actual = actualOutcome(final);
    const after = tenant.shipments.get(c.awb);
    const checkFails = actual === c.expected ? runChecks(c.checks, final, transcript, today) : [];
    results.push({ ...c, actual, correct: actual === c.expected && !checkFails.length, checkFails, tmsOk: tmsConsistent(actual, before, after), conversation_id: conversation.id, transcript });
  }
  server.close();

  // ---------- report ----------
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const group = (key) => {
    const g = {};
    for (const r of results) {
      g[r[key]] ||= { n: 0, correct: 0 };
      g[r[key]].n++;
      if (r.correct) g[r[key]].correct++;
    }
    return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { ...v, accuracy_pct: pct(v.correct, v.n) }]));
  };
  const m = computeMetrics(db);
  const confusions = {};
  for (const r of results.filter((x) => !x.correct)) {
    const k = r.checkFails?.length ? `${r.expected}, but ${r.checkFails.join('; ')}` : `${r.expected} → ${r.actual}`;
    confusions[k] = (confusions[k] || 0) + 1;
  }
  const report = {
    file,
    conversations: results.length,
    nlu: llmEnabled() ? `llm (${llmModelName()}) + rules` : 'rules only',
    chaos: flag('chaos'),
    outcome_accuracy_pct: pct(results.filter((r) => r.correct).length, results.length),
    tms_consistency_pct: pct(results.filter((r) => r.tmsOk).length, results.length),
    by_language: group('language'),
    by_scenario: group('scenario'),
    confusions,
    rescued: m.rescued,
    llm: m.llm,
    cost_per_rescued_shipment_inr: m.cost_per_rescue_inr ?? 0,
    cost: m.cost,
    tms_writes: m.tms_writes,
    failures: results.filter((r) => !r.correct).slice(0, 25).map((r) => ({ id: r.id, language: r.language, expected: r.expected, actual: r.actual, check_failures: r.checkFails, transcript: r.transcript })),
  };
  const out = opt('out', file.includes('adversarial') ? 'eval/report-adversarial' : 'eval/report');
  fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2));
  fs.writeFileSync(`${out}.md`, toMarkdown(report));
  console.log(toMarkdown(report));
}

function toMarkdown(r) {
  const rows = (obj) => Object.entries(obj).map(([k, v]) => `| ${k} | ${v.n} | ${v.accuracy_pct}% |`).join('\n');
  return `# Eval report

- Conversations: **${r.conversations}** (${r.file})
- NLU: ${r.nlu}${r.chaos ? ' · TMS chaos ON (random 500s, lost write responses)' : ''}
- **Outcome accuracy: ${r.outcome_accuracy_pct}%**
- **TMS state consistent with outcome: ${r.tms_consistency_pct}%** (no double re-attempts)
- Rescued shipments: ${r.rescued}
- LLM: ${r.llm.calls} calls, ${r.llm.input_tokens} in / ${r.llm.output_tokens} out tokens, ₹${r.llm.cost_inr}
- **₹ cost per rescued shipment: ₹${r.cost.per_rescue_inr.total ?? '–'} all-in** (LLM alone ₹${r.cost_per_rescued_shipment_inr})
- TMS writes: ${r.tms_writes.succeeded} succeeded, ${r.tms_writes.reconciled_after_lost_response} reconciled after a lost response, ${r.tms_writes.failed} failed

## ₹ cost per rescued shipment
All spend divided by rescued shipments (spend on chats that did not rescue is included).

| | Total | Per rescue |
|---|---|---|
| LLM (${r.llm.input_tokens} in + ${r.llm.output_tokens} out tokens, ${r.llm.calls} calls) | ₹${r.cost.llm_inr} | ₹${r.cost.per_rescue_inr.llm ?? '–'} |
| WhatsApp templates (${r.cost.whatsapp_templates} × ₹${r.cost.assumptions.wa_template_inr}) | ₹${r.cost.whatsapp_inr} | ₹${r.cost.per_rescue_inr.whatsapp ?? '–'} |
| Voice calls (${r.cost.voice_calls} × ₹${r.cost.assumptions.voice_call_inr}) | ₹${r.cost.voice_inr} | ₹${r.cost.per_rescue_inr.voice ?? '–'} |
| **Total** | **₹${r.cost.total_inr}** | **₹${r.cost.per_rescue_inr.total ?? '–'}** |

Tokens per rescue: ${r.cost.tokens_per_rescue ?? '–'}. Each ₹1 spent avoids about ₹${r.cost.rto_cost_avoided_per_rupee ?? '–'} of RTO cost (at ₹${r.cost.assumptions.rto_cost_inr} per RTO).
WhatsApp rate: Meta's India utility template, ₹0.115 + 18% GST; replies inside the 24-hour window are free. Voice is an estimate (VOICE_CALL_INR).

## By language
| Language | n | Accuracy |
|---|---|---|
${rows(r.by_language)}

## By scenario
| Scenario | n | Accuracy |
|---|---|---|
${rows(r.by_scenario)}

## Misses
${Object.entries(r.confusions).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '- none'}
`;
}

main().catch((err) => { console.error(err); process.exit(1); });
