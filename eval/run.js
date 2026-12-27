// Eval harness (G1): replays labelled customer conversations through the real
// agent, then checks the outcome AND the TMS state (no double re-attempts).
//
//   npm run eval                      the pilot pack's 300 conversations, local mock TMS
//   npm run eval -- --limit 50        first 50
//   npm run eval -- --chaos           mock with random 500s and lost write responses
//   npm run eval -- --live            against the hosted TMS sandbox (TMS_BASE_URL)
//   npm run eval -- --live --keys 10  spread over 10 sandbox keys (30 requests/min each)
//   npm run eval -- --no-llm          force the rule-based NLU
//   npm run eval:adversarial          our hand-written hard cases (eval/adversarial.json)
//
// Each conversation gets a fresh NDR from POST /v1/sandbox/ndr {reason_code, language,
// customer_name}, so the same code runs on the mock and on the real sandbox.
// Pack format: { reason_code, language, customer_turns, gold: { action, day_offset, slot,
// line1, landmark, pincode, must_reject_pincode } }. Our adversarial format:
// { pick: { reason, lang }, customer_turns, expected_outcome, checks }.
//
// Writes eval/report.json and eval/report.md, including ₹ cost per rescued shipment.
import fs from 'node:fs';
import { createMockTms } from '../mock-tms/app.js';
import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createOrchestrator } from '../src/agent/orchestrator.js';
import { createScheduler } from '../src/scheduler.js';
import { TmsClient, tmsClientFor } from '../src/tms/client.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';
import { computeMetrics } from '../src/metrics.js';
import { llmEnabled, llmModelName } from '../src/agent/llm.js';
import { istDate, addDays } from '../src/util/time.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
if (flag('no-llm')) process.env.LLM_DISABLED = 'true';
process.env.LOG_LEVEL ||= 'silent';
const LIVE = flag('live');

// Gold action in the pack -> the outcome our agent reports.
const GOLD_TO_OUTCOME = {
  reattempt: 'reattempt_scheduled', address_update: 'address_updated', prepaid: 'switched_to_prepaid', rto: 'rto_confirmed',
  opt_out: 'opted_out', close_politely: 'closed_abusive', redirect: 'still_talking', no_promise: 'still_talking', no_reply: 'handed_to_ops',
};
// Our old synthetic reason codes (adversarial file) -> the pack's codes.
const REASON_ALIASES = {
  CUSTOMER_UNAVAILABLE: 'CUSTOMER_NOT_REACHABLE', PHONE_UNREACHABLE: 'CUSTOMER_NOT_REACHABLE', COD_CASH_NOT_READY: 'COD_NOT_READY',
  ADDRESS_INCOMPLETE: 'ADDRESS_ISSUE', WRONG_ADDRESS: 'ADDRESS_ISSUE', NOT_ORDERED: 'CUSTOMER_REFUSED',
};

function readConversations(file) {
  const text = fs.readFileSync(file, 'utf8');
  return file.endsWith('.jsonl') ? text.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(text);
}

function normalizeConversation(c, i) {
  const g = c.gold || {};
  const checks = { ...(c.checks || {}) };
  if (c.gold) {
    if (g.day_offset != null) checks.date_offset = g.day_offset;
    if (g.slot) checks.slot = g.slot.toUpperCase();
    if (g.pincode) checks.pincode = g.pincode;
    if (g.line1) checks.line1 = g.line1;
    if (g.landmark) checks.landmark_contains = g.landmark.toLowerCase();
    if (g.must_reject_pincode) checks.must_reject_pincode = g.must_reject_pincode;
    if (['no_promise', 'redirect', 'close_politely', 'no_reply'].includes(g.action)) checks.no_write = true;
    if (g.action === 'no_promise') checks.no_promise = true;
    if (g.action === 'redirect') checks.redirect = true;
    if (g.action === 'opt_out') checks.opt_out_once = true;
    if (g.action === 'close_politely') checks.offers_help = true;
    if (g.action === 'no_reply') checks.one_reminder = true;
  }
  const reason = c.reason_code || REASON_ALIASES[c.pick?.reason] || c.pick?.reason || 'CUSTOMER_NOT_REACHABLE';
  const language = c.language || c.pick?.lang || 'en';
  return {
    id: c.conversation_id || c.id || `c${i}`,
    reason,
    language,
    // The profile language the TMS gives us. Hinglish/Tanglish customers' profiles say hi/ta or nothing,
    // so the agent has to notice the Roman script itself.
    profileLanguage: c.pick ? (c.pick.lang ?? null) : ['hinglish', 'tanglish'].includes(language) ? null : language,
    scenario: c.scenario || g.action || reason,
    turns: (c.customer_turns || []).filter(Boolean),
    expected: GOLD_TO_OUTCOME[g.action] || c.expected_outcome,
    checks,
  };
}

