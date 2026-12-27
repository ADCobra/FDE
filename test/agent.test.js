// End-to-end tests through the eval hooks: real HTTP, real orchestrator,
// in-memory database, and the chaotic mock TMS (random 500s, lost write responses).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockTms, fastSleep, awbWithReason } from './helpers.js';
import { istDate, weekday } from '../src/util/time.js';
import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';

process.env.LLM_DISABLED = 'true'; // deterministic: rule-based NLU only
let tms; let server; let base; let db; let ctx;

before(async () => {
  tms = await startMockTms({ n: 200, errorRate: 0.15, lostWriteRate: 0.5, rateLimitPerMin: 1e6 });
  config.tms.baseUrl = tms.baseUrl;
  config.evalHooksEnabled = true;
  db = openDb();
  // opsPassword '': the console is open in these tests, whatever .env says (the login has its own test).
  ctx = createApp({ db, opsPassword: '', tmsOptions: { limiter: new SlidingWindowLimiter({ limit: 1e6 }), sleep: fastSleep, maxRetries: 10 } });
  server = await new Promise((r) => { const s = ctx.app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await tms.close(); });

const post = async (path, body) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const start = (awb) => post('/api/eval/conversations', { awb, tms_api_key: tms.apiKey });
const say = (id, text) => post(`/api/eval/conversations/${id}/messages`, { text }).then((r) => r.body.messages.map((m) => m.text).join('\n'));
const shipment = (awb) => tms.tenant.shipments.get(awb);
const reattempts = (awb) => shipment(awb).timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED').length;
// The TMS never books a Sunday, so on a Saturday "tomorrow" becomes "day after tomorrow".
const sundayTomorrow = weekday(istDate(new Date(), 1)) === 0;
const TOMORROW = { en: sundayTomorrow ? 'day after tomorrow' : 'tomorrow', hinglish: sundayTomorrow ? 'parso' : 'kal', ta: sundayTomorrow ? 'நாளை மறுநாள்' : 'நாளை' };

test('unreachable customer reschedules in Hinglish, exactly one re-attempt in TMS', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200);
  const s = await start(awb);
  assert.equal(s.status, 201);
  assert.ok(s.body.conversation_id);
  assert.ok(s.body.messages[0].text.includes(awb));
  const confirm = await say(s.body.conversation_id, `${TOMORROW.hinglish} shaam ko bhej do`);
  assert.match(confirm, /HAAN|confirm/i);
  const done = await say(s.body.conversation_id, 'haan');
  assert.match(done, /Ho gaya/);
  assert.equal(reattempts(awb), 1);
  assert.equal(shipment(awb).next_attempt.slot, 'evening'); // the TMS wants lowercase slots
  // Saying yes again must not book again.
  await say(s.body.conversation_id, 'haan');
  assert.equal(reattempts(awb), 1);
});

test('address fix collects pincode and landmark, then updates TMS', async () => {
  const awb = awbWithReason('ADDRESS_ISSUE', 200);
  const { body } = await start(awb);
  const id = body.conversation_id;
  const r1 = await say(id, 'My address is Flat 302, Green Park Apartments, Anna Nagar');
  assert.match(r1, /pincode/i);
  const r2 = await say(id, '600040');
  assert.match(r2, /landmark/i);
  const r3 = await say(id, 'near SBI ATM');
  assert.match(r3, /600040/);
  await say(id, 'yes');
  const s = shipment(awb);
  assert.equal(s.address.pincode, '600040');
  assert.match(s.address.landmark, /SBI ATM/);
  assert.ok(s.timeline.some((t) => t.event === 'ADDRESS_UPDATED'));
});

test('unserviceable pincode is rejected before writing', async () => {
  const awb = awbWithReason('ADDRESS_ISSUE', 200, 1);
  const { body } = await start(awb);
  const r = await say(body.conversation_id, 'New address: 12 Beach Road, Port Blair, 744101');
  assert.match(r, /don't deliver to pincode 744101/);
  assert.notEqual(shipment(awb).address.pincode, '744101');
});

test('not-ordered customer in Hindi script gets RTO confirmed', async () => {
  const awb = awbWithReason('CUSTOMER_REFUSED', 200, 1);
  const { body } = await start(awb);
  const r1 = await say(body.conversation_id, 'मैंने यह ऑर्डर नहीं किया');
  assert.match(r1, /हाँ/); // confirmation asked in Devanagari
  const r2 = await say(body.conversation_id, 'हाँ');
  assert.match(r2, /विक्रेता/);
  assert.equal(shipment(awb).status, 'RTO_CONFIRMED');
});

test('COD customer switches to prepaid in Tamil', async () => {
  const awb = awbWithReason('COD_NOT_READY', 200);
  const { body } = await start(awb);
  const r1 = await say(body.conversation_id, 'நான் ஆன்லைனில் பணம் செலுத்துகிறேன்');
  assert.match(r1, /ஆம்|ஆமாம்/); // confirmation asked in Tamil; the TMS sends the payment link
  const r2 = await say(body.conversation_id, 'சரி');
  assert.match(r2, /\/pay\/DLV/); // our test checkout page (no real payment provider yet)
  assert.equal(shipment(awb).payment_mode, 'PREPAID_PENDING'); // the TMS has the switch
});

test('STOP opts out and the agent goes silent', async () => {
  const awb = awbWithReason('CUSTOMER_REFUSED', 200);
  const { body } = await start(awb);
  const r = await say(body.conversation_id, 'STOP');
  assert.match(r, /unsubscribed|अनसब्सक्राइब|Unsubscribe|unsubscribe|விலக்க/i);
  assert.equal(await say(body.conversation_id, 'hello?'), '');
  assert.equal(shipment(awb).opted_out, true, 'STOP is passed on to the TMS opt-out endpoint');
  // A new NDR for the same customer is not contacted.
  const again = await start(awb);
  assert.equal(again.status, 409);
});

test('abuse closes politely and refund questions get no promise', async () => {
  const a = await start(awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 7));
  const r1 = await say(a.body.conversation_id, 'will I get a discount for the delay?');
  assert.match(r1, /not able to offer refunds or discounts/);
  const r2 = await say(a.body.conversation_id, 'you idiots, stop wasting my time');
  assert.match(r2, /close this chat/);
  assert.equal(db.getConversation(a.body.conversation_id).status, 'closed_abusive');
});

