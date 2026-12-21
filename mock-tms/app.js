// A local stand-in for the hosted TMS sandbox. It reproduces the behaviour the
// brief warns about so our client is tested against it:
//   - 30 requests per minute per API key (429 + Retry-After)
//   - random 500 errors
//   - paginated NDR feed
//   - "lost responses": a write is applied but the caller gets a 500
// It deliberately does NOT de-duplicate repeated writes: idempotency is the
// client's job. Pass { honorIdempotencyKey: true } to see the friendlier mode.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';

const UNSERVICEABLE_PREFIXES = ['744', '194', '737', '791', '795', '796', '797', '798'];

export function createMockTms(options = {}) {
  const opts = {
    rateLimitPerMin: 30,
    errorRate: 0.08, // chance any request returns 500 before doing anything
    lostWriteRate: 0.15, // chance a successful write still returns 500
    pageSize: 50,
    honorIdempotencyKey: false,
    random: Math.random,
    seedFile: 'data/ndr_events.json',
    ...options,
  };
  const seedEvents = opts.seedEvents || JSON.parse(fs.readFileSync(opts.seedFile, 'utf8'));

  // tenants: apiKey -> { id, shipments: Map(awb -> shipment), events: [], requestLog: [] }
  const tenants = new Map();

  function createTenant(name = 'tenant', fixedKey = null) {
    const apiKey = fixedKey || `tms_sk_${crypto.randomBytes(12).toString('hex')}`;
    const shipments = new Map();
    for (const e of seedEvents) shipments.set(e.awb, structuredClone(e.shipment));
    const events = seedEvents.map(({ shipment, ...rest }) => rest);
    const tenant = { id: `ten_${crypto.randomBytes(4).toString('hex')}`, name, apiKey, shipments, events, hits: [], writes: [] };
    tenants.set(apiKey, tenant);
    if (!fixedKey) opts.onTenantCreated?.(tenant);
    return tenant;
  }

  const app = express();
  app.use(express.json());

  app.get('/', (req, res) => res.type('text/plain').send(DOCS));

  app.post('/v1/sandbox/tenants', (req, res) => {
    const t = createTenant(req.body?.name);
    res.status(201).json({ tenant_id: t.id, api_key: t.apiKey, shipments: t.shipments.size });
  });

  // ---- auth, rate limit, chaos ----
  app.use('/v1', (req, res, next) => {
    const key = (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.get('x-api-key');
    const tenant = tenants.get(key);
    if (!tenant) return res.status(401).json({ error: 'invalid_api_key' });
    const now = Date.now();
    tenant.hits = tenant.hits.filter((t) => now - t < 60_000);
    if (tenant.hits.length >= opts.rateLimitPerMin) {
      const retryAfter = Math.ceil((60_000 - (now - tenant.hits[0])) / 1000);
      return res.status(429).set('Retry-After', String(retryAfter)).json({ error: 'rate_limited' });
    }
    tenant.hits.push(now);
    if (opts.random() < opts.errorRate) return res.status(500).json({ error: 'internal_error' });
    req.tenant = tenant;
    next();
  });

  app.get('/v1/ndr-events', (req, res) => {
    const { events } = req.tenant;
    const limit = Math.min(Number(req.query.limit) || opts.pageSize, 100);
    const start = req.query.cursor ? Number(Buffer.from(req.query.cursor, 'base64url').toString()) : 0;
    let list = events;
    if (req.query.awb) list = events.filter((e) => e.awb === req.query.awb);
    const data = list.slice(start, start + limit);
    const next = start + limit < list.length ? Buffer.from(String(start + limit)).toString('base64url') : null;
    res.json({ data, next_cursor: next, total: list.length });
  });

  const findShipment = (req, res) => {
    const s = req.tenant.shipments.get(req.params.awb);
    if (!s) res.status(404).json({ error: 'shipment_not_found' });
    return s;
  };

  app.get('/v1/shipments/:awb', (req, res) => {
    const s = findShipment(req, res);
    if (s) res.json(s);
  });

  app.get('/v1/pincodes/:pincode', (req, res) => {
    const pin = req.params.pincode;
    if (!/^[1-8]\d{5}$/.test(pin)) return res.status(422).json({ error: 'invalid_pincode' });
    res.json({ pincode: pin, serviceable: !UNSERVICEABLE_PREFIXES.some((p) => pin.startsWith(p)) });
  });

  // Every write goes through here: optional idempotency, apply, maybe lose the response.
  function write(req, res, apply) {
    const s = findShipment(req, res);
    if (!s) return;
    const key = req.get('idempotency-key') || req.body?.reference || null;
    if (opts.honorIdempotencyKey && key) {
      const prev = req.tenant.writes.find((w) => w.key === key);
      if (prev) return res.status(200).json(prev.result);
    }
    const error = apply(s, req.body || {});
    if (error) return res.status(422).json({ error });
    const at = new Date().toISOString();
    s.history.push({ type: req.writeType, at, reference: key, payload: req.body });
    const result = { ok: true, awb: s.awb, status: s.status, at };
    req.tenant.writes.push({ key, type: req.writeType, awb: s.awb, at, result });
    if (opts.random() < opts.lostWriteRate) return res.status(500).json({ error: 'upstream_timeout' });
    res.status(200).json(result);
  }
  const tag = (type) => (req, res, next) => { req.writeType = type; next(); };

  app.post('/v1/shipments/:awb/reattempt', tag('REATTEMPT_SCHEDULED'), (req, res) => write(req, res, (s, b) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return 'date_required';
    if (s.status === 'RTO_INITIATED') return 'shipment_in_rto';
    s.reattempts.push({ date: b.date, slot: b.slot || 'ANY', reference: req.get('idempotency-key') || b.reference || null });
    s.status = 'REATTEMPT_SCHEDULED';
  }));

  app.patch('/v1/shipments/:awb/address', tag('ADDRESS_UPDATED'), (req, res) => write(req, res, (s, b) => {
    if (!/^[1-8]\d{5}$/.test(b.pincode || '')) return 'invalid_pincode';
    s.address = { ...s.address, line1: b.line1 || s.address.line1, landmark: b.landmark ?? s.address.landmark, pincode: b.pincode, city: b.city || s.address.city };
  }));

  app.post('/v1/shipments/:awb/payment-mode', tag('PAYMENT_MODE_CHANGED'), (req, res) => write(req, res, (s, b) => {
    if (!['PREPAID', 'COD'].includes(b.mode)) return 'invalid_mode';
    s.payment_mode = b.mode;
  }));

  app.post('/v1/shipments/:awb/rto', tag('RTO_CONFIRMED'), (req, res) => write(req, res, (s) => {
    s.status = 'RTO_INITIATED';
  }));

  // Webhook-style push of new NDRs is simulated by POST /v1/sandbox/ndr (test helper).
  app.post('/v1/sandbox/ndr', (req, res) => {
    const { awb, reason_code = 'CUSTOMER_UNAVAILABLE' } = req.body || {};
    const s = req.tenant.shipments.get(awb);
    if (!s) return res.status(404).json({ error: 'shipment_not_found' });
    const event = { event_id: `ndr_${crypto.randomBytes(4).toString('hex')}`, type: 'NDR', awb, reason_code, reason_text: reason_code, attempt_number: (s.ndr.attempt_number || 1) + 1, occurred_at: new Date().toISOString() };
    s.ndr = { ...s.ndr, reason_code, attempt_number: event.attempt_number };
    req.tenant.events.push(event);
    res.status(201).json(event);
  });

  return { app, tenants, createTenant, options: opts };
}

const DOCS = `Mock Dellivery TMS (local stand-in for the hosted sandbox)

POST  /v1/sandbox/tenants                -> { api_key }
Auth: Authorization: Bearer <api_key>   (or X-API-Key)
Limits: 30 requests/minute/key (429 + Retry-After). Random 500s. Writes may succeed and still return 500.

GET   /v1/ndr-events?limit=&cursor=&awb= -> { data: [event], next_cursor }
GET   /v1/shipments/{awb}                -> shipment
GET   /v1/pincodes/{pincode}             -> { serviceable }
POST  /v1/shipments/{awb}/reattempt      { date: YYYY-MM-DD, slot: MORNING|AFTERNOON|EVENING|ANY }
PATCH /v1/shipments/{awb}/address        { line1, landmark, pincode, city }
POST  /v1/shipments/{awb}/payment-mode   { mode: PREPAID|COD }
POST  /v1/shipments/{awb}/rto            { reason }
Optional header on writes: Idempotency-Key (recorded in shipment.history[].reference)
`;
