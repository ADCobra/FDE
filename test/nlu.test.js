import { test } from 'node:test';
import assert from 'node:assert/strict';
import { understandRules, parseDate, parseSlot, parsePincode } from '../src/agent/nlu.js';
import { detectLanguage, nextLanguage } from '../src/agent/language.js';
import { maskPii, guardReply, isStop, isAbusive } from '../src/agent/safety.js';
import { decide, normalizeReason } from '../src/agent/policy.js';
import { render } from '../src/agent/templates.js';
import { brandConfig } from '../src/brands.js';

const today = '2026-12-21'; // a Monday

test('language detection covers all five variants', () => {
  assert.equal(detectLanguage('Please deliver tomorrow evening').lang, 'en');
  assert.equal(detectLanguage('kal shaam ko bhej do').lang, 'hinglish');
  assert.equal(detectLanguage('कल शाम को भेज दीजिए').lang, 'hi');
  assert.equal(detectLanguage('நாளை மாலை வாங்க').lang, 'ta');
  assert.equal(detectLanguage('naalai saayangalam vaanga').lang, 'tanglish');
  assert.equal(detectLanguage('600040').lang, null);
  assert.equal(nextLanguage('hi', 'ok'), 'hi'); // a bare "ok" doesn't flip the language
});

test('relative dates in every language', () => {
  assert.equal(parseDate('tomorrow', today), '2026-12-22');
  assert.equal(parseDate('kal aana', today), '2026-12-22');
  assert.equal(parseDate('परसों', today), '2026-12-23');
  assert.equal(parseDate('நாளை மறுநாள்', today), '2026-12-23');
  assert.equal(parseDate('naalai', today), '2026-12-22');
  assert.equal(parseDate('on friday', today), '2026-12-25');
  assert.equal(parseDate('शुक्रवार को', today), '2026-12-25');
  assert.equal(parseDate('25 dec', today), '2026-12-25');
  assert.equal(parseDate('3/1', today), '2027-01-03');
  assert.equal(parseDate('no date here', today), null);
});

test('time slots', () => {
  assert.equal(parseSlot('evening please'), 'EVENING');
  assert.equal(parseSlot('subah'), 'MORNING');
  assert.equal(parseSlot('மதியம்'), 'AFTERNOON');
  assert.equal(parseSlot('5 baje'), 'EVENING');
  assert.equal(parseSlot('10 am'), 'MORNING');
});

test('pincodes', () => {
  assert.deepEqual(parsePincode('my pin is 600040'), { pincode: '600040', invalid: false });
  assert.deepEqual(parsePincode('pin 012345'), { pincode: null, invalid: true });
  assert.deepEqual(parsePincode('call 9876543210'), { pincode: null, invalid: false });
});

test('intents across languages', () => {
  const i = (t, state) => understandRules(t, { today, state }).intent;
  assert.equal(i('I never ordered this'), 'not_ordered');
  assert.equal(i('मुझे नहीं चाहिए'), 'cancel');
  assert.equal(i('UPI la kattaren'), 'prepaid');
  assert.equal(i('3'), 'prepaid');
  assert.equal(i('haan'), 'yes');
  assert.equal(i('இல்லை'), 'no');
  assert.equal(i('talk to a human please'), 'human');
  assert.equal(i('what is the weather today?'), 'off_topic');
  assert.equal(i('Can you come day after tomorrow morning?', 'await_address'), 'reschedule');
});

test('address parsing keeps the line, pincode and landmark apart', () => {
  const u = understandRules('New address: 14 Temple Street, near Murugan temple, 600040', { today });
  assert.equal(u.addressText, '14 Temple Street');
  assert.equal(u.pincode, '600040');
  assert.equal(u.landmark, 'near Murugan temple');
});

