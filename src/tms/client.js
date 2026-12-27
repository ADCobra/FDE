// HTTP client for the Dellivery TMS.
//
// Reads (GET) are safe to repeat, so `request()` retries them with exponential
// backoff + jitter on 429, 5xx, timeouts and network errors.
// Writes are NOT retried here: `writeOnce()` makes exactly one attempt and tells
// the caller what kind of failure happened. src/tms/writeback.js decides whether
// a retry is safe (it first reads the shipment back to see if the write landed).
//
// All endpoint paths live in ENDPOINTS. They match the hosted sandbox's docs
// (https://d2fx6o52qv8n2b.cloudfront.net/), checked against the live API.
import { SlidingWindowLimiter, defaultSleep } from './rateLimiter.js';
import { log } from '../util/log.js';
import { config } from '../config.js';

export const ENDPOINTS = {
  ndrEvents: () => '/v1/ndr',
  shipment: (awb) => `/v1/shipments/${encodeURIComponent(awb)}`,
  pincode: (pin) => `/v1/pincodes/${encodeURIComponent(pin)}`,
  reattempt: (awb) => ['POST', `/v1/shipments/${encodeURIComponent(awb)}/reattempt`],
  address: (awb) => ['POST', `/v1/shipments/${encodeURIComponent(awb)}/address`],
  paymentMode: (awb) => ['POST', `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`],
  rto: (awb) => ['POST', `/v1/shipments/${encodeURIComponent(awb)}/rto`],
  optOut: (awb) => ['POST', `/v1/shipments/${encodeURIComponent(awb)}/opt-out`],
  createTenant: () => '/v1/sandbox/tenants',
};

// kind: 'rate_limited' (not applied, wait and retry), 'ambiguous' (may or may not
// have been applied: 5xx, timeout, network), 'conflict' (409), 'client' (4xx, do not retry)
export class TmsError extends Error {
  constructor(message, { status = 0, kind = 'ambiguous', body = null, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'TmsError';
    this.status = status;
    this.kind = kind;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

// One limiter shared by every client in the process, keyed by API key.
const sharedLimiter = new SlidingWindowLimiter({ limit: config.tms.rateLimitPerMin });

export class TmsClient {
  constructor({
    baseUrl, apiKey, limiter = sharedLimiter, maxRetries = 6, timeoutMs = 10_000,
    baseDelayMs = 400, maxDelayMs = 15_000, sleep = defaultSleep, fetchImpl = globalThis.fetch,
  }) {
    Object.assign(this, { baseUrl: baseUrl.replace(/\/$/, ''), apiKey, limiter, maxRetries, timeoutMs, baseDelayMs, maxDelayMs, sleep, fetchImpl });
    this.stats = { requests: 0, retries: 0, rateLimited: 0, serverErrors: 0 };
  }

  backoffMs(attempt) {
    const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt);
    return exp / 2 + Math.random() * (exp / 2); // "equal jitter"
  }

  // One HTTP attempt. Returns parsed JSON for 2xx, throws TmsError otherwise.
  async sendOnce(method, path, { body, headers = {}, query, background = false } = {}) {
    // Background reads leave a third of the per-minute budget free for people.
    const done = await this.limiter.acquire(this.apiKey, { reserve: background ? Math.ceil(this.limiter.limit / 3) : 0 });
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    this.stats.requests++;
    let res;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      done?.();
      throw new TmsError(`network error: ${err.message}`, { kind: 'ambiguous' });
    }
    done?.(); // the TMS has answered: count this call from now (see rateLimiter.js)
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (res.ok) return data;

    if (res.status === 429) {
      this.stats.rateLimited++;
      const retryAfterMs = Number(res.headers.get('retry-after') || 1) * 1000;
      throw new TmsError('rate limited', { status: 429, kind: 'rate_limited', body: data, retryAfterMs });
    }
    if (res.status >= 500) {
      this.stats.serverErrors++;
      throw new TmsError(`TMS ${res.status}`, { status: res.status, kind: 'ambiguous', body: data });
    }
    // The sandbox sends { error: { code, message } }. A 409 OPTED_OUT / RTO_CONFIRMED is a
    // definite "no", not an "it may have happened", so it is a client error, not a conflict.
    const code = data?.error?.code || null;
    if (res.status === 409 && !['OPTED_OUT', 'RTO_CONFIRMED'].includes(code)) throw new TmsError('conflict', { status: 409, kind: 'conflict', body: data });
    const err = new TmsError(`TMS ${res.status} ${code || ''}: ${data?.error?.message || JSON.stringify(data)}`, { status: res.status, kind: 'client', body: data });
    err.code = code;
    throw err;
  }

  // Safe (read) request with retries.
  async request(method, path, opts = {}) {
    let lastError;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.sendOnce(method, path, opts);
      } catch (err) {
        lastError = err;
        if (!(err instanceof TmsError) || err.kind === 'client' || err.kind === 'conflict') throw err;
        if (attempt === this.maxRetries) break;
        this.stats.retries++;
        const wait = err.kind === 'rate_limited' ? err.retryAfterMs : this.backoffMs(attempt);
        log.debug('tms retry', { path, attempt: attempt + 1, kind: err.kind, waitMs: Math.round(wait) });
        await this.sleep(wait);
      }
    }
    throw lastError;
  }

  // Walks every page of a list endpoint. The sandbox uses ?page=&per_page= (max 50)
  // and returns { data, next_page }, with next_page null on the last page.
  async *paginate(path, { perPage = 50, query = {}, maxPages = Infinity, background = false } = {}) {
    let page = 1;
    for (let n = 0; n < maxPages && page; n++) {
      const body = await this.request('GET', path, { query: { ...query, page, per_page: perPage }, background });
      for (const item of body?.data || []) yield item;
      page = body?.next_page || null;
    }
  }

  getShipment(awb) {
    return this.request('GET', ENDPOINTS.shipment(awb));
  }

  // Finds the latest NDR event for one AWB (falls back to the shipment's own ndr block).
  async getNdrForAwb(awb) {
    let latest = null;
    for await (const e of this.paginate(ENDPOINTS.ndrEvents(), { query: { awb } })) {
      if (e.awb === awb) latest = e;
    }
    return latest;
  }

  // -> { pincode, valid, serviceable }
  checkPincode(pincode) {
    return this.request('GET', ENDPOINTS.pincode(pincode));
  }

  // Exactly one write attempt. `action` is one of reattempt | address | paymentMode | rto | optOut.
  // The key goes in the Idempotency-Key header: the sandbox de-duplicates on it.
  writeOnce(action, awb, payload, idempotencyKey) {
    const [method, path] = ENDPOINTS[action](awb);
    return this.sendOnce(method, path, { body: payload, headers: { 'Idempotency-Key': idempotencyKey } });
  }

  static async createTenant(baseUrl, name = 'ndr-rescue') {
    const res = await fetch(baseUrl.replace(/\/$/, '') + ENDPOINTS.createTenant(), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error(`could not create TMS tenant: ${res.status}`);
    return res.json();
  }
}

// Clients are cached per API key so every conversation using a key shares stats.
const clients = new Map();
export function tmsClientFor(apiKey, options) {
  if (!clients.has(apiKey)) clients.set(apiKey, new TmsClient({ ...options, apiKey }));
  return clients.get(apiKey);
}
