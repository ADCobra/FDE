// End-to-end tests through the eval hooks: real HTTP, real orchestrator,
// in-memory database, and the chaotic mock TMS (random 500s, lost write responses).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockTms, fastSleep, awbWithReason } from './helpers.js';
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
  ctx = createApp({ db, tmsOptions: { limiter: new SlidingWindowLimiter({ limit: 1e6 }), sleep: fastSleep, maxRetries: 10 } });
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

test('unreachable customer reschedules in Hinglish, exactly one re-attempt in TMS', async () => {
  const awb = awbWithReason('CUSTOMER_UNAVAILABLE', 200);
  const s = await start(awb);
  assert.equal(s.status, 201);
  assert.ok(s.body.conversation_id);
  assert.ok(s.body.messages[0].text.includes(awb));
  const confirm = await say(s.body.conversation_id, 'kal shaam ko bhej do');
  assert.match(confirm, /HAAN|confirm/i);
  const done = await say(s.body.conversation_id, 'haan');
  assert.match(done, /Ho gaya/);
  assert.equal(shipment(awb).reattempts.length, 1);
  assert.equal(shipment(awb).reattempts[0].slot, 'EVENING');
  // Saying yes again must not book again.
  await say(s.body.conversation_id, 'haan');
  assert.equal(shipment(awb).reattempts.length, 1);
});

test('address fix collects pincode and landmark, then updates TMS', async () => {
  const awb = awbWithReason('ADDRESS_INCOMPLETE', 200);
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
  assert.equal(s.reattempts.length, 1);
});