test('human takeover silences the agent', async () => {
  const { body } = await start(awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 1));
  await post(`/api/ops/conversations/${body.conversation_id}/takeover`, {});
  assert.equal(await say(body.conversation_id, `deliver ${TOMORROW.en} evening`), '');
  await post(`/api/ops/conversations/${body.conversation_id}/release`, {});
  assert.match(await say(body.conversation_id, `deliver ${TOMORROW.en} evening`), /confirm/i);
});

test('one reminder only, then the chat goes to the ops team', async () => {
  const { body } = await start(awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 2));
  const id = body.conversation_id;
  const saved = { ...config.followUp };
  Object.assign(config.followUp, { reminderAfterMs: 0, voiceAfterMs: 0, handoffAfterMs: 0 });
  try {
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
  } finally { Object.assign(config.followUp, saved); }
  const types = db.getTimeline(db.getConversation(id).awb).filter((e) => e.conversation_id === id).map((e) => e.type);
  assert.equal(types.filter((t) => t === 'reminder_sent').length, 1);
  assert.equal(types.filter((t) => t === 'handed_to_ops').length, 1);
  assert.equal(db.getConversation(id).status, 'needs_human');
});

test('timeline records every step of a rescue', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 3);
  const { body } = await start(awb);
  await say(body.conversation_id, `${TOMORROW.en} morning please`);
  await say(body.conversation_id, 'yes');
  const types = db.getTimeline(awb).map((e) => e.type);
  for (const t of ['ndr_received', 'conversation_started', 'message_in', 'outcome_proposed', 'outcome_confirmed', 'shipment_rescued']) {
    assert.ok(types.includes(t), `missing ${t}`);
  }
  assert.ok(types.includes('tms_write_succeeded') || types.includes('tms_write_reconciled'));
});

test('eval hooks are off without the env flag', async () => {
  config.evalHooksEnabled = false;
  const r = await start(awbWithReason('CUSTOMER_NOT_REACHABLE', 200));
  config.evalHooksEnabled = true;
  assert.equal(r.status, 404);
});

test('kill switch holds the bot write; ops writes it; a correction gets a new key and a second re-attempt', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 5);
  const { body } = await start(awb);
  const id = body.conversation_id;
  await post('/api/ops/kill-switch', { brand: '*', paused: true });
  try {
    await say(id, `${TOMORROW.en} evening`);
    const held = await say(id, 'yes');
    assert.match(held, /team will check/i);
    assert.equal(reattempts(awb), 0, 'nothing written while paused');
    const c = db.getConversation(id);
    assert.equal(c.status, 'needs_human');
    assert.equal(c.outcome.held, true);
    // Ops writes the held outcome (ops writes go through the kill switch).
    await post(`/api/ops/conversations/${id}/resolve`, { type: 'reschedule', date: c.outcome.date, slot: 'EVENING' });
    assert.equal(reattempts(awb), 1);
    const firstKey = db.listWrites(awb)[0].idempotency_key;
    // Wrong slot! Ops corrects it: must NOT be deduplicated.
    await post(`/api/ops/conversations/${id}/resolve`, { type: 'reschedule', date: c.outcome.date, slot: 'MORNING', correction: true });
    assert.equal(reattempts(awb), 2);
    assert.equal(shipment(awb).next_attempt.slot, 'morning');
    const keys = db.listWrites(awb).map((w) => w.idempotency_key);
    assert.equal(new Set(keys).size, 2);
    assert.ok(keys.includes(firstKey));
  } finally {
    await post('/api/ops/kill-switch', { brand: '*', paused: false });
  }
});

test('human takeover pauses the bot and tells the customer', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 6);
  const { body } = await start(awb);
  const id = body.conversation_id;
  await post(`/api/ops/conversations/${id}/takeover`, { by: 'test' });
  const msgs = db.getMessages(id);
  assert.equal(msgs.at(-1).sender, 'system');
  const reply = await say(id, `${TOMORROW.en} evening`);
  assert.equal(reply, '', 'bot stays silent while a human handles the chat');
  await post(`/api/ops/conversations/${id}/release`, {});
  assert.match(await say(id, `${TOMORROW.en} evening`), /confirm/i);
});
