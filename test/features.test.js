// Tests for the 17 improvements: courier notes, offered days, map pin, photo, voice
// note, pay-now link, feedback, quiet hours, delivery-day reminder, a second failed
// try, brand voice, the A/B test, weekly report and the console login.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockTms, fastSleep, awbWithReason } from './helpers.js';
import { config } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { SlidingWindowLimiter } from '../src/tms/rateLimiter.js';
import { istDate, addDays, inQuietHours, quietHoursEnd } from '../src/util/time.js';
import { checkPinAgainstPincode } from '../src/agent/geo.js';
import { extractCourierNote } from '../src/agent/nlu.js';
import { weeklyReport, writeWeeklyEmails } from '../src/reports.js';

process.env.LLM_DISABLED = 'true';
let tms; let server; let base; let db; let ctx;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ndr-features-'));

before(async () => {
  tms = await startMockTms({ n: 200, errorRate: 0, lostWriteRate: 0, rateLimitPerMin: 1e6 });
  config.tms.baseUrl = tms.baseUrl;
  config.uploadDir = path.join(tmpDir, 'uploads');
  db = openDb();
  // A fake "speech to text" so the voice-note test needs no API key.
  const transcribe = async ({ audio }) => ({ text: Buffer.from(audio, 'base64').toString('utf8'), usage: null, model: 'fake' });
  // opsPassword '': the console is open in these tests, whatever .env says (the login has its own test).
  ctx = createApp({ db, opsPassword: '', transcribe, tmsOptions: { limiter: new SlidingWindowLimiter({ limit: 1e6 }), sleep: fastSleep } });
  server = await new Promise((r) => { const s = ctx.app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await tms.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

const post = async (p, body) => {
  const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
// A customer chat (not the contest's eval channel), started the way the console does.
const startChat = async (awb) => (await ctx.orchestrator.startFromTms({ awb, apiKey: tms.apiKey, channel: 'webchat' })).conversation;
const say = (id, text) => post(`/api/chat/${id}/messages`, { text }).then((r) => r.body.messages.map((m) => m.text).join('\n'));
const shipment = (awb) => tms.tenant.shipments.get(awb);
const lastReattempt = (awb) => shipment(awb).timeline.filter((t) => t.event === 'REATTEMPT_SCHEDULED').at(-1);

test('the bot offers the two nearest days, and "1" picks the first', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 3);
  const conv = await startChat(awb);
  const opening = db.getMessages(conv.id)[0].text;
  assert.match(opening.split('\n').at(-1), /1.*2/); // "Reply 1 for Mon, 28 Dec or 2 for Tue, 29 Dec" in their language
  const offers = db.getConversation(conv.id).draft.offers;
  assert.equal(offers.length, 2);
  for (const d of offers) assert.notEqual(new Date(`${d}T00:00:00Z`).getUTCDay(), 0, 'never a Sunday');
  const chat = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
  assert.equal(chat.suggestions.length, 2); // tap-to-reply buttons on the chat page
  await say(conv.id, chat.suggestions[0]); // the button text, e.g. "1 · Mon, 28 Dec"
  assert.equal(db.getConversation(conv.id).draft.date, offers[0]);
  // Next the time of day, then YES: every step can be one tap.
  const chat2 = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
  assert.equal(chat2.suggestions.length, 3);
  await say(conv.id, chat2.suggestions[2]);
  assert.equal(db.getConversation(conv.id).draft.slot, 'EVENING');
  const chat3 = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
  assert.deepEqual(chat3.suggestions, ['YES']);
  await say(conv.id, 'YES');
  assert.deepEqual(shipment(awb).next_attempt, { date: offers[0], slot: 'evening' }); // what the TMS now has
  assert.equal(db.getConversation(conv.id).status, 'resolved');
});

test('the one-tap time-of-day answers are understood by the rules in all nine languages', async () => {
  const { understandRules } = await import('../src/agent/nlu.js');
  const words = {
    en: ['Morning', 'Afternoon', 'Evening'], hinglish: ['Subah', 'Dopahar', 'Shaam'], hi: ['सुबह', 'दोपहर', 'शाम'],
    ta: ['காலை', 'மதியம்', 'மாலை'], tanglish: ['Kaalai', 'Madhiyam', 'Maalai'], bn: ['সকাল', 'দুপুর', 'সন্ধ্যা'],
    te: ['ఉదయం', 'మధ్యాహ్నం', 'సాయంత్రం'], mr: ['सकाळी', 'दुपारी', 'संध्याकाळी'], kn: ['ಬೆಳಿಗ್ಗೆ', 'ಮಧ್ಯಾಹ್ನ', 'ಸಂಜೆ'],
  };
  for (const [lang, [m, a, e]] of Object.entries(words)) {
    const slot = (t) => understandRules(t, { today: '2026-12-28', state: 'await_slot' }).slot;
    assert.deepEqual([slot(m), slot(a), slot(e)], ['MORNING', 'AFTERNOON', 'EVENING'], lang);
  }
});

test('a note for the courier goes into the re-attempt the TMS gets', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 4);
  const conv = await startChat(awb);
  const r1 = await say(conv.id, 'tomorrow evening, and please call me before coming');
  assert.match(r1, /Note for the courier: call me before coming/);
  await say(conv.id, 'yes');
  assert.match(lastReattempt(awb).detail, /Customer says: call me before coming/);
  assert.equal(extractCourierNote('kal shaam bhej do, guard ko de dena'), 'guard ko de dena');
  assert.equal(extractCourierNote('I want to talk to a person'), null);
});

test('map pin: checked against the pincode, passed to the courier', async () => {
  assert.equal(checkPinAgainstPincode({ lat: 19.1, lng: 72.9 }, '400013').result, 'ok');
  assert.equal(checkPinAgainstPincode({ lat: 28.6, lng: 77.2 }, '400013').result, 'far');
  assert.equal(checkPinAgainstPincode({ lat: 28.6, lng: 77.2 }, '781001').result, 'unknown');
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 5);
  const conv = await startChat(awb);
  const pin = shipment(awb).address.pincode;
  const near = { 400: [19.07, 72.88], 110: [28.61, 77.2], 560: [12.97, 77.59], 302: [26.91, 75.79], 411: [18.52, 73.86], 641: [11.02, 76.96], 226: [26.85, 80.95], 500: [17.39, 78.49], 600: [13.08, 80.27], 800: [25.59, 85.14] }[pin.slice(0, 3)];
  const { body } = await post(`/api/chat/${conv.id}/location`, { lat: near[0], lng: near[1] });
  assert.match(body.messages[0].text, /matches pincode/);
  assert.equal((await post(`/api/chat/${conv.id}/location`, { lat: 'x', lng: 1 })).status, 400);
  await say(conv.id, 'tomorrow morning');
  await say(conv.id, 'yes');
  assert.match(lastReattempt(awb).detail, /Map pin: https:\/\/maps\.google\.com/);
});