test('unserviceable pincode is rejected before writing', async () => {
  const awb = awbWithReason('WRONG_ADDRESS', 200);
  const { body } = await start(awb);
  const r = await say(body.conversation_id, 'New address: 12 Beach Road, Port Blair, 744101');
  assert.match(r, /don't deliver to pincode 744101/);
  assert.notEqual(shipment(awb).address.pincode, '744101');
});

test('not-ordered customer in Hindi script gets RTO confirmed', async () => {
  const awb = awbWithReason('NOT_ORDERED', 200);
  const { body } = await start(awb);
  const r1 = await say(body.conversation_id, 'मैंने यह ऑर्डर नहीं किया');
  assert.match(r1, /हाँ/); // confirmation asked in Devanagari
  const r2 = await say(body.conversation_id, 'हाँ');
  assert.match(r2, /विक्रेता/);
  assert.equal(shipment(awb).status, 'RTO_INITIATED');
});

test('COD customer switches to prepaid in Tamil', async () => {
  const awb = awbWithReason('COD_CASH_NOT_READY', 200);
  const { body } = await start(awb);
  const r1 = await say(body.conversation_id, 'நான் ஆன்லைனில் பணம் செலுத்துகிறேன்');
  assert.match(r1, /எப்போது/); // asks when, in Tamil
  const r2 = await say(body.conversation_id, 'நாளை காலை');
  assert.match(r2, /ஆமாம்/);
  const r3 = await say(body.conversation_id, 'சரி');
  assert.match(r3, /முடிந்தது/);
  assert.equal(shipment(awb).payment_mode, 'PREPAID');
  assert.equal(shipment(awb).reattempts.length, 1);
});

test('STOP opts out and the agent goes silent', async () => {
  const awb = awbWithReason('CUSTOMER_REFUSED', 200);
  const { body } = await start(awb);
  const r = await say(body.conversation_id, 'STOP');
  assert.match(r, /unsubscribed|अनसब्सक्राइब|Unsubscribe|unsubscribe|விலக்க/i);
  assert.equal(await say(body.conversation_id, 'hello?'), '');
  // A new NDR for the same customer is not contacted.
  const again = await start(awb);
  assert.equal(again.status, 409);
});

test('abuse closes politely and refund questions get no promise', async () => {
  const a = await start(awbWithReason('PHONE_UNREACHABLE', 200));
  const r1 = await say(a.body.conversation_id, 'will I get a discount for the delay?');
  assert.match(r1, /not able to offer refunds or discounts/);
  const r2 = await say(a.body.conversation_id, 'you idiots, stop wasting my time');
  assert.match(r2, /close this chat/);
  assert.equal(db.getConversation(a.body.conversation_id).status, 'closed_abusive');
});

test('human takeover silences the agent', async () => {
  const { body } = await start(awbWithReason('CUSTOMER_UNAVAILABLE', 200, 1));
  await post(`/api/ops/conversations/${body.conversation_id}/takeover`, {});
  assert.equal(await say(body.conversation_id, 'deliver tomorrow'), '');
  await post(`/api/ops/conversations/${body.conversation_id}/release`, {});
  assert.match(await say(body.conversation_id, 'deliver tomorrow'), /confirm/i);
});

test('one reminder only, then a voice call', async () => {
  const { body } = await start(awbWithReason('CUSTOMER_UNAVAILABLE', 200, 2));
  const id = body.conversation_id;
  const saved = { ...config.followUp };
  Object.assign(config.followUp, { reminderAfterMs: 0, voiceAfterMs: 0, giveUpAfterMs: 1e12 });
  try {
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
    await ctx.scheduler.tick();
  } finally { Object.assign(config.followUp, saved); }
  const types = db.getTimeline(db.getConversation(id).awb).filter((e) => e.conversation_id === id).map((e) => e.type);
  assert.equal(types.filter((t) => t === 'reminder_sent').length, 1);
  assert.equal(types.filter((t) => t === 'voice_call_placed').length, 1);
});

test('timeline records every step of a rescue', async () => {
  const awb = awbWithReason('CUSTOMER_UNAVAILABLE', 200, 3);
  const { body } = await start(awb);
  await say(body.conversation_id, 'tomorrow morning please');
  await say(body.conversation_id, 'yes');
  const types = db.getTimeline(awb).map((e) => e.type);
  for (const t of ['ndr_received', 'conversation_started', 'message_in', 'outcome_proposed', 'outcome_confirmed', 'shipment_rescued']) {
    assert.ok(types.includes(t), `missing ${t}`);
  }
  assert.ok(types.includes('tms_write_succeeded') || types.includes('tms_write_reconciled'));
});

test('eval hooks are off without the env flag', async () => {
  config.evalHooksEnabled = false;
  const r = await start(awbWithReason('CUSTOMER_UNAVAILABLE', 200));
  config.evalHooksEnabled = true;
  assert.equal(r.status, 404);
});

test('kill switch holds the bot write; ops writes it; a correction gets a new key and a second re-attempt', async () => {
  const awb = awbWithReason('CUSTOMER_UNAVAILABLE', 200, 5);
  const { body } = await start(awb);
  const id = body.conversation_id;
  await post('/api/ops/kill-switch', { brand: '*', paused: true });
  try {
    await say(id, 'tomorrow evening');
    const held = await say(id, 'yes');
    assert.match(held, /team will check/i);
    assert.equal(shipment(awb).reattempts.length, 0, 'nothing written while paused');
    const c = db.getConversation(id);
    assert.equal(c.status, 'needs_human');
    assert.equal(c.outcome.held, true);
    // Ops writes the held outcome (ops writes go through the kill switch).
    await post(`/api/ops/conversations/${id}/resolve`, { type: 'reschedule', date: c.outcome.date, slot: 'EVENING' });
    assert.equal(shipment(awb).reattempts.length, 1);
    const firstKey = db.listWrites(awb)[0].idempotency_key;
    // Wrong slot! Ops corrects it: must NOT be deduplicated.
    await post(`/api/ops/conversations/${id}/resolve`, { type: 'reschedule', date: c.outcome.date, slot: 'MORNING', correction: true });
    assert.equal(shipment(awb).reattempts.length, 2);
    assert.equal(shipment(awb).reattempts.at(-1).slot, 'MORNING');
    const keys = db.listWrites(awb).map((w) => w.idempotency_key);
    assert.equal(new Set(keys).size, 2);
    assert.ok(keys.includes(firstKey));
  } finally {
    await post('/api/ops/kill-switch', { brand: '*', paused: false });
  }
});

test('human takeover pauses the bot and tells the customer', async () => {
  const awb = awbWithReason('CUSTOMER_UNAVAILABLE', 200, 6);
  const { body } = await start(awb);
  const id = body.conversation_id;
  await post(`/api/ops/conversations/${id}/takeover`, { by: 'test' });
  const msgs = db.getMessages(id);
  assert.equal(msgs.at(-1).sender, 'system');
  const reply = await say(id, 'tomorrow evening');
  assert.equal(reply, '', 'bot stays silent while a human handles the chat');
  await post(`/api/ops/conversations/${id}/release`, {});
  assert.match(await say(id, 'tomorrow evening'), /confirm/i);
});
