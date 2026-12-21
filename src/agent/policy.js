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
//   await_date        a delivery day (and optional time slot)
//   await_address     the corrected address
//   await_pincode     a valid, serviceable pincode
//   await_landmark    a landmark (or "no")
//   await_confirm     YES to the read-back outcome
//   closed            nothing more to do
//
// Draft types (= the structured outcome): reschedule | address | prepaid | rto
import { addDays, daysBetween } from '../util/time.js';

const FLOW_FOR_INTENT = { reschedule: 'reschedule', update_address: 'address', prepaid: 'prepaid', cancel: 'rto', not_ordered: 'rto' };

// Failure reason -> opening template, first state and the flow we expect.
export const OPENINGS = {
  unreachable: { template: 'opening_unreachable', state: 'await_date', draft: { type: 'reschedule' } },
  address: { template: 'opening_address', state: 'await_address', draft: { type: 'address' } },
  not_ordered: { template: 'opening_not_ordered', state: 'await_order_check', draft: {} },
  refused: { template: 'opening_refused', state: 'await_choice', draft: {} },
  cod: { template: 'opening_cod', state: 'await_choice', draft: {} },
  other: { template: 'opening_generic', state: 'await_choice', draft: {} },
};

/** Maps any TMS reason code/text to one of our reason buckets (code first, then text). */
export function normalizeReason(code = '', text = '') {
  return bucket(code) || bucket(text) || 'other';
}

function bucket(value) {
  const s = String(value || '').toUpperCase();
  if (!s.trim()) return null;
  if (/NOT[_\s-]?ORDER|DENIE|FAKE|DID NOT PLACE|NOT PLACED/.test(s)) return 'not_ordered';
  if (/CASH|COD|PAYMENT|MONEY|AMOUNT/.test(s)) return 'cod';
  if (/REFUS|REJECT|CANCEL/.test(s)) return 'refused';
  if (/UNAVAIL|UNREACH|NOT[_\s]AVAIL|DOOR|LOCK|NO[_\s]RESPONSE|SWITCH|PHONE|ABSENT/.test(s)) return 'unreachable';
  if (/ADDRESS|PINCODE|LOCATION|HOUSE|LANDMARK|ROUTE|ODA|INCOMPLETE/.test(s)) return 'address';
  return null;
}

// The question to repeat for each state (used after off-topic or unclear messages).
const STATE_QUESTION = {
  await_choice: 'what_change',
  await_order_check: 'opening_not_ordered',
  await_date: 'ask_date',
  await_address: 'ask_address',
  await_pincode: 'ask_pincode',
  await_landmark: 'ask_landmark',
};

export function dateWindow(today, brand) {
  return { minDate: addDays(today, 1), maxDate: addDays(today, brand.max_reschedule_days || 7) };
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
    const changed = u.date || u.slot || u.pincode || u.addressText || u.landmark || FLOW_FOR_INTENT[intent];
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
    if (u.date >= win.minDate && u.date <= win.maxDate) d.date = u.date;
    else if (offset >= 0) dateRejected = true;
  }
  if (u.slot) d.slot = u.slot;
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
    say(missing.key, { ...win, pincode: d.pincode });
    if (missing.key === 'unserviceable_pincode') { d.line1 = null; d.pincode = null; d.pincodeStatus = null; }
    out.state = missing.state;
    return out;
  }

  if (d.type === 'address' && !d.date) d.date = win.minDate;
  if (!d.slot) d.slot = 'ANY';
  say(`confirm_${d.type}`, { date: d.date, slot: d.slot, address: d.line1, pincode: d.pincode, landmark: d.landmark });
  out.state = 'await_confirm';
  return out;
}

function nextMissing(d, dateRejected) {
  switch (d.type) {
    case 'reschedule':
    case 'prepaid':
      if (!d.date) return { key: dateRejected ? 'invalid_date' : 'ask_date', state: 'await_date' };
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
