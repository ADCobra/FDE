// Rule-based understanding of one customer message, in English, Hindi,
// Hinglish, Tamil and Tanglish. It is the fallback when no LLM is configured
// (or the LLM fails), and it is always used for the deterministic parts:
// STOP, pincodes, dates and time slots.
//
// Output shape (shared with llm.js):
// { intent, date, slot, pincode, invalidPincode, addressText, landmark, noLandmark,
//   abusive, asksMoney, wantsHuman, stop }
import { addDays, weekday } from '../util/time.js';
import { isStop, isAbusive, asksForMoney } from './safety.js';

// Latin words need word boundaries; Indic scripts don't have \b support, so
// those alternatives are matched as plain substrings.
function lexicon(latin, indic = []) {
  const parts = [];
  if (latin.length) parts.push(`\\b(?:${latin.join('|')})\\b`);
  if (indic.length) parts.push(`(?:${indic.join('|')})`);
  return new RegExp(parts.join('|'), 'i');
}

const LEX = {
  notOrdered: lexicon(
    ['never ordered', 'didn\'?t order', 'did not order', 'not my order', 'not ordered', 'no order', 'order nahi kiya', 'order hi nahi kiya', 'mera order nahi', 'order nahi hai', 'order pannala', 'order pannavillai', 'en order illa', 'order panala'],
    ['ऑर्डर नहीं किया', 'आर्डर नहीं किया', 'मेरा ऑर्डर नहीं', 'ऑर्डर नहीं है', 'ஆர்டர் செய்யவில்லை', 'ஆர்டர் பண்ணல', 'என் ஆர்டர் இல்லை', 'ஆர்டர் செய்யல']),
  cancel: lexicon(
    ['cancel\\w*', 'don\'?t want', 'do not want', 'not interested', 'no longer want', 'return it', 'send (?:it )?back', 'refuse\\w*', 'reject\\w*', 'nahi chahiye', 'nahin chahiye', 'nahi lena', 'nahi leni', 'mat bhejo', 'wapas bhej\\w*', 'wapas le\\w*', 'venam', 'vendam', 'veandam', 'thirupi', 'thiruppi', 'return pannunga', 'cancel pannunga'],
    ['नहीं चाहिए', 'वापस भेज', 'वापस ले', 'रद्द', 'कैंसल', 'मत भेजो', 'வேண்டாம்', 'திருப்பி அனுப்பு', 'கேன்சல்', 'ரத்து']),
  prepaid: lexicon(
    ['online', 'upi', 'prepaid', 'pay now', 'paytm', 'g ?pay', 'google pay', 'phone ?pe', 'card', 'payment link', 'pay link', 'net ?banking', 'pay (?:by|with|via|through)', 'pay panren', 'pay pannuren', 'kattaren'],
    ['ऑनलाइन', 'यूपीआई', 'प्रीपेड', 'ஆன்லைன', 'யுபிஐ', 'ப்ரீபெய்ட', 'பணம் செலுத்த']),
  address: lexicon(
    ['address', 'addr', 'location', 'pata', 'house', 'flat', 'h\\.? ?no', 'street', 'road', 'nagar', 'colony', 'sector', 'apartment\\w*', 'floor', 'lane', 'block', 'society', 'village', 'theru', 'salai', 'veedu', 'veetu'],
    ['पता', 'मकान', 'गली', 'सेक्टर', 'नगर', 'रोड', 'कॉलोनी', 'முகவரி', 'தெரு', 'சாலை', 'நகர்', 'வீடு', 'மாடி']),
  reschedule: lexicon(
    ['deliver\\w*', 'come', 'send', 'bring', 'reattempt', 're-attempt', 'again', 'resched\\w*', 'another day', 'available', 'dobara', 'phir se', 'bhej\\w*', 'aa jao', 'aana', 'de dena', 'de do', 'vaanga', 'vanga', 'kondu', 'kodunga', 'deliver pannunga'],
    ['भेज', 'दोबारा', 'आ जाइए', 'आइए', 'दे दीजिए', 'डिलीवर', 'டெலிவரி', 'வாங்க', 'கொடுங்கள்', 'கொண்டு']),
  human: lexicon(
    ['agent', 'human', 'real person', 'person', 'executive', 'customer care', 'call me', 'talk to (?:someone|somebody|a person)', 'speak to', 'manager', 'supervisor', 'insaan', 'baat karni', 'baat karao', 'call karo'],
    ['बात करनी', 'बात कराओ', 'एजेंट', 'कॉल करो', 'அதிகாரி', 'பேச வேண்டும்', 'அழைக்கவும்']),
  yes: lexicon(
    ['yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'okk', 'sure', 'correct', 'confirm\\w*', 'right', 'done', 'fine', 'haan', 'han', 'haa', 'ha', 'ji', 'ji haan', 'theek hai', 'thik hai', 'sahi', 'sahi hai', 'bilkul', 'aama', 'aamaa', 'ama', 'seri', 'sari', 'yes da', 'k', 'sounds good', 'perfect', 'great', 'go ahead', 'works', 'alright', 'cool', 'chalega', 'chalo'],
    ['हाँ', 'हां', 'जी', 'ठीक', 'सही', 'बिल्कुल', 'ஆமாம்', 'ஆம்', 'சரி', 'ஓகே', '👍', '👌', '✅']),
  no: lexicon(
    ['no', 'nope', 'nah', 'not correct', 'wrong', 'incorrect', 'nahi', 'nahin', 'na', 'galat', 'illa', 'illai', 'thappu'],
    ['नहीं', 'ना', 'गलत', 'இல்லை', 'தவறு']),
  ordered: lexicon(['i ordered', 'i did', 'my order', 'maine kiya', 'maine order kiya', 'naan order panninen'], ['मैंने किया', 'मैंने ऑर्डर किया', 'நான் ஆர்டர் செய்தேன்']),
  greeting: lexicon(['hi', 'hello', 'hey', 'hii+', 'namaste', 'namaskar', 'vanakkam', 'good (?:morning|evening|afternoon)'], ['नमस्ते', 'வணக்கம்']),
  offTopic: lexicon(['weather', 'cricket', 'match', 'score', 'movie', 'joke', 'politics', 'news', 'who are you', 'what is your name', 'mausam', 'film'], ['मौसम', 'क्रिकेट', 'वानிலை', 'வானிலை', 'கிரிக்கெட்', 'படம்']),
  // "I'll pay cash after all": takes a customer back out of the prepaid flow.
  cash: lexicon(['cash', 'cod', 'nakad', 'naqad', 'cash on delivery', 'kaasu', 'panam'], ['नकद', 'कैश', 'நேரடியாக பணம்', 'கேஷ்', 'ரொக்கம்']),
  noLandmark: lexicon(['no landmark', 'none', 'nothing', 'nil', 'no', 'nahi', 'koi nahi', 'illa', 'illai', 'onnum illa'], ['कोई नहीं', 'नहीं', 'இல்லை', 'எதுவும் இல்லை']),
};

// ---------- dates ----------
const WEEKDAYS = [
  ['sunday', 'sun', 'ravivar', 'itvaar', 'itwar', 'रविवार', 'इतवार', 'ஞாயிறு', 'nyayiru', 'gnayiru'],
  ['monday', 'mon', 'somvar', 'सोमवार', 'திங்கள்', 'thingal', 'thingakizhamai'],
  ['tuesday', 'tue', 'tues', 'mangalvar', 'मंगलवार', 'செவ்வாய்', 'sevvai'],
  ['wednesday', 'wed', 'budhvar', 'बुधवार', 'புதன்', 'budhan', 'puthan'],
  ['thursday', 'thu', 'thurs', 'guruvar', 'veervar', 'brihaspativar', 'गुरुवार', 'वीरवार', 'வியாழன்', 'vyazhan', 'viyazhan'],
  ['friday', 'fri', 'shukravar', 'शुक्रवार', 'வெள்ளி', 'velli'],
  ['saturday', 'sat', 'shanivar', 'शनिवार', 'சனி', 'sani'],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const has = (text, words) => words.some((w) => (/^[a-z]/i.test(w) ? new RegExp(`\\b${w}\\b`, 'i').test(text) : text.includes(w)));

/** Resolves a delivery date mentioned in `text` relative to `today` ('YYYY-MM-DD'). */
export function parseDate(text, today) {
  const t = text.toLowerCase();
  if (has(t, ['day after tomorrow', 'day after', 'parso', 'parson', 'parsho', 'naalai marunaal', 'nalai marunaal', 'marunaal']) || /परसों|நாளை மறுநாள்|மறுநாள்/.test(t)) return addDays(today, 2);
  if (has(t, ['tomorrow', 'tmrw', 'tmr', 'tomorow', 'tommorow', 'kal', 'naalai', 'nalai', 'nalaiku', 'naaliku', 'naalaiku']) || /कल|நாளை/.test(t)) return addDays(today, 1);
  if (has(t, ['today', 'tonight', 'aaj', 'inniku', 'indru', 'innaiku']) || /आज|இன்று/.test(t)) return today;
  for (let d = 0; d < 7; d++) {
    if (has(t, WEEKDAYS[d])) {
      let diff = (d - weekday(today) + 7) % 7;
      if (diff === 0) diff = 7;
      return addDays(today, diff);
    }
  }
  // "25/12", "25-12", "25.12"
  let m = t.match(/\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b/);
  if (m) return buildDate(today, Number(m[1]), Number(m[2]));
  // "25 dec", "25th december", "dec 25"
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTHS.join('|')})[a-z]*\\b`));
  if (m) return buildDate(today, Number(m[1]), MONTHS.indexOf(m[2]) + 1);
  m = t.match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  if (m) return buildDate(today, Number(m[2]), MONTHS.indexOf(m[1]) + 1);
  // "25th" / "on the 25th" / "25 tarikh"
  m = t.match(/\b(\d{1,2})(?:st|nd|rd|th|\s*tarikh|\s*tareekh|\s*taarikh)\b/) || t.match(/(\d{1,2})\s*(?:तारीख|ஆம் தேதி|தேதி)/);
  if (m) {
    const day = Number(m[1]);
    const [y, mo, d] = today.split('-').map(Number);
    return buildDate(today, day, day >= d ? mo : (mo % 12) + 1, day >= d ? y : undefined);
  }
  return null;
}

function buildDate(today, day, month, yearHint) {
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  const [y] = today.split('-').map(Number);
  let year = yearHint || y;
  let iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!yearHint && iso < today) { year += 1; iso = `${year}${iso.slice(4)}`; }
  const check = new Date(`${iso}T00:00:00Z`);
  return check.getUTCDate() === day ? iso : null;
}

// ---------- time slots ----------
// "kal subah nahi, parso shaam" / "tomorrow but not in the morning, evening works":
// split into clauses and take the slot from the last clause that isn't negated.
// If the only slot mentioned is negated ("subah nahi"), return null so we ask again.
// Found by the incident-playbook drill (docs/incident-playbook.md).
const NEGATION = /\b(?:nahi|nahin|not|don'?t|illa|illai|vendam|venam)\b|नहीं|மாட்டேன்|இல்லை|வேண்டாம்/i;
const CLAUSE_BREAK = /[,;.!?]|\b(?:but|lekin|par|magar|aana|aanaa)\b|लेकिन|पर|ஆனா|ஆனால்/i;
export function parseSlot(text) {
  const lower = text.toLowerCase();
  if (!NEGATION.test(lower)) return parseSlotPlain(lower);
  const clauses = lower.split(new RegExp(CLAUSE_BREAK.source, 'gi'));
  let negatedOnly = null;
  for (const clause of clauses.reverse()) {
    const slot = parseSlotPlain(clause);
    if (!slot) continue;
    if (!NEGATION.test(clause)) return slot;
    negatedOnly ||= slot;
  }
  return negatedOnly ? null : parseSlotPlain(lower);
}

function parseSlotPlain(text) {
  const t = text.toLowerCase();
  const time = t.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm|baje|bje)\b/) || t.match(/(\d{1,2})\s*बजे/);
  if (time) {
    let h = Number(time[1]);
    const suffix = time[2] || 'baje';
    if (suffix === 'pm' && h < 12) h += 12;
    if (suffix !== 'am' && suffix !== 'pm' && h >= 1 && h <= 7) h += 12; // "5 baje" -> evening
    if (h < 12) return 'MORNING';
    if (h < 16) return 'AFTERNOON';
    return 'EVENING';
  }
  if (has(t, ['morning', 'subah', 'subha', 'savere', 'kaalai', 'kalai', 'kaalaila', 'kalaila', 'before noon']) || /सुबह|காலை/.test(t)) return 'MORNING';
  if (has(t, ['afternoon', 'noon', 'lunch', 'dopahar', 'dophar', 'madhiyam', 'mathiyam', 'madhiyanam']) || /दोपहर|மதியம்/.test(t)) return 'AFTERNOON';
  if (has(t, ['evening', 'night', 'tonight', 'shaam', 'sham', 'raat', 'maalai', 'saayangalam', 'sayangalam', 'saayankalam', 'after office', 'evng', 'eve', 'evenin']) || /शाम|रात|மாலை|இரவு|சாயங்காலம்|சாயந்திரம்/.test(t)) return 'EVENING';
  if (has(t, ['any time', 'anytime', 'kabhi bhi', 'koi bhi time', 'endha neramum', 'eppo venalum']) || /किसी भी समय|எப்போது வேண்டுமானாலும்/.test(t)) return 'ANY';
  return null;
}

// ---------- address parts ----------
export function parsePincode(text) {
  const m = String(text).match(/(?<!\d)(\d{3})\s?(\d{3})(?!\d)/);
  if (!m) return { pincode: null, invalid: false };
  const pin = m[1] + m[2];
  return /^[1-8]/.test(pin) ? { pincode: pin, invalid: false } : { pincode: null, invalid: true };
}

const LANDMARK_PATTERNS = [
  /\b(?:near|nearby|opposite|opp\.?|behind|next to|beside|close to|landmark[:\s-]*)\s+([^,.\n]+)/i,
  /([^,.\n]+?)\s+(?:ke paas|ke pass|ke saamne|ke samne|ke peeche|ke piche)\b/i,
  /([^,.\n]+?)\s+(?:के पास|के सामने|के पीछे)/,
  /([^,.\n]+?)\s*(?:அருகில்|அருகே|எதிரில்|பின்னால்|பக்கத்தில்)/,
  /([^,.\n]+?)\s+(?:pakkathula|pakkam|pakkathil|ethirla|ethire|kitta)\b/i,
];

export function parseLandmark(text) {
  for (const re of LANDMARK_PATTERNS) {
    const m = text.match(re);
    if (m) return m[0].trim().replace(/^landmark[:\s-]*/i, '');
  }
  return null;
}

// Phrases people put before the address itself; most specific first.
const ADDRESS_LEADS = [
  /^(?:my\s+)?address\s+is\s+wrong[.,]?\s*/i, /^wrong address[.,]?\s*/i,
  /^address galat hai[.,]?\s*/i, /^address thappu[.,]?\s*/i,
  /^(?:it\s+is|it's)\s+/i,
  /^(?:my\s+)?(?:new\s+|correct\s+|full\s+)?address\s*(?:is|:|-)?\s*/i,
  /^naya address\s*(?:hai)?\s*[:-]?\s*/i, /^pudhu address\s*/i,
  /^(?:नया\s+)?पता\s*(?:गलत है)?[,:।]?\s*/, /^(?:புதிய\s+)?முகவரி\s*(?:தவறு)?[.,:]?\s*/,
];

/** Cleans an address message into a single line (pincode and landmark removed). */
export function extractAddress(text, landmark) {
  let t = String(text).replace(/\s+/g, ' ').trim();
  for (const lead of ADDRESS_LEADS) t = t.replace(lead, '');
  t = t.replace(/(?<!\d)\d{3}\s?\d{3}(?!\d)/, '');
  if (landmark) t = t.replace(landmark, '');
  t = t.replace(/\b(?:pincode|pin code|pin)\b\s*[:-]?/i, '').replace(/[\s,.-]+$/g, '').replace(/^[\s,.-]+/, '').replace(/\s*,\s*,/g, ',');
  return t.length >= 6 ? t : null;
}

const looksLikeAddress = (text) => LEX.address.test(text) && /\d/.test(text);

/**
 * Understands one message. `ctx.state` (what we last asked) helps with short
 * answers: in await_landmark any text is the landmark, in await_address any
 * longer text is the address.
 */
export function understandRules(text, ctx = {}) {
  const raw = String(text || '').trim();
  const t = raw.toLowerCase();
  const today = ctx.today;
  const u = {
    intent: null, date: null, slot: null, pincode: null, invalidPincode: false, addressText: null,
    landmark: null, noLandmark: false, abusive: isAbusive(raw), asksMoney: asksForMoney(raw),
    wantsHuman: false, stop: isStop(raw), source: 'rules',
  };
  if (u.stop) { u.intent = 'stop'; return u; }

  // Menu numbers: the whole message is "1".."4".
  const menu = t.match(/^\s*([1-4])\s*[.)]?\s*$/);
  if (menu && !['await_pincode'].includes(ctx.state)) {
    u.intent = { 1: 'reschedule', 2: 'update_address', 3: 'prepaid', 4: 'cancel' }[menu[1]];
    return u;
  }

  u.date = today ? parseDate(t, today) : null;
  u.slot = parseSlot(t);
  const pin = parsePincode(raw);
  u.pincode = pin.pincode;
  u.invalidPincode = pin.invalid;
  u.landmark = parseLandmark(raw);

  if (ctx.state === 'await_landmark' && !u.pincode) {
    if (LEX.noLandmark.test(t) && t.split(/\s+/).length <= 3) u.noLandmark = true;
    else if (!u.landmark && raw.length >= 3 && !LEX.yes.test(t)) u.landmark = raw;
  }
  // While we wait for an address, free text counts as one unless it is clearly something else.
  const otherIntent = u.date || u.slot || u.asksMoney || [LEX.cancel, LEX.prepaid, LEX.notOrdered, LEX.human, LEX.offTopic].some((re) => re.test(t));
  const addressy = looksLikeAddress(raw) || (ctx.state === 'await_address' && raw.length >= 10 && !otherIntent);
  if (addressy) u.addressText = extractAddress(raw, u.landmark);

  // Intent, in priority order.
  if (LEX.notOrdered.test(t)) u.intent = 'not_ordered';
  else if (LEX.cancel.test(t)) u.intent = 'cancel';
  else if (LEX.prepaid.test(t)) u.intent = 'prepaid';
  else if (u.addressText || (LEX.address.test(t) && !u.date)) u.intent = 'update_address';
  else if (LEX.offTopic.test(t) && !u.slot && !LEX.reschedule.test(t)) u.intent = 'off_topic';
  else if (u.date || u.slot) u.intent = 'reschedule';
  else if (LEX.human.test(t)) u.intent = 'human';
  else if (LEX.ordered.test(t)) u.intent = 'ordered';
  else if (LEX.no.test(t) && t.split(/\s+/).length <= 4) u.intent = 'no';
  else if (LEX.yes.test(t) && t.split(/\s+/).length <= 5) u.intent = 'yes';
  else if (LEX.reschedule.test(t)) u.intent = 'reschedule';
  else if (LEX.offTopic.test(t) || (/\?\s*$/.test(t) && !LEX.reschedule.test(t))) u.intent = 'off_topic';
  else if (LEX.greeting.test(t)) u.intent = 'greeting';

  u.paysCash = LEX.cash.test(t) && !LEX.prepaid.test(t);
  u.wantsHuman = u.intent === 'human';
  if (u.asksMoney && (u.intent === 'off_topic' || u.intent === null)) u.intent = 'money_question';
  return u;
}

export { LEX };
