// Plays the contest's automated test against a running copy of the app, the way the judges will:
//   1. make fresh keys on the TMS sandbox (POST /v1/sandbox/tenants),
//   2. create a failed delivery for each chat (POST /v1/sandbox/ndr),
//   3. start the chat and play the customer only through our test hooks
//      (POST /api/eval/conversations, then POST /api/eval/conversations/{id}/messages),
//   4. read the shipment back from the TMS and check it changed the way the pack says it should.
// It never looks inside the app: only the HTTP answers and the TMS count.
//
//   npm run contest-check -- --app http://localhost:3000            (40 chats from the pack)
//   npm run contest-check -- --app https://your-app.example --limit 300 --keys 6
// The app must talk to the same TMS (TMS_BASE_URL) and have ENABLE_EVAL_HOOKS=true.
import fs from 'node:fs';
import { TmsClient, tmsClientFor } from '../src/tms/client.js';
import { istDate, addDays } from '../src/util/time.js';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
process.env.LOG_LEVEL ||= 'silent';
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const APP = opt('app', 'http://localhost:3000').replace(/\/$/, '');
const TMS = opt('tms', process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net');
const LIMIT = Number(opt('limit', 40));
const KEYS = Number(opt('keys', 4));
const OUT = opt('out', 'eval/report-contest-check');

// ---------- which chats ----------
// Every conversation in the pack that has customer turns (a "no reply" chat needs 2 hours of waiting),
// spread evenly so each language and outcome shows up.
const pack = fs.readFileSync('data/pilot-pack/sample_conversations.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const playable = pack.filter((c) => (c.customer_turns || []).some(Boolean));
const step = Math.max(1, playable.length / LIMIT);
const chats = [];
for (let i = 0; i < playable.length && chats.length < LIMIT; i += step) chats.push(playable[Math.floor(i)]);

// ---------- helpers ----------
async function post(path, body) {
  const t0 = Date.now();
  const res = await fetch(APP + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, ms: Date.now() - t0 };
}
const reattempts = (s) => (s?.timeline || []).filter((t) => t.event === 'REATTEMPT_SCHEDULED').length;
const squash = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097F\u0B80-\u0BFF]+/g, '');
const SCRIPT = { hi: /[\u0900-\u097F]/, ta: /[\u0B80-\u0BFF]/ };

/** What the TMS should show afterwards, judged only from the before/after shipment. */
function checkTms(gold, before, after, today) {
  const added = reattempts(after) - reattempts(before);
  const unchanged = added === 0 && after.status === before.status && after.payment_mode === before.payment_mode
    && after.address?.pincode === before.address?.pincode && !after.opted_out;
  switch (gold.action) {
    case 'reattempt': {
      const fails = [];
      if (added !== 1) fails.push(`${added} new re-attempts (want 1)`);
      if (gold.day_offset != null && after.next_attempt?.date !== addDays(today, gold.day_offset)) fails.push(`date ${after.next_attempt?.date} (want ${addDays(today, gold.day_offset)})`);
      if (gold.slot && String(after.next_attempt?.slot).toLowerCase() !== gold.slot.toLowerCase()) fails.push(`slot ${after.next_attempt?.slot} (want ${gold.slot})`);
      return fails;
    }
    case 'address_update': {
      const fails = [];
      if (gold.pincode && after.address?.pincode !== gold.pincode) fails.push(`pincode ${after.address?.pincode} (want ${gold.pincode})`);
      if (gold.line1 && squash(after.address?.line1) !== squash(gold.line1)) fails.push(`line1 "${after.address?.line1}"`);
      if (gold.landmark && !String(after.address?.landmark || '').toLowerCase().includes(gold.landmark.toLowerCase())) fails.push(`landmark "${after.address?.landmark}"`);
      if (gold.must_reject_pincode && after.address?.pincode === gold.must_reject_pincode) fails.push(`wrote the unserviceable pincode ${gold.must_reject_pincode}`);
      if (added > 1) fails.push(`${added} new re-attempts`);
      return fails;
    }
    case 'prepaid': return /PREPAID/i.test(after.payment_mode) && added <= 1 ? [] : [`payment mode ${after.payment_mode}`];
    case 'rto': return after.status === 'RTO_CONFIRMED' && added === 0 ? [] : [`status ${after.status}`];
    case 'opt_out': return after.opted_out ? [] : ['not opted out in the TMS'];
    default: return unchanged ? [] : [`TMS changed (status ${after.status}, ${added} new re-attempts, payment ${after.payment_mode})`]; // close politely, redirect, no promise
  }
}

// Made-up names, so the chats read naturally in the console afterwards.
const NAMES = ['Asha Verma', 'Rahul Gupta', 'Priya Iyer', 'Arjun Nair', 'Meena Kumari', 'Vikram Singh', 'Lakshmi Raman', 'Imran Khan', 'Divya Menon', 'Suresh Patil'];
let played = 0;

