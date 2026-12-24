import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockTms, fastSleep, seedEvents } from './helpers.js';
import { TmsClient } from '../src/tms/client.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';
import { idempotentWrite, makeIdempotencyKey, isApplied } from '../src/tms/writeback.js';
import { openDb } from '../src/db.js';
import { nextDeliveryDate } from '../src/agent/policy.js';
import { istDate } from '../src/util/time.js';

// The TMS only takes dates from today to 3 days ahead, never a Sunday.
const okDate = () => nextDeliveryDate(istDate());
const reattemptCount = (tms, awb) => tms.tenant.shipments.get(awb).timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED').length;

const freeLimiter = () => new SlidingWindowLimiter({ limit: 10_000 });

test('limiter never lets more than `limit` calls through in a window', async () => {
  let clock = 0;
  const waits = [];
  const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 1000, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  for (let i = 0; i < 7; i++) await limiter.acquire('k');
  assert.equal(waits.length, 2); // calls 4 and 7 had to wait for the window to clear
  assert.ok(waits.every((w) => w >= 1000));
});

test('background calls leave room for people (reserve)', async () => {
  let clock = 0;
  const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 1000, now: () => clock, sleep: async (ms) => { clock += ms; } });
  await limiter.acquire('k', { reserve: 1 });
  await limiter.acquire('k', { reserve: 1 });
  await limiter.acquire('k', { reserve: 1 }); // a third background call has to wait for the window
  assert.ok(clock >= 1000);
  const before = clock;
  await limiter.acquire('k'); // a person's call goes straight through
  assert.equal(clock, before);
});

test('reads retry through random 500s and still return data', async () => {
  const tms = await startMockTms({ errorRate: 0.5, random: seq([0.1, 0.1, 0.9]) });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const awb = seedEvents()[0].awb;
  const s = await client.getShipment(awb);
  assert.equal(s.awb, awb);
  assert.equal(client.stats.retries, 2);
  await tms.close();
});

test('429 is honoured with Retry-After instead of failing', async () => {
  const tms = await startMockTms({ errorRate: 0, rateLimitPerMin: 2 });
  const waits = [];
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: async (ms) => { waits.push(ms); tms.tenant.hits = []; } });
  const awb = seedEvents()[0].awb;
  for (let i = 0; i < 3; i++) await client.getShipment(awb);
  assert.equal(client.stats.rateLimited, 1);
  assert.ok(waits[0] >= 1000);
  await tms.close();
});

test('paginate follows next_page through the whole NDR feed', async () => {
  const tms = await startMockTms({ errorRate: 0, maxPerPage: 7 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const all = [];
  for await (const e of client.paginate('/v1/ndr', { perPage: 50, query: { status: 'open' } })) all.push(e.ndr_id);
  assert.equal(all.length, 60);
  assert.equal(new Set(all).size, 60);
  await tms.close();
});

test('lost write responses never create a double re-attempt', async () => {
  // Every write is applied but 70% of responses are lost; 20% of all requests 500.
  // The mock ignores Idempotency-Key here, so only our own ledger + read-back protect us.
  const tms = await startMockTms({ errorRate: 0.2, lostWriteRate: 0.7, rateLimitPerMin: 1e6 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep, maxRetries: 10 });
  const db = openDb(':memory:');
  try {
    for (const e of seedEvents(20)) {
      const key = makeIdempotencyKey({ tmsKeyHash: 'h', awb: e.awb, action: 'reattempt', ndrAttempt: 1 });
      const payload = { date: okDate(), slot: 'evening' };
      await idempotentWrite({ tms: client, db, awb: e.awb, action: 'reattempt', payload, key, sleep: fastSleep });
      // Calling again (customer says "yes" twice) must not write again.
      const again = await idempotentWrite({ tms: client, db, awb: e.awb, action: 'reattempt', payload, key, sleep: fastSleep });
      assert.equal(again.deduped, true);
      assert.equal(reattemptCount(tms, e.awb), 1, `double booking for ${e.awb}`);
    }
  } finally {
    await tms.close();
  }
});

test('concurrent identical writes share one request', async () => {
  const tms = await startMockTms({ errorRate: 0, lostWriteRate: 0 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const db = openDb(':memory:');
  const awb = seedEvents()[3].awb;
  const key = makeIdempotencyKey({ tmsKeyHash: 'h', awb, action: 'reattempt' });
  const args = { tms: client, db, awb, action: 'reattempt', payload: { date: okDate(), slot: 'morning' }, key, sleep: fastSleep };
  try {
    await Promise.all([idempotentWrite(args), idempotentWrite(args), idempotentWrite(args)]);
    assert.equal(reattemptCount(tms, awb), 1);
  } finally {
    await tms.close();
  }
});

test('an opted-out shipment is a clear "no", not a retry', async () => {
  const tms = await startMockTms({ errorRate: 0, lostWriteRate: 0 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const awb = seedEvents()[5].awb;
  try {
    await client.writeOnce('optOut', awb, {}, 'k1');
    await assert.rejects(client.writeOnce('reattempt', awb, { date: okDate(), slot: 'morning' }, 'k2'), (e) => e.kind === 'client' && e.code === 'OPTED_OUT');
    const other = seedEvents()[6].awb; // uppercase slots are refused by the sandbox
    await assert.rejects(client.writeOnce('reattempt', other, { date: okDate(), slot: 'MORNING' }, 'k3'), (e) => e.status === 422 && e.code === 'BAD_SLOT');
  } finally {
    await tms.close();
  }
});

test('isApplied reads the sandbox shipment shape', () => {
  const base = { status: 'NDR', next_attempt: null, timeline: [], payment_mode: 'COD', opted_out: false, address: { pincode: '600001', line1: 'a' } };
  const booked = { ...base, status: 'REATTEMPT_SCHEDULED', next_attempt: { date: 'd', slot: 'evening' }, timeline: [{ event: 'REATTEMPT_SCHEDULED' }] };
  assert.equal(isApplied('reattempt', { date: 'd', slot: 'evening' }, booked, 'k', { reattempts: 0 }), true);
  assert.equal(isApplied('reattempt', { date: 'd', slot: 'evening' }, booked, 'k', { reattempts: 1 }), false); // booked before, not by us
  assert.equal(isApplied('paymentMode', { mode: 'prepaid' }, { ...base, payment_mode: 'PREPAID_PENDING' }, 'k'), true);
  assert.equal(isApplied('rto', {}, { ...base, status: 'RTO_CONFIRMED' }, 'k'), true);
  assert.equal(isApplied('optOut', {}, { ...base, opted_out: true }, 'k'), true);
  assert.equal(isApplied('address', { pincode: '600002', line1: 'b' }, base, 'k'), false);
});

// Deterministic "random" sequence for the mock's chaos, then falls back to 0.99 (no chaos).
function seq(values) {
  let i = 0;
  return () => (i < values.length ? values[i++] : 0.99);
}
