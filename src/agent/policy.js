// The conversation policy: a small, deterministic state machine.
//
// Input: the conversation (state + draft outcome), what we understood from the
// customer's latest message, and the brand config. Output: which templates to
// send, the next state, the updated draft, and whether to execute (write back).
// It has no side effects, so it is easy to test and to explain.
//
// States (what we are waiting for):
//   await_choice      customer to pick what they want (menu)
//   await_order_check "did you place this order?"
//   await_date        a delivery day
//   await_slot        a time slot (morning / afternoon / evening)
//   await_address     the corrected address
//   await_pincode     a valid, serviceable pincode
//   await_landmark    a landmark (or "no")
//   await_confirm     YES to the read-back outcome
//   closed            nothing more to do
//
// Draft types (= the structured outcome): reschedule | address | prepaid | rto
import { addDays, daysBetween, weekday } from '../util/time.js';

const FLOW_FOR_INTENT = { reschedule: 'reschedule', update_address: 'address', prepaid: 'prepaid', cancel: 'rto', not_ordered: 'rto' };

// Failure reason -> opening template, first state and the flow we expect.
export const OPENINGS = {
  unreachable: { template: 'opening_unreachable', state: 'await_date', draft: { type: 'reschedule' } },
  later: { template: 'opening_later', state: 'await_date', draft: { type: 'reschedule' } },
  address: { template: 'opening_address', state: 'await_address', draft: { type: 'address' } },
  not_ordered: { template: 'opening_not_ordered', state: 'await_order_check', draft: {} },
  refused: { template: 'opening_refused', state: 'await_choice', draft: {} },
  cod: { template: 'opening_cod', state: 'await_choice', draft: {} },
  other: { template: 'opening_generic', state: 'await_choice', draft: {} },
};

/**
 * Maps a TMS reason code (+ courier remark) to one of our reason buckets.
 * The code wins, except that a remark saying "not ordered" is more specific than
 * CUSTOMER_REFUSED (the pack uses that code for both).
 */
export function normalizeReason(code = '', text = '') {
  if (bucket(text) === 'not_ordered') return 'not_ordered';
  return bucket(code) || bucket(text) || 'other';
}

function bucket(value) {
  const s = String(value || '').toUpperCase();
  if (!s.trim()) return null;
  if (/NOT[_\s-]?ORDER|DENIE|FAKE|DID NOT PLACE|NOT PLACED/.test(s)) return 'not_ordered';
  if (/CASH|(?<![A-Z])COD(?![A-Z])|PAYMENT|MONEY|AMOUNT/.test(s)) return 'cod'; // not the COD inside PINCODE
  if (/REFUS|REJECT|CANCEL/.test(s)) return 'refused';
  if (/FUTURE|LATER|RESCHEDUL/.test(s)) return 'later';
  if (/UNAVAIL|UNREACH|NOT[_\s-]?REACH|NOT[_\s]AVAIL|DOOR|LOCK|NO[_\s]RESPONSE|SWITCH|PHONE|ABSENT/.test(s)) return 'unreachable';
  if (/ADDRESS|PINCODE|LOCATION|HOUSE|LANDMARK|ROUTE|ODA|INCOMPLETE/.test(s)) return 'address';
  return null;
}

// The question to repeat for each state (used after off-topic or unclear messages).
const STATE_QUESTION = {
  await_choice: 'what_change',
  await_order_check: 'opening_not_ordered',
  await_date: 'ask_date',
  await_slot: 'ask_slot',
  await_address: 'ask_address',
  await_pincode: 'ask_pincode',
  await_landmark: 'ask_landmark',
};

// Re-attempt dates the TMS accepts: today to 3 days ahead (IST), never a Sunday.
// A brand can narrow the window (max_reschedule_days) but not widen it.
export const MAX_REATTEMPT_DAYS = 3;
export function dateWindow(today, brand = {}) {
  return { minDate: today, maxDate: addDays(today, Math.min(brand.max_reschedule_days ?? MAX_REATTEMPT_DAYS, MAX_REATTEMPT_DAYS)) };
}
export const isDeliveryDate = (date, win) => date >= win.minDate && date <= win.maxDate && weekday(date) !== 0;