test('PII masking for LLM prompts and logs', () => {
  const m = maskPii('I am Priya, call 98765 43210 or priya@x.com, Flat 302, 14, Temple Street 600040', { names: ['Priya Sharma'] });
  for (const leaked of ['Priya', '98765', 'priya@x.com', '302', '600040']) assert.ok(!m.includes(leaked), `leaked ${leaked}: ${m}`);
});

test('STOP, abuse and the no-promise guard', () => {
  assert.ok(isStop('STOP'));
  assert.ok(isStop('stop.'));
  assert.ok(!isStop('please stop by tomorrow'));
  assert.ok(isAbusive('you idiot'));
  assert.ok(isAbusive('बकवास बंद करो'));
  assert.equal(guardReply('We will give you a 10% discount').blocked, true);
  assert.equal(guardReply('हम आपको रिफंड देंगे').blocked, true);
  assert.equal(guardReply('Your delivery is booked').blocked, false);
});

test('no reply template promises money back', () => {
  const keys = ['opening_unreachable', 'opening_cod', 'confirm_reschedule', 'done_reschedule', 'done_prepaid', 'reminder', 'what_change'];
  for (const lang of ['en', 'hi', 'hinglish', 'ta', 'tanglish']) {
    for (const key of keys) {
      const text = render(key, lang, { name: 'A', brand: 'B', awb: 'X', amount: 1, date: '2026-12-22', slot: 'ANY', menu: '', greet: '' });
      assert.equal(guardReply(text).blocked, false, `${key}/${lang}`);
    }
  }
});

test('reason codes map to the right opening', () => {
  assert.equal(normalizeReason('CUSTOMER_UNAVAILABLE', 'Customer not available at address'), 'unreachable');
  assert.equal(normalizeReason('WRONG_ADDRESS'), 'address');
  assert.equal(normalizeReason('NOT_ORDERED'), 'not_ordered');
  assert.equal(normalizeReason('COD_CASH_NOT_READY'), 'cod');
  assert.equal(normalizeReason('CUSTOMER_REFUSED'), 'refused');
  assert.equal(normalizeReason('SOMETHING_ELSE'), 'other');
});

test('policy refuses actions a brand does not allow', () => {
  const brand = brandConfig('glowveda'); // no prepaid
  const out = decide({ conv: { state: 'await_choice', draft: {}, reason: 'cod' }, u: { intent: 'prepaid' }, brand, today });
  assert.equal(out.replies[0].key, 'not_available');
  assert.equal(out.execute, false);
});

test('policy reads the outcome back before executing', () => {
  const brand = brandConfig('default');
  const conv = { state: 'await_date', draft: { type: 'reschedule' }, reason: 'unreachable' };
  const a = decide({ conv, u: { intent: 'reschedule', date: '2026-12-22', slot: 'EVENING' }, brand, today });
  assert.equal(a.state, 'await_confirm');
  assert.equal(a.execute, false);
  const b = decide({ conv: { ...conv, state: a.state, draft: a.draft }, u: { intent: 'yes' }, brand, today });
  assert.equal(b.execute, true);
});

test('Gemini output is validated before the policy sees it', async () => {
  const { validateLlmOutput } = await import('../src/agent/llm.js');
  assert.equal(validateLlmOutput({ intent: 'make_coffee' }), null);
  const v = validateLlmOutput({ intent: 'reschedule', slot: 'NIGHT', language: 'fr', is_abusive: 'yes', landmark: '  ' });
  assert.equal(v.slot, null);
  assert.equal(v.language, null);
  assert.equal(v.is_abusive, true);
  assert.equal(v.landmark, null);
});

test('a negated slot is skipped (incident-playbook drill)', () => {
  assert.equal(parseSlot('kal subah nahi, parso shaam'), 'EVENING');
  assert.equal(parseSlot('tomorrow but not in the morning, evening works'), 'EVENING');
  assert.equal(parseSlot('naalai kaalai illa, saayangalam vaanga'), 'EVENING');
  assert.equal(parseSlot('subah nahi chalega'), null);
});
