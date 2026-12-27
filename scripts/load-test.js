// Load test: 1,000 customers chatting at the same moment.
//
//   node scripts/load-test.js            (about a minute; no API keys needed)
//
// Part 1, burst: 1,000 chats start at once through the contest's eval endpoints, each
//   customer says "tomorrow evening", then taps "yes" TWICE at the same instant (a double
//   tap). The mock TMS keeps its usual chaos: 8% of calls fail with a 500 and 15% of
//   writes succeed but lose their reply. To fit 1,000 chats in a minute, the TMS rate
//   limit is lifted for this part (the real one would take about two hours on one key).
//   We check: every request answered, nothing crashed, and no parcel booked twice.
// Part 2, rate limit: 60 chats at once on ONE key with the real limit of 30 calls per
//   window. The window is 3 seconds instead of 60 (same rule, 20 times faster).
//   We check: the TMS never had to refuse us (no 429s), because our own limiter waits.
// Connections: all 1,000 customers are in flight at once, sent over a pool of 200 kept-open
// connections, the way a webhook sender or a proxy talks to us. (Opening 1,000 brand-new
// connections in the same millisecond overflows macOS's queue of 128 waiting connections:
// the first run got 265 connect timeouts that way, before the app saw the requests.)
// The AI is switched off here: the free Gemini key allows only a few calls a minute, so
// with AI the test would only measure Gemini's queue. Replies come from the rules.
import http from 'node:http';