/** The first day from tomorrow the courier can come (used by the voice "press 1"). */
export function nextDeliveryDate(today, brand = {}) {
  const win = dateWindow(today, brand);
  for (let i = 1; i <= MAX_REATTEMPT_DAYS; i++) if (isDeliveryDate(addDays(today, i), win)) return addDays(today, i);
  return today;
}

/**
 * @param conv  { state, draft, reason, unclear_count }
 * @param u     understanding (nlu.js / llm.js)
 * @param brand brand config
 * @param today 'YYYY-MM-DD' (IST)
 */
export function decide({ conv, u, brand, today }) {
  const out = { replies: [], state: conv.state, draft: { ...(conv.draft || {}) }, status: null, mode: null, execute: false, unclear: false, optOut: false };
  const say = (key, vars = {}) => out.replies.push({ key, vars });
  const allowed = brand.allowed_actions;
  const win = dateWindow(today, brand);

  // ---- 1. Things that override any state ----
  if (u.stop) {
    say('optout_ack');
    return { ...out, status: 'opted_out', state: 'closed', optOut: true };
  }
  if (u.abusive) {
    say('abuse_close');
    return { ...out, status: 'closed_abusive', state: 'closed' };
  }
  if (u.wantsHuman || u.intent === 'human') {
    say('human_handoff');
    return { ...out, status: 'needs_human', mode: 'human' };
  }
  if (u.asksMoney || u.intent === 'money_question') say('no_promise');

  // ---- 2. Read short answers in the context of the last question ----
  let intent = u.intent;
  const st = conv.state;
  if (st === 'await_order_check') {
    if (intent === 'yes' || intent === 'ordered') intent = 'start_reschedule';
    else if (intent === 'no' || intent === 'not_ordered') intent = 'cancel';
  } else if (st === 'await_choice' && ['refused', 'cod'].includes(conv.reason)) {
    if (intent === 'yes') intent = 'start_reschedule';
    if (intent === 'no' && conv.reason === 'refused') intent = 'cancel';
  } else if (st === 'await_date' && intent === 'no' && !u.date) {
    intent = 'cancel';
  }

  if (st === 'await_confirm') {
    const details = u.date || u.slot || u.pincode || u.addressText || u.landmark || (u.noLandmark && out.draft.type === 'address');
    // "Yes, cancel it" to "shall we send it back?" (or "please deliver" to a delivery read-back)
    // names the same thing we are confirming: that is a yes.
    if (!details && FLOW_FOR_INTENT[intent] && FLOW_FOR_INTENT[intent] === out.draft.type) intent = 'yes';
    // "I never ordered this" ... "no, I did not": they insist, so we return it (kickoff call:
    // "If they insist, we mark RTO. Don't fight.").
    if (out.draft.type === 'rto' && conv.reason === 'not_ordered' && /\b(?:did ?not|didn'?t|never)\b|nahi kiya|pannala|செய்யவில்லை|नहीं किया/i.test(u.rawText || '')) intent = 'yes';
    const changed = details || FLOW_FOR_INTENT[intent];
    if (intent === 'yes' && !changed) {
      out.execute = true;
      return out;
    }
    if (intent === 'no' && !changed) {
      say('what_change');
      return { ...out, state: 'await_choice', draft: {} };
    }
    if (intent === 'no' && out.draft.type === 'rto') {
      // "NO" to "shall we return it?" means they want the delivery.
      intent = 'start_reschedule';
    }
  }

  // ---- 3. Pick or switch the flow ----
  let d = out.draft;
  let newFlow = FLOW_FOR_INTENT[intent] || (intent === 'start_reschedule' ? 'reschedule' : null);
  // Giving a day inside the prepaid or address flow is part of that flow, not a switch.
  // (An address flow with nothing collected yet is left: the customer just wants a new day.)
  if (newFlow === 'reschedule' && intent === 'reschedule' && (d.type === 'prepaid' || (d.type === 'address' && d.line1))) newFlow = null;
  // ...unless the customer takes back the online payment ("nahi, cash hi dunga").
  if (d.type === 'prepaid' && u.paysCash) newFlow = 'reschedule';
  // "Keep the old address, come tomorrow evening": leave the address alone, book the day.
  if (d.type === 'address' && u.keepsAddress && !u.addressText) newFlow = 'reschedule';
  if (!newFlow && (u.date || u.slot) && (!d.type || d.type === 'rto')) newFlow = 'reschedule';
  if (!newFlow && u.addressText && d.type !== 'address') newFlow = 'address';
  if (newFlow && newFlow !== d.type) {
    if (!allowed.includes(newFlow)) {
      say('not_available');
      say('what_change');
      return { ...out, state: 'await_choice' };
    }
    // Keep the day/slot if the customer already gave one (e.g. "pay online, deliver tomorrow").
    d = { type: newFlow, date: d.date, slot: d.slot };
  }

  // ---- 4. Merge the new details into the draft ----
  let dateRejected = false;
  if (u.date) {
    const offset = daysBetween(today, u.date);
    if (isDeliveryDate(u.date, win)) d.date = u.date;
    else if (offset >= 0) dateRejected = true;
  }
  // "Any time" books the morning slot (the TMS needs one; morning gives the courier the whole day).
  if (u.slot) d.slot = u.slot === 'ANY' ? 'MORNING' : u.slot;
  // "Yes" / "ok" to "what time suits you?" = no preference.
  else if (st === 'await_slot' && intent === 'yes') d.slot = 'MORNING';
  if (d.type === 'address') {
    if (u.addressText) {
      d.line1 = u.addressText;
      if (!u.pincode && d.pincodeStatus === 'unserviceable') { d.pincode = null; d.pincodeStatus = null; }
    }
    if (u.pincode) { d.pincode = u.pincode; d.pincodeStatus = u.pincodeStatus || 'ok'; }
    else if (u.invalidPincode && ['await_pincode', 'await_address'].includes(st)) { d.pincodeStatus = 'invalid'; }
    if (u.landmark) { d.landmark = u.landmark; d.landmarkAsked = true; }
    if (u.noLandmark || (st === 'await_landmark' && intent === 'no')) { d.landmark = ''; d.landmarkAsked = true; }
  }
  out.draft = d;

  // ---- 5. Nothing actionable yet ----
  if (!d.type) {
    if (intent === 'off_topic') say('off_topic');
    else if (intent !== 'greeting' && intent !== 'money_question') { say('sorry_unclear'); out.unclear = true; }
    say(STATE_QUESTION[st] || 'what_change');
    if (st !== 'await_order_check') out.state = 'await_choice';
    return out;
  }

  // ---- 6. Ask for the next missing detail, or read the outcome back ----
  const missing = nextMissing(d, dateRejected);
  if (missing) {
    const progressed = Boolean(newFlow || u.date || u.slot || u.addressText || u.pincode || u.landmark || u.noLandmark || u.invalidPincode);
    if (intent === 'off_topic') say('off_topic');
    else if (!progressed && intent !== 'money_question' && intent !== 'greeting' && intent !== 'yes') { say('sorry_unclear'); out.unclear = true; }
    say(missing.key, { ...win, pincode: d.pincode, date: d.date });
    if (missing.key === 'unserviceable_pincode') { d.line1 = null; d.pincode = null; d.pincodeStatus = null; }
    out.state = missing.state;
    return out;
  }

  say(`confirm_${d.type}`, { date: d.date, slot: d.slot, address: d.line1, pincode: d.pincode, landmark: d.landmark });
  out.state = 'await_confirm';
  return out;
}

function nextMissing(d, dateRejected) {
  switch (d.type) {
    case 'reschedule':
      if (!d.date) return { key: dateRejected ? 'invalid_date' : 'ask_date', state: 'await_date' };
      if (!d.slot) return { key: 'ask_slot', state: 'await_slot' };
      return null;
    case 'prepaid':
      // Switching to prepaid needs nothing else: the TMS sends the payment link and the
      // courier retries on the next run. A day the customer gave anyway is booked too.
      if (dateRejected) return { key: 'invalid_date', state: 'await_date' };
      return null;
    case 'address':
      if (!d.line1) return { key: 'ask_address', state: 'await_address' };
      if (d.pincodeStatus === 'invalid') return { key: 'invalid_pincode', state: 'await_pincode' };
      if (!d.pincode) return { key: 'ask_pincode', state: 'await_pincode' };
      if (d.pincodeStatus === 'unserviceable') return { key: 'unserviceable_pincode', state: 'await_address' };
      if (!d.landmarkAsked) return { key: 'ask_landmark', state: 'await_landmark' };
      return null;
    default:
      return null; // rto needs nothing more than a confirmation
  }
}
