// Idempotent TMS write-backs (requirement M2/M4).
//
// The hard case: the TMS applies a write but the response is lost (500 or
// timeout). A naive retry would book a second re-attempt. We avoid that with
// three layers:
//   1. Local ledger (tms_writes table) keyed by a deterministic idempotency key.
//      Once a key has succeeded we never send it again.
//   2. The same key goes to the TMS as an `Idempotency-Key` header and a
//      `reference` field, so a TMS that supports it de-duplicates too.
//   3. Before retrying an ambiguous failure we read the shipment back and check
//      whether the change is already there ("reconcile"). Only if it is not do we retry.
import crypto from 'node:crypto';
import { TmsError } from './client.js';
import { defaultSleep } from './rateLimiter.js';
import { log } from '../util/log.js';

/**
 * Deterministic key: same tenant + shipment + action + NDR attempt => same key.
 * So one NDR attempt can get at most one re-attempt booking, however many times
 * the customer says "yes" or the request is retried.
 */
// revision > 0 is an ops correction of an outcome that was already written
// (e.g. a wrong reschedule): it must get a NEW key, or it would be deduplicated.
export function makeIdempotencyKey({ tmsKeyHash, awb, action, ndrAttempt = 1, revision = 0 }) {
  const base = `${tmsKeyHash}|${awb}|${action}|${ndrAttempt}${revision ? `|rev${revision}` : ''}`;
  const h = crypto.createHash('sha256').update(base).digest('hex').slice(0, 24);
  return `ndr-${action}-${h}`;
}

// What we compare before/after to tell if a write landed.
function snapshot(s = {}) {
  return {
    status: s.status,
    reattempts: Array.isArray(s.reattempts) ? s.reattempts.length : null,
    nextAttempt: s.next_attempt_date || s.reattempt_date || null,
    paymentMode: s.payment_mode,
    pincode: s.address?.pincode,
    line1: s.address?.line1,
  };
}

/** Does `shipment` already reflect this write? */
export function isApplied(action, payload, shipment, key, baseline = null) {
  if (!shipment) return false;
  const refs = [...(shipment.history || []), ...(shipment.events || []), ...(shipment.reattempts || [])];
  if (refs.some((h) => h && (h.reference === key || h.idempotency_key === key))) return true;
  const now = snapshot(shipment);
  switch (action) {
    case 'reattempt':
      if (baseline && now.reattempts !== null && baseline.reattempts !== null) return now.reattempts > baseline.reattempts;
      return (shipment.reattempts || []).some((r) => r.date === payload.date) || now.nextAttempt === payload.date;
    case 'address':
      return now.pincode === payload.pincode && (!payload.line1 || now.line1 === payload.line1);
    case 'paymentMode':
      return now.paymentMode === payload.mode;
    case 'rto':
      return /RTO/i.test(now.status || '');
    default:
      return false;
  }
}

const inflight = new Map(); // key -> promise, so two concurrent calls share one write

/**
 * Performs a write at most once. Returns { ok, reconciled, deduped, attempts } or
 * throws a TmsError when the write definitely failed.
 */
export function idempotentWrite(args) {
  const { key } = args;
  if (inflight.has(key)) return inflight.get(key);
  const p = doWrite(args).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function doWrite({ tms, db, awb, action, payload, key, conversationId = null, maxAttempts = 6, sleep = defaultSleep }) {
  const prior = db.getWrite(key);
  if (prior?.status === 'succeeded') {
    db.addTimeline(awb, conversationId, 'tms_write_deduplicated', { action, key, note: 'already succeeded under this key, not sent again' });
    return { ok: true, deduped: true, attempts: 0 };
  }
  db.beginWrite(key, { awb, action, payload });

  // Read current state first: a previous run may have written it and crashed.
  let before;
  try {
    before = await tms.getShipment(awb);
  } catch (err) {
    // Nothing was sent yet, so nothing can have landed: record a clean failure.
    db.finishWrite(key, 'failed', { error: `pre-read failed: ${err.message}` });
    db.addTimeline(awb, conversationId, 'tms_write_failed', { action, key, attempt: 0, error: `could not read shipment before writing: ${err.message}` });
    throw err;
  }
  if (isApplied(action, payload, before, key, null) && (prior || hasRef(before, key))) {
    db.finishWrite(key, 'succeeded', { reconciled: true });
    db.addTimeline(awb, conversationId, 'tms_write_reconciled', { action, key, attempt: 0, note: 'already applied before sending' });
    return { ok: true, reconciled: true, attempts: 0 };
  }
  const baseline = snapshot(before);

  let attempt = 0;
  let rateLimitedWaits = 0;
  while (attempt < maxAttempts) {
    attempt++;
    db.addTimeline(awb, conversationId, 'tms_write_attempt', { action, key, attempt, payload });
    const sentAt = Date.now();
    try {
      await tms.writeOnce(action, awb, payload, key);
      db.recordWriteAttempt(key);
      db.finishWrite(key, 'succeeded');
      db.addTimeline(awb, conversationId, 'tms_write_succeeded', { action, key, attempt, ms: Date.now() - sentAt });
      return { ok: true, attempts: attempt };
    } catch (err) {
      if (!(err instanceof TmsError)) throw err;
      db.recordWriteAttempt(key, `${err.kind}:${err.status}`);
      log.warn('tms write failed', { action, awb, attempt, kind: err.kind, status: err.status });
      db.addTimeline(awb, conversationId, 'tms_write_error', { action, key, attempt, kind: err.kind, status: err.status ?? null, ms: Date.now() - sentAt });

      if (err.kind === 'rate_limited') {
        // Not applied. Wait and try again without using up an attempt.
        attempt--;
        if (++rateLimitedWaits > 20) break;
        await sleep(err.retryAfterMs || 1000);
        continue;
      }
      if (err.kind === 'client') {
        db.finishWrite(key, 'failed', { error: err.message });
        db.addTimeline(awb, conversationId, 'tms_write_failed', { action, key, attempt, error: err.message });
        throw err;
      }
      // Ambiguous (5xx / timeout / network) or 409: did it land?
      await sleep(tms.backoffMs ? tms.backoffMs(attempt - 1) : 500);
      let current;
      try {
        current = await tms.getShipment(awb);
      } catch (readErr) {
        log.warn('reconcile read failed', { awb, error: readErr.message });
        continue; // We don't know; the next loop iteration reads again before writing.
      }
      const applied = isApplied(action, payload, current, key, baseline);
      db.addTimeline(awb, conversationId, 'tms_write_readback', { action, key, attempt, applied });
      if (applied) {
        db.finishWrite(key, 'succeeded', { reconciled: true });
        db.addTimeline(awb, conversationId, 'tms_write_reconciled', { action, key, attempt, note: 'response lost but write found on shipment' });
        return { ok: true, reconciled: true, attempts: attempt };
      }
    }
  }
  db.finishWrite(key, 'failed', { error: 'retries exhausted' });
  db.addTimeline(awb, conversationId, 'tms_write_failed', { action, key, attempts: attempt, error: 'retries exhausted' });
  throw new TmsError('write retries exhausted', { kind: 'exhausted' });
}

const hasRef = (s, key) => [...(s?.history || []), ...(s?.reattempts || [])].some((h) => h?.reference === key);