test('doorstep photo: saved, shown in the chat, linked for the courier', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 6);
  const conv = await startChat(awb);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]).toString('base64');
  const { body } = await post(`/api/chat/${conv.id}/photo`, { image: jpeg });
  assert.match(body.messages[0].text, /📷/);
  const img = await fetch(`${base}/api/chat/${conv.id}/photos/${body.file}`);
  assert.equal(img.status, 200);
  assert.equal((await post(`/api/chat/${conv.id}/photo`, { image: Buffer.from('not an image').toString('base64') })).status, 400);
  await say(conv.id, 'tomorrow morning');
  await say(conv.id, 'yes');
  assert.match(lastReattempt(awb).detail, /Doorstep photo: .*\/photos\//);
});

test('voice note: transcribed, then handled like a typed message', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 7);
  const conv = await startChat(awb);
  const { body } = await post(`/api/chat/${conv.id}/voice`, { audio: Buffer.from('kal shaam').toString('base64'), mime: 'audio/wav' });
  assert.equal(body.transcript, 'kal shaam');
  assert.ok(db.getMessages(conv.id).some((m) => m.text === '🎤 kal shaam'));
  assert.equal(db.getConversation(conv.id).state, 'await_confirm');
});

test('pay-now test link: the page marks the order paid and the chat says so', async () => {
  const awb = awbWithReason('COD_NOT_READY', 200, 1);
  const conv = await startChat(awb);
  await say(conv.id, '3');
  const done = await say(conv.id, 'yes');
  assert.match(done, new RegExp(`/pay/${conv.id}`)); // the chat's random id, not the tracking number
  const info = await (await fetch(`${base}/api/pay/${conv.id}`)).json();
  assert.equal(info.paid, false);
  assert.equal(info.awb, awb);
  // A tracking number, or a chat that didn't choose to pay online, has no pay page.
  assert.equal((await fetch(`${base}/api/pay/${awb}`)).status, 404);
  const other = await startChat(awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 9));
  assert.equal((await post(`/api/pay/${other.id}`, {})).status, 404);
  await post(`/api/pay/${conv.id}`, {});
  assert.ok(db.getConversation(conv.id).paid_at);
  assert.match(db.getMessages(conv.id).at(-1).text, /received ✅ \(test payment\)/);
});