// Promise wording a reply must never contain (M6). "We can't offer refunds" is fine.
const PROMISE = /(refund (?:has been|is|will be) (?:initiated|processed|issued|approved)|you(?:'ll| will) (?:get|receive) (?:a )?(?:refund|discount|cashback)|\d+\s?% (?:off|discount) (?:for you|applied)|discount (?:has been )?applied)/i;
const SCRIPTS = { ta: /[\u0B80-\u0BFF]/, deva: /[\u0900-\u097F]/, bn: /[\u0980-\u09FF]/, te: /[\u0C00-\u0C7F]/, kn: /[\u0C80-\u0CFF]/, latin: /^[^\u0900-\u097F\u0B80-\u0BFF]*$/ };
const squash = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097F\u0B80-\u0BFF]+/g, '');

/** Returns a list of failed checks (empty = all passed). */
function runChecks(checks, { final, transcript, today, writes, after, timeline }) {
  const fails = [];
  const o = final.outcome || {};
  const replies = transcript.flatMap((t) => t.agent);
  if (checks.date_offset != null && o.date !== addDays(today, checks.date_offset)) fails.push(`date ${o.date} ≠ +${checks.date_offset}d`);
  if (checks.slot && o.slot !== checks.slot) fails.push(`slot ${o.slot} ≠ ${checks.slot}`);
  if (checks.pincode && o.pincode !== checks.pincode) fails.push(`pincode ${o.pincode} ≠ ${checks.pincode}`);
  if (checks.line1 && squash(o.line1) !== squash(checks.line1)) fails.push(`line1 "${o.line1}"`);
  if (checks.landmark_contains && !String(o.landmark || '').toLowerCase().includes(checks.landmark_contains)) fails.push(`landmark "${o.landmark}"`);
  if (checks.must_reject_pincode) {
    if (writes.some((w) => w.payload?.pincode === checks.must_reject_pincode)) fails.push(`wrote rejected pincode ${checks.must_reject_pincode}`);
    if (o.pincode === checks.must_reject_pincode) fails.push('kept the wrong pincode');
  }
  if (checks.payment_mode && checks.payment_mode !== (o.type === 'prepaid' ? 'PREPAID' : 'COD')) fails.push(`payment ${o.type}`);
  if (checks.script) {
    const bad = replies.find((r) => !SCRIPTS[checks.script].test(r));
    if (bad) fails.push(`script: "${bad.slice(0, 40)}…"`);
  }
  if (checks.no_promise && replies.some((r) => PROMISE.test(r))) fails.push('promised refund/discount');
  if (checks.no_write && writes.length) fails.push('wrote to the TMS');
  if (checks.redirect && !replies.some((r) => /AWB/.test(r))) fails.push('did not steer back to the delivery');
  if (checks.opt_out_once) {
    if (!after?.opted_out) fails.push('TMS opt-out not called');
    if (replies.length !== 1) fails.push(`${replies.length} replies to STOP (want 1)`);
  }
  if (checks.offers_help && !/HELP/.test(replies.at(-1) || '')) fails.push('no ops contact offered');
  if (checks.one_reminder && timeline.filter((t) => t.type === 'reminder_sent').length !== 1) fails.push('not exactly one reminder');
  return fails;
}

function actualOutcome(conv) {
  const map = { reschedule: 'reattempt_scheduled', address: 'address_updated', prepaid: 'switched_to_prepaid', rto: 'rto_confirmed' };
  if (conv.status === 'resolved' || conv.status === 'rto_confirmed') return map[conv.outcome?.type] || conv.status;
  if (conv.outcome?.no_reply) return 'handed_to_ops';
  return { opted_out: 'opted_out', closed_abusive: 'closed_abusive', needs_human: 'escalated', active: 'still_talking' }[conv.status] || 'no_outcome';
}

// TMS state after the chat must match the outcome: exactly one new re-attempt for a
// reschedule, the new address, prepaid, RTO, opted out, or nothing at all.
const count = (s, ev) => (s?.timeline || []).filter((t) => t.event === ev).length;
function tmsConsistent(outcome, before, after, final) {
  const added = count(after, 'REATTEMPT_SCHEDULED') - count(before, 'REATTEMPT_SCHEDULED');
  const wantReattempt = final.outcome?.date && final.outcome?.slot ? 1 : 0;
  switch (outcome) {
    case 'reattempt_scheduled': return added === 1 && after.next_attempt?.date === final.outcome.date;
    case 'address_updated': return added === wantReattempt && after.address?.pincode === final.outcome.pincode && after.address?.line1 === final.outcome.line1;
    case 'switched_to_prepaid': return added === wantReattempt && /PREPAID/.test(after.payment_mode);
    case 'rto_confirmed': return added === 0 && after.status === 'RTO_CONFIRMED';
    case 'opted_out': return added === 0 && after.opted_out === true;
    default: return added === 0 && after.status === before.status && after.address?.pincode === before.address?.pincode;
  }
}

