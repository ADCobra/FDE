// A local copy of the hosted Dellivery TMS sandbox (https://d2fx6o52qv8n2b.cloudfront.net),
// used by the tests, the offline eval and `npm run dev:mock`.
//
// It copies the real sandbox's API (paths, JSON shapes, error codes, date rules),
// which we checked by calling the real one, plus the behaviour the brief warns about:
//   - 30 requests per minute per API key (429 + Retry-After)
//   - random 500s ("the service is flaky")
//   - "lost responses": a write is applied but the caller gets a 500
// By default it does NOT de-duplicate on the Idempotency-Key header, so our own
// idempotency is what keeps a re-attempt from being booked twice. Pass
// { honorIdempotencyKey: true } to behave like the real sandbox, which does.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { istDate, addDays, weekday } from '../src/util/time.js';

// Pincodes the mock treats as "we don't deliver here" (the real list is the TMS's own).
const UNSERVICEABLE_PREFIXES = ['744', '194', '737', '791', '795', '796', '797', '798', '999'];

export function loadPackEvents(file = 'data/pilot-pack/ndr_events.jsonl') {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const err = (res, status, code, message) => res.status(status).json({ error: { code, message } });

export function createMockTms(options = {}) {
  const opts = {
    rateLimitPerMin: 30,
    rateWindowMs: 60_000, // the limit is per minute; the load test shrinks the window to run faster
    errorRate: 0.08, // chance any request returns 500 before doing anything
    lostWriteRate: 0.15, // chance a successful write still returns 500
    maxPerPage: 50,
    honorIdempotencyKey: false,
    random: Math.random,
    now: () => new Date(),
    ...options,
  };
  const seedEvents = opts.seedEvents || loadPackEvents(opts.seedFile);
  const stats = { requests: 0, rateLimited: 0 }; // counted for the load test

  // tenants: apiKey -> { shipments: Map(awb -> shipment), events: [ndr event], writes: [] }
  const tenants = new Map();

  function shipmentFrom(e) {
    return {
      awb: e.awb, brand: e.brand, status: 'NDR', payment_mode: e.payment_mode, cod_amount: e.cod_amount,
      address: { ...e.address }, next_attempt: null, opted_out: false, payment_link: null,
      timeline: [{ at: e.attempted_at, event: 'DELIVERY_FAILED', detail: e.reason_code }],
    };
  }

  function createTenant(name = 'tenant', fixedKey = null) {
    const apiKey = fixedKey || `tms_${crypto.randomBytes(18).toString('hex')}`;
    const events = seedEvents.map((e) => ({ ...structuredClone(e), status: 'open' }));
    const shipments = new Map(events.map((e) => [e.awb, shipmentFrom(e)]));
    const tenant = { id: `t${crypto.randomBytes(4).toString('hex')}`, name, apiKey, shipments, events, hits: [], writes: [], webhooks: [] };
    tenants.set(apiKey, tenant);
    if (!fixedKey) opts.onTenantCreated?.(tenant);
    return tenant;
  }

  const app = express();
  app.use(express.json());

  app.get('/', (req, res) => res.type('text/plain').send(DOCS));

  app.post('/v1/sandbox/tenants', (req, res) => {
    const t = createTenant(req.body?.name);
    res.status(201).json({ tenant_id: t.id, api_key: t.apiKey, ndr_events: t.events.length });
  });

  // ---- auth, rate limit, chaos ----
  app.use('/v1', (req, res, next) => {
    const key = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const tenant = tenants.get(key);
    if (!tenant) return err(res, 401, 'UNAUTHORIZED', 'Missing or invalid API key');
    const now = Date.now();
    stats.requests++;
    tenant.hits = tenant.hits.filter((t) => now - t < opts.rateWindowMs);
    if (tenant.hits.length >= opts.rateLimitPerMin) {
      stats.rateLimited++;
      const retryAfter = Math.ceil((opts.rateWindowMs - (now - tenant.hits[0])) / 1000);
      res.set('Retry-After', String(retryAfter));
      return err(res, 429, 'RATE_LIMITED', '30 requests per minute per key');
    }
    tenant.hits.push(now);
    if (opts.random() < opts.errorRate) return err(res, 500, 'INTERNAL', 'Upstream timeout');
    req.tenant = tenant;
    next();
  });

  // NDR feed: ?status=open|closed&page=1&per_page=50, or ?awb= for one shipment.
  app.get('/v1/ndr', (req, res) => {
    let list = req.tenant.events;
    if (req.query.awb) list = list.filter((e) => e.awb === req.query.awb);
    else list = list.filter((e) => e.status === (req.query.status || 'open'));
    const perPage = Math.min(Number(req.query.per_page) || opts.maxPerPage, opts.maxPerPage);
    const page = Math.max(1, Number(req.query.page) || 1);
    const data = list.slice((page - 1) * perPage, page * perPage).map(({ status, ...e }) => (req.query.awb ? { ...e, status } : e));
    res.json({ data, page, per_page: perPage, total: list.length, next_page: page * perPage < list.length ? page + 1 : null });
  });

  const findShipment = (req, res) => {
    const s = req.tenant.shipments.get(req.params.awb);
    if (!s) err(res, 404, 'NOT_FOUND', 'No such shipment');
    return s;
  };

  app.get('/v1/shipments/:awb', (req, res) => {
    const s = findShipment(req, res);
    if (s) res.json(s);
  });

  const pinValid = (pin) => /^[1-8]\d{5}$/.test(String(pin || ''));
  const pinServiceable = (pin) => pinValid(pin) && !UNSERVICEABLE_PREFIXES.some((p) => String(pin).startsWith(p));
  app.get('/v1/pincodes/:pincode', (req, res) => {
    const pin = req.params.pincode;
    res.json({ pincode: pin, valid: pinValid(pin), serviceable: pinServiceable(pin) });
  });

  // Every write goes through here: optional de-duplication, apply, maybe lose the response.
  function write(req, res, apply) {
    const s = findShipment(req, res);
    if (!s) return;
    const key = req.get('idempotency-key') || null;
    if (opts.honorIdempotencyKey && key) {
      const prev = req.tenant.writes.find((w) => w.key === key);
      if (prev) return res.status(200).json(prev.result);
    }
    const problem = apply(s, req.body || {});
    if (problem) return err(res, problem[0], problem[1], problem[2]);
    const event = req.tenant.events.find((e) => e.awb === s.awb);
    if (event) event.status = 'closed';
    const result = { awb: s.awb, status: s.status, next_attempt: s.next_attempt, address: s.address, payment_mode: s.payment_mode, payment_link: s.payment_link, opted_out: s.opted_out };
    req.tenant.writes.push({ key, awb: s.awb, path: req.path, at: new Date().toISOString(), result });
    if (opts.random() < opts.lostWriteRate) return err(res, 500, 'INTERNAL', 'Upstream timeout');
    res.status(200).json(result);
  }
  const log = (s, event, detail = '') => s.timeline.push({ at: new Date().toISOString(), event, detail });

  app.post('/v1/shipments/:awb/reattempt', (req, res) => write(req, res, (s, b) => {
    if (s.opted_out) return [409, 'OPTED_OUT', 'Customer opted out of messages'];
    if (s.status === 'RTO_CONFIRMED') return [409, 'RTO_CONFIRMED', 'Shipment is being returned'];
    const today = istDate(opts.now());
    const max = addDays(today, 3);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || b.date < today || b.date > max) return [422, 'BAD_DATE', `date must be between ${today} and ${max}`];
    if (weekday(b.date) === 0) return [422, 'BAD_DATE', 'no deliveries on Sunday'];
    if (!['morning', 'afternoon', 'evening'].includes(b.slot)) return [422, 'BAD_SLOT', 'slot must be morning, afternoon or evening'];
    s.status = 'REATTEMPT_SCHEDULED';
    s.next_attempt = { date: b.date, slot: b.slot };
    log(s, 'REATTEMPT_SCHEDULED', `${b.date} ${b.slot}${b.note ? `: ${b.note}` : ''}`);
  }));

  app.post('/v1/shipments/:awb/address', (req, res) => write(req, res, (s, b) => {
    if (!/^\d{6}$/.test(b.pincode || '')) return [422, 'BAD_PINCODE', 'pincode must be 6 digits'];
    if (!pinServiceable(b.pincode)) return [422, 'NOT_SERVICEABLE', 'We do not deliver to this pincode'];
    s.address = { line1: b.line1 || s.address.line1, ...(b.landmark ? { landmark: b.landmark } : {}), city: b.city || s.address.city, pincode: b.pincode };
    log(s, 'ADDRESS_UPDATED', `${s.address.line1}, ${b.pincode}`);
  }));

  app.post('/v1/shipments/:awb/payment-mode', (req, res) => write(req, res, (s, b) => {
    if (b.mode !== 'prepaid') return [422, 'BAD_MODE', 'Only prepaid is supported'];
    s.payment_mode = 'PREPAID_PENDING';
    s.payment_link = `https://pay.dellivery.example/${s.awb}`;
    log(s, 'PAYMENT_LINK_SENT', s.payment_link);
  }));

  app.post('/v1/shipments/:awb/rto', (req, res) => write(req, res, (s, b) => {
    s.status = 'RTO_CONFIRMED';
    s.next_attempt = null;
    log(s, 'RTO_CONFIRMED', b.reason || '');
  }));

  app.post('/v1/shipments/:awb/opt-out', (req, res) => write(req, res, (s) => {
    s.opted_out = true;
    log(s, 'CUSTOMER_OPTED_OUT');
  }));

  app.post('/v1/webhooks', (req, res) => {
    if (!/^https?:\/\//.test(req.body?.url || '')) return err(res, 422, 'BAD_URL', 'url required');
    req.tenant.webhooks.push(req.body.url);
    res.status(201).json({ url: req.body.url });
  });

  // Test helper: a fresh NDR for testing (also sent to registered webhooks as ndr.created).
  // With { awb } it is a NEW failed attempt on an existing shipment (the second try failed),
  // which only this mock supports.
  app.post('/v1/sandbox/ndr', (req, res) => {
    const t = req.tenant;
    const b = req.body || {};
    if (b.awb) {
      const s = t.shipments.get(b.awb);
      const prev = [...t.events].reverse().find((e) => e.awb === b.awb);
      if (!s || !prev) return err(res, 404, 'NOT_FOUND', 'No such shipment');
      const e = { ...structuredClone(prev), ndr_id: `${prev.ndr_id}-R${(prev.attempt_no || 1) + 1}`, attempt_no: (prev.attempt_no || 1) + 1,
        reason_code: b.reason_code || 'CUSTOMER_NOT_REACHABLE', courier_remark: 'Second attempt failed', attempted_at: new Date().toISOString() };
      delete e.status;
      t.events.push({ ...e, status: 'open' });
      s.status = 'NDR';
      s.next_attempt = null;
      log(s, 'DELIVERY_FAILED', e.reason_code);
      for (const url of t.webhooks) fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'ndr.created', data: e }) }).catch(() => {});
      return res.status(201).json(e);
    }
    // Copy a seed NDR with the same reason, so the courier's remark matches the reason code
    // (a remark saying "customer didn't order" on an "unreachable" NDR would mislead tests).
    const sameReason = b.reason_code ? seedEvents.filter((x) => x.reason_code === b.reason_code) : [];
    const pool = sameReason.length ? sameReason : seedEvents;
    const template = pool[t.events.length % pool.length];
    const id = crypto.randomBytes(4).toString('hex').toUpperCase();
    const e = {
      ...structuredClone(template), ndr_id: `NDRS${id}`, awb: `DLVS${id}`,
      reason_code: b.reason_code || template.reason_code, attempted_at: new Date().toISOString(),
      customer: { ...template.customer, name: b.customer_name || template.customer.name, preferred_language: b.language ?? null },
    };
    t.events.push({ ...e, status: 'open' });
    t.shipments.set(e.awb, shipmentFrom(e));
    for (const url of t.webhooks) fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'ndr.created', data: e }) }).catch(() => {});
    res.status(201).json(e);
  });

  return { app, tenants, createTenant, options: opts, stats };
}