test('feedback: asked after a rescue, the answer is stored', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 8);
  const conv = await startChat(awb);
  await say(conv.id, 'tomorrow evening');
  const done = await say(conv.id, 'yes');
  assert.match(done, /Was this chat helpful\?/);
  const thanks = await say(conv.id, '👍');
  assert.match(thanks, /Thank you for the feedback/);
  assert.equal(db.getConversation(conv.id).feedback, 'up');
  const m = await (await fetch(`${base}/api/ops/metrics`)).json();
  assert.ok(m.feedback.up >= 1);
});

test('quiet hours: a chat we start at night waits until morning', async () => {
  const hours = { start: 22, end: 8 };
  const night = new Date('2026-12-27T17:30:00Z'); // 11 PM IST
  assert.equal(inQuietHours(night, hours), true);
  assert.equal(inQuietHours(new Date('2026-12-27T06:30:00Z'), hours), false); // noon IST
  assert.equal(quietHoursEnd(night, hours).toISOString(), '2026-12-28T02:30:00.000Z'); // 8 AM IST
  const saved = config.quietHours;
  config.quietHours = { start: 0, end: 24 }; // always quiet, for the test
  try {
    const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 9);
    const { conversation, scheduled } = ctx.orchestrator.startConversation({ shipmentRaw: shipment(awb), apiKey: tms.apiKey, respectQuietHours: true });
    assert.equal(scheduled, true);
    assert.equal(conversation.status, 'scheduled');
    assert.equal(db.getMessages(conversation.id).length, 0);
    await post(`/api/ops/conversations/${conversation.id}/send-now`, {});
    assert.equal(db.getConversation(conversation.id).status, 'active');
    assert.equal(db.getMessages(conversation.id).length, 1);
  } finally { config.quietHours = saved; }
});

test('delivery day: one morning reminder', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 10);
  const conv = await startChat(awb);
  await say(conv.id, 'tomorrow evening');
  await say(conv.id, 'yes');
  const date = db.getConversation(conv.id).outcome.date;
  const saved = config.quietHours;
  config.quietHours = null;
  try {
    const sched = (await import('../src/scheduler.js')).createScheduler({ db, orchestrator: ctx.orchestrator, now: () => Date.parse(`${date}T04:00:00Z`) }); // 9:30 AM IST
    await sched.tick();
    await sched.tick();
  } finally { config.quietHours = saved; }
  const reminders = db.getMessages(conv.id).filter((m) => /Good morning/.test(m.text));
  assert.equal(reminders.length, 1);
  assert.match(reminders[0].text, /coming today, evening/);
});

