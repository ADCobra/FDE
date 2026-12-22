import { test } from 'node:test';
import assert from 'node:assert/strict';
import { understandRules, parseDate, parseSlot, parsePincode } from '../src/agent/nlu.js';
import { detectLanguage, nextLanguage } from '../src/agent/language.js';
import { maskPii, guardReply, isStop, isAbusive } from '../src/agent/safety.js';
import { decide, normalizeReason, dateWindow, isDeliveryDate, nextDeliveryDate } from '../src/agent/policy.js';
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
  assert.equal(parsePincode('pin 012345').invalid, true);
  assert.deepEqual(parsePincode('call 9876543210'), { pincode: null, invalid: false });
  // From the pilot pack: a 5-digit pincode must be rejected, not guessed.
  assert.equal(parsePincode('Flat 302, Sector 21, SBI ATM ke paas, pincode 41102').invalid, true);
  assert.equal(parsePincode('Plot 9, Lane 4, landmark SBI ATM, 40002').rejected, '40002');
  assert.equal(parsePincode('பின்கோடு 600020').pincode, '600020');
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
  assert.equal(u.landmark, 'Murugan temple');
});

test('pilot-pack address messages in four languages', () => {
  const cases = [
    ['The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038', 'Flat 302, Shanti Apartments, Sector 21', 'SBI ATM', '560038'],
    ['Ghar ka number missing tha. House 14, 2nd Cross, Kamaraj Nagar, landmark Hanuman temple, pin 411021', 'House 14, 2nd Cross, Kamaraj Nagar', 'Hanuman temple', '411021'],
    ['முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020', 'B-17, Green Park Extension', 'Hanuman temple', '600020'],
    ['पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016', 'Plot 9, Lane 4, Shivaji Colony', 'Reliance Fresh', '110016'],
  ];
  for (const [text, line1, landmark, pincode] of cases) {
    const u = understandRules(text, { today, state: 'await_address' });
    assert.equal(u.addressText, line1);
    assert.equal(u.landmark, landmark);
    assert.equal(u.pincode, pincode);
  }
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
  // The pilot pack's codes (courier remarks only matter for "not ordered").
  assert.equal(normalizeReason('CUSTOMER_NOT_REACHABLE', 'Address incomplete, house number missing'), 'unreachable');
  assert.equal(normalizeReason('FUTURE_DELIVERY_REQUESTED', 'Customer asked to come later'), 'later');
  assert.equal(normalizeReason('COD_NOT_READY'), 'cod');
  assert.equal(normalizeReason('CUSTOMER_REFUSED', 'Customer says not ordered'), 'not_ordered');
  assert.equal(normalizeReason('', 'Pincode mismatch'), 'address'); // not "cod" (PIN-COD-E)
});

test('re-attempt dates: today to 3 days ahead, never Sunday (the TMS rule)', () => {
  const brand = brandConfig('default');
  const win = dateWindow('2026-12-24', brand); // a Thursday
  assert.deepEqual(win, { minDate: '2026-12-24', maxDate: '2026-12-27' });
  assert.equal(isDeliveryDate('2026-12-26', win), true); // Saturday
  assert.equal(isDeliveryDate('2026-12-27', win), false); // Sunday
  assert.equal(isDeliveryDate('2026-12-28', win), false); // too far
  assert.equal(nextDeliveryDate('2026-12-26', brand), '2026-12-28'); // Saturday -> Monday
  const conv = { state: 'await_date', draft: { type: 'reschedule' }, reason: 'unreachable' };
  const out = decide({ conv, u: { intent: 'reschedule', date: '2026-12-27', slot: 'MORNING' }, brand, today: '2026-12-24' });
  assert.equal(out.replies.at(-1).key, 'invalid_date');
});

test('policy refuses actions a brand does not allow', () => {
  const brand = { ...brandConfig('default'), allowed_actions: ['reschedule', 'address', 'rto'] }; // no prepaid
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