const DOCS = `Dellivery TMS API (local mock of the sandbox)
Auth: Authorization: Bearer <key>. Get a key: POST /v1/sandbox/tenants {"name"}.
Limits: 30 requests per minute per key (429 + Retry-After). The service is flaky; retry 5xx.
GET  /v1/ndr?status=open|closed&page=1&per_page=50     NDR events, paginated (next_page null at the end); ?awb= for one
GET  /v1/shipments/{awb}                                shipment, status and timeline
POST /v1/shipments/{awb}/reattempt  {"date":"YYYY-MM-DD","slot":"morning|afternoon|evening","note"}
POST /v1/shipments/{awb}/address    {"line1","landmark","city","pincode"}
POST /v1/shipments/{awb}/payment-mode {"mode":"prepaid"}
POST /v1/shipments/{awb}/rto        {"reason"}
POST /v1/shipments/{awb}/opt-out    {}
GET  /v1/pincodes/{pincode}         serviceability
POST /v1/webhooks {"url"}           receive ndr.created events
POST /v1/sandbox/ndr {"reason_code","language","customer_name"}  create a fresh NDR for testing
Writes accept an Idempotency-Key header (this mock ignores it unless honorIdempotencyKey is on).
Re-attempt dates: today to 3 days ahead (IST), not Sunday.
`;