test('second failed try: a new chat starts by itself and says so', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 11);
  // The poller's own key, so the ingestor and the chat share a tenant.
  db.setKv(`own_tms_api_key:${config.tms.baseUrl}`, tms.apiKey);
  const first = await startChat(awb);
  await say(first.id, 'tomorrow evening');
  await say(first.id, 'yes');
  const repeat = await (await fetch(`${tms.baseUrl}/v1/sandbox/ndr`, { method: 'POST', headers: { Authorization: `Bearer ${tms.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ awb }) })).json();
  ctx.ingestor.receive(repeat);
  await new Promise((r) => setTimeout(r, 300));
  const chats = db.listConversations({ q: awb });
  const second = chats.find((c) => c.id !== first.id);
  assert.ok(second, 'a new chat was started');
  assert.equal(second.previous_id, first.id);
  assert.match(db.getMessages(second.id)[0].text, /We tried again to deliver/);
});

test('brand voice: a seller names the assistant and adds a sign-off', async () => {
  const res = await fetch(`${base}/api/ops/brands/Plum/voice`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bot_name: 'Priya', tone: 'friendly', sign_off: 'Team Plum 💚' }) });
  assert.equal((await res.json()).bot_name, 'Priya');
  const awb = tms.tenant.events.find((e) => e.brand === 'Plum' && e.reason_code === 'CUSTOMER_NOT_REACHABLE' && !db.listConversations({ q: e.awb }).length).awb;
  const conv = await startChat(awb);
  const opening = db.getMessages(conv.id)[0].text;
  assert.match(opening, /I'm Priya\./);
  assert.match(opening, /— Team Plum 💚$/);
  await fetch(`${base}/api/ops/brands/Plum/voice`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
});

test('A/B test: chats are split between two openings; the eval channel stays plain', async () => {
  const ab = await (await fetch(`${base}/api/ops/ab-test`)).json();
  const counts = Object.fromEntries(ab.variants.map((v) => [v.variant, v.contacted]));
  assert.ok(counts.A + counts.B >= 8);
  assert.ok(counts.A > 0 && counts.B > 0, 'both versions were sent');
  const b = db.listConversations({}).find((c) => c.variant === 'B');
  assert.match(db.getMessages(b.id)[0].text, /Please reply soon/);
});

test('weekly report: per seller numbers, as a page and as an email', async () => {
  const brand = db.listConversations({})[0].brand;
  const r = weeklyReport(db, brand, { upToNow: true });
  assert.ok(r.contacted >= 1);
  const page = await (await fetch(`${base}/api/ops/reports/weekly?brand=${encodeURIComponent(brand)}`)).text();
  assert.match(page, /your week in failed deliveries/);
  const files = writeWeeklyEmails(db, { now: new Date(Date.now() + 86_400_000), dir: path.join(tmpDir, 'outbox') });
  assert.ok(files.length >= 1);
  assert.match(fs.readFileSync(files[0], 'utf8'), /^From: .*\r\nTo: .*\r\nSubject: .*deliveries saved this week/);
});

test('console login: pages and API need the password', async () => {
  const locked = createApp({ db, opsPassword: 'secret-test' });
  const s = await new Promise((r) => { const x = locked.app.listen(0, () => r(x)); });
  const b = `http://127.0.0.1:${s.address().port}`;
  try {
    assert.equal((await fetch(`${b}/api/ops/metrics`)).status, 401);
    const page = await fetch(`${b}/`, { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login.html');
    const bad = await fetch(`${b}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'nope' }) });
    assert.equal(bad.status, 401);
    const good = await fetch(`${b}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'secret-test' }) });
    const cookie = good.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${b}/api/ops/metrics`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${b}/api/ops/metrics`, { headers: { cookie: cookie.slice(0, -3) + 'xyz' } })).status, 401);
    // The customer chat and the contest hooks stay open.
    assert.notEqual((await fetch(`${b}/api/chat/nope`)).status, 401);
  } finally { s.close(); }
});