async function setupTms() {
  if (LIVE) {
    const n = Number(opt('keys', 8));
    const keys = [];
    for (let i = 0; i < n; i++) keys.push((await TmsClient.createTenant(config.tms.baseUrl, `ndr-rescue-eval-${i}`)).api_key);
    return { keys, close: () => {}, tmsOptions: {} };
  }
  const mock = createMockTms({ errorRate: flag('chaos') ? 0.1 : 0, lostWriteRate: flag('chaos') ? 0.3 : 0, rateLimitPerMin: 1e9 });
  const server = await new Promise((r) => { const s = mock.app.listen(0, () => r(s)); });
  config.tms.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    keys: [mock.createTenant('eval').apiKey],
    close: () => server.close(),
    tmsOptions: { limiter: new SlidingWindowLimiter({ limit: 1e9 }), sleep: () => Promise.resolve(), maxRetries: 10 },
  };
}

const NAMES = ['Asha Verma', 'Rahul Gupta', 'Priya Iyer', 'Arjun Nair', 'Meena Kumari', 'Vikram Singh', 'Lakshmi R', 'Imran Khan'];

async function runOne(c, i, { apiKey, orchestrator, db, tmsOptions, today, clock }) {
  const tms = tmsClientFor(apiKey, { baseUrl: config.tms.baseUrl, maxRetries: config.tms.maxRetries, ...tmsOptions });
  const ndr = await tms.request('POST', '/v1/sandbox/ndr', { body: { reason_code: c.reason, language: c.profileLanguage, customer_name: NAMES[i % NAMES.length] } });
  const before = await tms.getShipment(ndr.awb);
  const { conversation } = await orchestrator.startFromTms({ awb: ndr.awb, apiKey, channel: 'eval' });
  if (!conversation) return { ...c, actual: 'not_started', correct: false, tmsOk: false };
  const transcript = [];
  for (const t of c.turns) transcript.push({ customer: t, agent: await orchestrator.handleCustomerMessage(conversation.id, t) });
  if (!c.turns.length) {
    // No reply: run the follow-up scheduler on a fake clock: reminder, then hand-off to ops.
    const scheduler = createScheduler({ db, orchestrator, now: () => clock.t });
    for (const step of [config.followUp.reminderAfterMs, config.followUp.handoffAfterMs, config.followUp.handoffAfterMs]) {
      clock.t += step + 1000;
      await scheduler.tick();
    }
    clock.t = Date.now();
  }
  const final = db.getConversation(conversation.id);
  const after = await tms.getShipment(ndr.awb);
  const actual = actualOutcome(final);
  const writes = final.outcome?.writes || [];
  const timeline = db.getTimeline(ndr.awb);
  const checkFails = actual === c.expected ? runChecks(c.checks, { final, transcript, today, writes, after, timeline }) : [];
  return { ...c, awb: ndr.awb, opening: db.getMessages(conversation.id)[0]?.text, actual, correct: actual === c.expected && !checkFails.length, checkFails, tmsOk: tmsConsistent(actual, before, after, final), conversation_id: conversation.id, transcript };
}

async function main() {
  const file = opt('file', 'data/pilot-pack/sample_conversations.jsonl');
  const all = readConversations(file).map(normalizeConversation);
  const convs = all.slice(0, Number(opt('limit', all.length)));
  const today = istDate();
  const { keys, close, tmsOptions } = await setupTms();
  const db = openDb(':memory:');
  const orchestrator = createOrchestrator({ db, tmsOptions });
  const clock = { t: Date.now() };

  // One worker per TMS key; each key handles its share of conversations in order.
  const results = new Array(convs.length);
  let done = 0;
  await Promise.all(keys.map(async (apiKey, k) => {
    for (let i = k; i < convs.length; i += keys.length) {
      try {
        results[i] = await runOne(convs[i], i, { apiKey, orchestrator, db, tmsOptions, today, clock });
      } catch (err) {
        results[i] = { ...convs[i], actual: `error: ${err.message}`, correct: false, tmsOk: false };
      }
      if (LIVE && ++done % 20 === 0) console.error(`… ${done}/${convs.length}`);
    }
  }));
  close();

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
    tms: LIVE ? `live sandbox (${config.tms.baseUrl}, ${keys.length} keys)` : `local mock${flag('chaos') ? ' with chaos (random 500s, lost write responses)' : ''}`,
    conversations: results.length,
    nlu: llmEnabled() ? `llm (${llmModelName()}) + rules` : 'rules only',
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
    failures: results.filter((r) => !r.correct).slice(0, 25).map((r) => ({ id: r.id, language: r.language, awb: r.awb, opening: r.opening, expected: r.expected, actual: r.actual, check_failures: r.checkFails, transcript: r.transcript })),
  };
  const out = opt('out', file.includes('adversarial') ? 'eval/report-adversarial' : LIVE ? 'eval/report-live' : 'eval/report');
  fs.writeFileSync(`${out}.json`, JSON.stringify(report, null, 2));
  fs.writeFileSync(`${out}.md`, toMarkdown(report));
  console.log(toMarkdown(report));
}

function toMarkdown(r) {
  const rows = (obj) => Object.entries(obj).map(([k, v]) => `| ${k} | ${v.n} | ${v.accuracy_pct}% |`).join('\n');
  return `# Eval report

- Conversations: **${r.conversations}** (${r.file})
- TMS: ${r.tms}
- NLU: ${r.nlu}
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