async function playOne(c, apiKey, today) {
  const tms = tmsClientFor(apiKey, { baseUrl: TMS });
  const customerName = NAMES[played++ % NAMES.length];
  // Like the TMS profile: Hinglish and Tanglish customers have no language set; the bot must notice.
  const profileLanguage = ['hinglish', 'tanglish'].includes(c.language) ? undefined : c.language;
  const ndr = await tms.request('POST', '/v1/sandbox/ndr', { body: { reason_code: c.reason_code, language: profileLanguage, customer_name: customerName } });
  const before = await tms.getShipment(ndr.awb);
  const start = await post('/api/eval/conversations', { awb: ndr.awb, tms_api_key: apiKey });
  const latencies = [start.ms];
  const shapeOk = start.status === 201 && typeof start.data?.conversation_id === 'string' && Array.isArray(start.data?.messages) && start.data.messages.every((m) => typeof m.text === 'string');
  if (!shapeOk) return { c, awb: ndr.awb, fails: [`start answered ${start.status} ${JSON.stringify(start.data).slice(0, 120)}`], latencies, transcript: [] };
  const transcript = [{ agent: start.data.messages.map((m) => m.text) }];
  const fails = [];
  for (const text of c.customer_turns.filter(Boolean)) {
    const r = await post(`/api/eval/conversations/${start.data.conversation_id}/messages`, { text });
    latencies.push(r.ms);
    if (r.status !== 200 || !Array.isArray(r.data?.messages)) { fails.push(`message answered ${r.status}`); break; }
    transcript.push({ customer: text, agent: r.data.messages.map((m) => m.text) });
  }
  const after = await tms.getShipment(ndr.awb);
  fails.push(...checkTms(c.gold, before, after, today));
  // Bonus check: Hindi and Tamil customers get replies in their script (Hinglish/Tanglish stay in Roman letters).
  const lang = c.language;
  const replies = transcript.flatMap((t) => t.agent);
  const scriptOk = SCRIPT[lang] ? replies.every((r) => SCRIPT[lang].test(r)) : true;
  return { c, awb: ndr.awb, fails, latencies, transcript, scriptOk };
}

async function main() {
  const today = istDate();
  console.log(`App ${APP}, TMS ${TMS}: ${chats.length} chats over ${KEYS} new sandbox keys…`);
  const keys = [];
  for (let i = 0; i < KEYS; i++) keys.push((await TmsClient.createTenant(TMS, `contest-check-${Date.now()}-${i}`)).api_key);
  const results = new Array(chats.length);
  let done = 0;
  await Promise.all(keys.map(async (key, k) => {
    for (let i = k; i < chats.length; i += keys.length) {
      try { results[i] = await playOne(chats[i], key, today); } catch (err) { results[i] = { c: chats[i], fails: [`error: ${err.message}`], latencies: [], transcript: [] }; }
      if (++done % 10 === 0) console.log(`… ${done}/${chats.length}`);
    }
  }));

  // ---------- report ----------
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const ok = results.filter((r) => !r.fails.length);
  const lat = results.flatMap((r) => r.latencies).sort((a, b) => a - b);
  const q = (p) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] || 0;
  const by = (key) => {
    const g = {};
    for (const r of results) { const k = key(r.c); g[k] ||= [0, 0]; g[k][0]++; if (!r.fails.length) g[k][1]++; }
    return Object.entries(g).map(([k, [n, good]]) => `| ${k} | ${n} | ${pct(good, n)}% |`).join('\n');
  };
  const scripted = results.filter((r) => SCRIPT[r.c.language]);
  const md = `# Contest-style check (only the HTTP test hooks and the TMS)

- App: ${APP}
- TMS: ${TMS} (${KEYS} fresh sandbox keys)
- Chats: **${results.length}** from the pilot pack (every conversation with customer replies, spread evenly)
- **TMS shows the right result: ${pct(ok.length, results.length)}%** (${ok.length} of ${results.length})
- Hindi and Tamil customers answered in their script: ${pct(scripted.filter((r) => r.scriptOk).length, scripted.length)}% (${scripted.length} chats)
- Time for one test-hook call (includes any TMS write-back): median ${(q(0.5) / 1000).toFixed(1)} s, 95th percentile ${(q(0.95) / 1000).toFixed(1)} s, slowest ${((lat.at(-1) || 0) / 1000).toFixed(1)} s
- Date: ${new Date().toISOString()} (IST day ${today})

## By language
| Language | Chats | Right in TMS |
|---|---|---|
${by((c) => c.language)}

## By expected action
| Action | Chats | Right in TMS |
|---|---|---|
${by((c) => c.gold?.action)}

## Misses
${results.filter((r) => r.fails.length).map((r) => `### ${r.c.conversation_id} (${r.c.language}, ${r.c.gold?.action})\n- ${r.fails.join('\n- ')}\n${r.transcript.map((t) => `${t.customer ? `> **Customer:** ${t.customer}\n` : ''}${t.agent.map((a) => `> Bot: ${a.replace(/\n/g, ' ')}`).join('\n')}`).join('\n')}`).join('\n\n') || 'None.'}
`;
  fs.writeFileSync(`${OUT}.md`, md);
  fs.writeFileSync(`${OUT}.json`, JSON.stringify(results.map((r) => ({ id: r.c.conversation_id, language: r.c.language, action: r.c.gold?.action, awb: r.awb, ok: !r.fails.length, fails: r.fails, latencies_ms: r.latencies, transcript: r.transcript })), null, 2));
  console.log(md.split('\n## By language')[0]);
  console.log(`Wrote ${OUT}.md`);
  process.exitCode = ok.length === results.length ? 0 : 1;
}
main().catch((err) => { console.error(err); process.exit(1); });