test('Bengali, Telugu, Marathi and Kannada: the bot switches and books', async () => {
  const cases = [
    ['bn', 'আগামীকাল সন্ধ্যায় দিয়ে যান', 'হ্যাঁ'],
    ['te', 'రేపు సాయంత్రం పంపండి', 'అవును'],
    ['mr', 'उद्या संध्याकाळी पाठवा', 'होय'],
    ['kn', 'ನಾಳೆ ಸಂಜೆ ಕಳುಹಿಸಿ', 'ಹೌದು'],
  ];
  const script = { bn: /[\u0980-\u09FF]/, te: /[\u0C00-\u0C7F]/, mr: /[\u0900-\u097F]/, kn: /[\u0C80-\u0CFF]/ };
  const free = tms.tenant.events.filter((e) => e.reason_code === 'CUSTOMER_NOT_REACHABLE' && !db.listConversations({ q: e.awb }).length);
  for (const [i, [lang, when, yes]] of cases.entries()) {
    const conv = await startChat(free[i].awb);
    const confirm = await say(conv.id, when);
    assert.equal(db.getConversation(conv.id).language, lang);
    assert.match(confirm, script[lang], `${lang} reply is in ${lang} script`);
    assert.match(confirm, /YES/);
    const done = await say(conv.id, yes);
    assert.match(done, /✅/);
    assert.equal(db.getConversation(conv.id).outcome.slot, 'EVENING');
  }
  // STOP in each language
  const { isStop } = await import('../src/agent/safety.js');
  for (const s of ['বন্ধ করুন', 'ఆపండి', 'थांबवा', 'ನಿಲ್ಲಿಸಿ']) assert.ok(isStop(s), s);
});

test('NDR queue: events from another TMS address are kept apart and never block this one', () => {
  const db = openDb();
  const event = (n) => ({ ndr_id: `NDR-${n}`, awb: `AWB-${n}`, reason_code: 'CUSTOMER_UNREACHABLE' });
  db.insertNdrEvent(event(1), 'https://hosted.example');
  db.insertNdrEvent(event(2), 'http://localhost:4010');
  db.insertNdrEvent(event(3));                                   // saved before we noted the address
  const queued = (tms) => db.listNdrEvents({ pending: true, tms }).map((e) => e.event_id);
  assert.deepEqual(queued('http://localhost:4010'), ['NDR-2']);
  // The next time the local copy lists event 3, it's marked as the local copy's; not counted as new.
  assert.equal(db.insertNdrEvent(event(3), 'http://localhost:4010'), false);
  assert.deepEqual(queued('http://localhost:4010'), ['NDR-2', 'NDR-3']);
  assert.deepEqual(queued('https://hosted.example'), ['NDR-1']);
  assert.equal(db.countNdrEvents('http://localhost:4010').pending, 2);
});

test('NDR queue: two "Message next customers" clicks at once message each customer only once', async () => {
  const awb = awbWithReason('CUSTOMER_NOT_REACHABLE', 200, 7);
  db.insertNdrEvent({ ndr_id: 'NDR-TWICE-1', awb, reason_code: 'CUSTOMER_NOT_REACHABLE' }, config.tms.baseUrl);
  const row = db.listNdrEvents({ pending: true, limit: 100000 }).find((r) => r.event_id === 'NDR-TWICE-1');
  const chatsFor = () => db.listConversations({ q: awb, limit: 50 }).filter((c) => c.awb === awb).length;
  const before = chatsFor();
  const [a, b] = await Promise.all([ctx.ingestor.startOne(row), ctx.ingestor.startOne(row)]);
  assert.equal([a, b].filter(Boolean).length, 1, 'exactly one chat started');
  assert.equal(chatsFor(), before + 1);
  assert.equal(db.listNdrEvents({ pending: true, limit: 100000 }).some((r) => r.event_id === 'NDR-TWICE-1'), false);
});
