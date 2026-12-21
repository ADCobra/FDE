import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockTms, fastSleep, seedEvents } from './helpers.js';
import { TmsClient } from '../src/tms/client.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';
import { idempotentWrite, makeIdempotencyKey, isApplied } from '../src/tms/writeback.js';
import { openDb } from '../src/db.js';

const freeLimiter = () => new SlidingWindowLimiter({ limit: 10_000 });

test('limiter never lets more than `limit` calls through in a window', async () => {
  let clock = 0;
  const waits = [];
  const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 1000, now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  for (let i = 0; i < 7; i++) await limiter.acquire('k');
  assert.equal(waits.length, 2); // calls 4 and 7 had to wait for the window to clear
  assert.ok(waits.every((w) => w >= 1000));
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

test('paginate walks every page of the NDR feed', async () => {
  const tms = await startMockTms({ errorRate: 0, pageSize: 7 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const all = [];
  for await (const e of client.paginate('/v1/ndr-events', { limit: 7 })) all.push(e.event_id);
  assert.equal(all.length, 60);
  assert.equal(new Set(all).size, 60);
  await tms.close();
});

test('lost write responses never create a double re-attempt', async () => {
  // Every write is applied but 70% of responses are lost; 20% of all requests 500.
  const tms = await startMockTms({ errorRate: 0.2, lostWriteRate: 0.7, rateLimitPerMin: 1e6 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep, maxRetries: 10 });
  const db = openDb();
  for (const e of seedEvents(20)) {
    const key = makeIdempotencyKey({ tmsKeyHash: 'h', awb: e.awb, action: 'reattempt', ndrAttempt: 1 });
    const payload = { date: '2026-12-23', slot: 'EVENING' };
    await idempotentWrite({ tms: client, db, awb: e.awb, action: 'reattempt', payload, key, sleep: fastSleep });
    // Calling again (customer says "yes" twice) must not write again.
    const again = await idempotentWrite({ tms: client, db, awb: e.awb, action: 'reattempt', payload, key, sleep: fastSleep });
    assert.equal(again.deduped, true);
    assert.equal(tms.tenant.shipments.get(e.awb).reattempts.length, 1, `double booking for ${e.awb}`);
  }
  await tms.close();
});

test('concurrent identical writes share one request', async () => {
  const tms = await startMockTms({ errorRate: 0, lostWriteRate: 0 });
  const client = new TmsClient({ baseUrl: tms.baseUrl, apiKey: tms.apiKey, limiter: freeLimiter(), sleep: fastSleep });
  const db = openDb();
  const awb = seedEvents()[3].awb;
  const key = makeIdempotencyKey({ tmsKeyHash: 'h', awb, action: 'reattempt' });
  const args = { tms: client, db, awb, action: 'reattempt', payload: { date: '2026-12-24', slot: 'MORNING' }, key, sleep: fastSleep };
  await Promise.all([idempotentWrite(args), idempotentWrite(args), idempotentWrite(args)]);
  assert.equal(tms.tenant.shipments.get(awb).reattempts.length, 1);
  await tms.close();
});

test('isApplied recognises each kind of write', () => {
  const base = { status: 'NDR', reattempts: [], payment_mode: 'COD', address: { pincode: '600001', line1: 'a' } };
  assert.equal(isApplied('reattempt', { date: 'd' }, { ...base, reattempts: [{ date: 'd' }] }, 'k', { reattempts: 0 }), true);
  assert.equal(isApplied('paymentMode', { mode: 'PREPAID' }, { ...base, payment_mode: 'PREPAID' }, 'k'), true);
  assert.equal(isApplied('rto', {}, { ...base, status: 'RTO_INITIATED' }, 'k'), true);
  assert.equal(isApplied('address', { pincode: '600002', line1: 'b' }, base, 'k'), false);
});

// Deterministic "random" sequence for the mock's chaos, then falls back to 0.99 (no chaos).
function seq(values) {
  let i = 0;
  return () => (i < values.length ? values[i++] : 0.99);
}