process.env.LLM_DISABLED = 'true';
const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
/** POST JSON over the shared connection pool. */
function httpPost(url, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(url, { method: 'POST', agent, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ ok: res.statusCode < 300, status: res.statusCode, data: json }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
process.env.NODE_ENV = 'test';
const { createMockTms, loadPackEvents } = await import('../mock-tms/app.js');
const { config } = await import('../src/config.js');
const { openDb } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { SlidingWindowLimiter } = await import('../src/tms/rateLimiter.js');

config.evalHooksEnabled = true;
config.quietHours = null;
const listen = (app) => new Promise((r) => { const s = app.listen(0, () => r(s)); });
const pct = (list, p) => { const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function setup({ events, mockOpts, limiter }) {
  const mock = createMockTms({ seedEvents: events, ...mockOpts });
  const mockServer = await listen(mock.app);
  const tenant = mock.createTenant('load');
  config.tms.baseUrl = `http://127.0.0.1:${mockServer.address().port}`;
  const db = openDb(':memory:');
  const ctx = createApp({ db, opsPassword: '', tmsOptions: { limiter, maxRetries: 8 } });
  const appServer = await listen(ctx.app);
  const base = `http://127.0.0.1:${appServer.address().port}`;
  const timings = [];
  const errors = {};
  let failed = 0;
  const post = async (path, body) => {
    const t0 = performance.now();
    try {
      const res = await httpPost(base + path, body);
      const { data } = res;
      timings.push(performance.now() - t0);
      if (!res.ok) { failed++; errors[`${res.status} ${data?.error || ''}`.slice(0, 120)] = (errors[`${res.status} ${data?.error || ''}`.slice(0, 120)] || 0) + 1; return null; }
      return data;
    } catch (e) { failed++; errors[`network ${e.code || e.message}`] = (errors[`network ${e.code || e.message}`] || 0) + 1; return null; }
  };
  const close = () => { appServer.close(); mockServer.close(); };
  return { mock, tenant, db, post, timings, errors, failedCount: () => failed, close };
}

/** One customer: start, give a day, then double-tap "yes". */
async function customer(env, awb) {
  const start = await env.post('/api/eval/conversations', { awb, tms_api_key: env.tenant.apiKey });
  if (!start) return;
  const id = start.conversation_id;
  await env.post(`/api/eval/conversations/${id}/messages`, { text: 'tomorrow evening' });
  await Promise.all([
    env.post(`/api/eval/conversations/${id}/messages`, { text: 'yes' }),
    env.post(`/api/eval/conversations/${id}/messages`, { text: 'yes' }),
  ]);
}

/** Counts parcels that got more than one new delivery booked in the TMS. */
function doubleBookings(tenant) {
  let doubles = 0;
  let booked = 0;
  for (const s of tenant.shipments.values()) {
    const n = s.timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED').length;
    if (n >= 1) booked++;
    if (n > 1) doubles++;
  }
  return { booked, doubles };
}

const all = loadPackEvents();
// Customers who couldn't be reached or asked for a later day: "tomorrow evening" is a
// sensible answer for all of them.
const reachable = all.filter((e) => ['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED'].includes(e.reason_code));
const burst = reachable.slice(0, 1000);
const rest = all.filter((e) => !burst.includes(e)).slice(0, 1000 - burst.length);
const events = [...burst, ...rest];

// ---------- Part 1: burst ----------
console.log(`Part 1: ${events.length} chats at once, mock TMS chaos on (8% errors, 15% lost write replies)…`);
const p1 = await setup({ events, mockOpts: { rateLimitPerMin: 1e9 }, limiter: new SlidingWindowLimiter({ limit: 1e9 }) });
const t1 = performance.now();
await Promise.all(events.map((e) => customer(p1, e.awb)));
const seconds1 = (performance.now() - t1) / 1000;
const convs = p1.db.listConversations({ limit: 100000 });
const resolved = convs.filter((c) => c.status === 'resolved').length;
const dup1 = doubleBookings(p1.tenant);
const part1 = {
  chats_started: convs.length,
  http_requests: p1.timings.length + p1.failedCount(),
  failed_requests: p1.failedCount(),
  errors: p1.errors,
  deliveries_booked: dup1.booked,
  double_bookings: dup1.doubles,
  chats_resolved: resolved,
  tms_requests: p1.mock.stats.requests,
  seconds: Number(seconds1.toFixed(1)),
  latency_ms: { p50: Math.round(pct(p1.timings, 50)), p95: Math.round(pct(p1.timings, 95)), max: Math.round(Math.max(...p1.timings)) },
};
p1.close();
console.log(part1);

// ---------- Part 2: rate limit holds ----------
const WINDOW = 3000;
console.log(`\nPart 2: 60 chats at once on one key, limit 30 calls per ${WINDOW / 1000} s window…`);
const p2Events = reachable.slice(0, 60);
const p2 = await setup({
  events: p2Events,
  mockOpts: { rateLimitPerMin: 30, rateWindowMs: WINDOW, errorRate: 0, lostWriteRate: 0 },
  limiter: new SlidingWindowLimiter({ limit: 30, windowMs: WINDOW }),
});
const t2 = performance.now();
await Promise.all(p2Events.map((e) => customer(p2, e.awb)));
const seconds2 = (performance.now() - t2) / 1000;
const dup2 = doubleBookings(p2.tenant);
const part2 = {
  chats: p2Events.length,
  tms_requests: p2.mock.stats.requests,
  tms_refused_429: p2.mock.stats.rateLimited,
  failed_requests: p2.failedCount(),
  deliveries_booked: dup2.booked,
  double_bookings: dup2.doubles,
  seconds: Number(seconds2.toFixed(1)),
  // The first 30 calls go at once; each further 30 waits one window.
  fastest_possible_seconds: Number(((Math.ceil(p2.mock.stats.requests / 30) - 1) * (WINDOW / 1000)).toFixed(1)),
};
p2.close();
console.log(part2);

const ok = part1.failed_requests === 0 && part1.double_bookings === 0 && part2.tms_refused_429 === 0 && part2.double_bookings === 0;
console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${part1.chats_started} chats at once, ${part1.failed_requests} failed requests, ${part1.double_bookings} double bookings; rate limit: ${part2.tms_refused_429} refusals from the TMS.`);
process.exit(ok ? 0 : 1);
