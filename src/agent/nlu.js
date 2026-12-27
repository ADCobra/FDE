// Rule-based understanding of one customer message, in English, Hindi,
// Hinglish, Tamil and Tanglish, plus the everyday words of Bengali, Telugu,
// Marathi and Kannada (yes/no, days, times, cancel, address, STOP). It is the fallback when no LLM is configured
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
    ['ऑर्डर नहीं किया', 'आर्डर नहीं किया', 'मेरा ऑर्डर नहीं', 'ऑर्डर नहीं है', 'ஆர்டர் செய்யவில்லை', 'ஆர்டர் பண்ணல', 'என் ஆர்டர் இல்லை', 'ஆர்டர் செய்யல', 'অর্ডার করিনি', 'অর্ডার দিইনি', 'ఆర్డర్ చేయలేదు', 'ऑर्डर केली नाही', 'ऑर्डर केलेली नाही', 'ಆರ್ಡರ್ ಮಾಡಿಲ್ಲ']),
  cancel: lexicon(
    ['cancel\\w*', 'don\'?t want', 'do not want', 'not interested', 'no longer want', 'return it', 'send (?:it )?back', 'refuse\\w*', 'reject\\w*', 'nahi chahiye', 'nahin chahiye', 'nahi lena', 'nahi leni', 'mat bhejo', 'wapas bhej\\w*', 'wapas le\\w*', 'venam', 'vendam', 'veandam', 'thirupi', 'thiruppi', 'return pannunga', 'cancel pannunga'],
    ['नहीं चाहिए', 'वापस भेज', 'वापस ले', 'रद्द', 'कैंसल', 'मत भेजो', 'வேண்டாம்', 'திருப்பி அனுப்பு', 'கேன்சல்', 'ரத்து', 'চাই না', 'লাগবে না', 'ফেরত পাঠান', 'বাতিল', 'నాకు వద్దు', 'ఆర్డర్ వద్దు', 'క్యాన్సిల్', 'తిరిగి పంపండి', 'नको आहे', 'परत पाठवा', 'ನನಗೆ ಬೇಡ', 'ಆರ್ಡರ್ ಬೇಡ', 'ರದ್ದು', 'ವಾಪಸ್ ಕಳುಹಿಸಿ']),
  prepaid: lexicon(
    ['online', 'upi', 'prepaid', 'pay now', 'paytm', 'g ?pay', 'google pay', 'phone ?pe', 'card', 'payment link', 'pay link', 'net ?banking', 'pay (?:by|with|via|through)', 'pay panren', 'pay pannuren', 'kattaren'],
    ['ऑनलाइन', 'यूपीआई', 'प्रीपेड', 'ஆன்லைன', 'யுபிஐ', 'ப்ரீபெய்ட', 'பணம் செலுத்த', 'অনলাইন', 'ఆన్‌లైన్', 'ఆన్లైన్', 'ಆನ್‌ಲೈನ್', 'ಆನ್ಲೈನ್']),
  address: lexicon(
    ['address', 'addr', 'location', 'pata', 'house', 'flat', 'h\\.? ?no', 'street', 'road', 'nagar', 'colony', 'sector', 'apartment\\w*', 'floor', 'lane', 'block', 'society', 'village', 'theru', 'salai', 'veedu', 'veetu'],
    ['पता', 'मकान', 'गली', 'सेक्टर', 'नगर', 'रोड', 'कॉलोनी', 'முகவரி', 'தெரு', 'சாலை', 'நகர்', 'வீடு', 'மாடி', 'ঠিকানা', 'అడ్రస్', 'చిరునామా', 'पत्ता', 'ವಿಳಾಸ', 'ಅಡ್ರೆಸ್']),
  reschedule: lexicon(
    ['deliver\\w*', 'come', 'send', 'bring', 'reattempt', 're-attempt', 'again', 'resched\\w*', 'another day', 'available', 'dobara', 'phir se', 'bhej\\w*', 'aa jao', 'aana', 'de dena', 'de do', 'vaanga', 'vanga', 'kondu', 'kodunga', 'deliver pannunga'],
    ['भेज', 'दोबारा', 'आ जाइए', 'आइए', 'दे दीजिए', 'डिलीवर', 'டெலிவரி', 'வாங்க', 'கொடுங்கள்', 'கொண்டு', 'পাঠান', 'দিয়ে যান', 'ডেলিভারি', 'పంపండి', 'తీసుకురండి', 'డెలివరీ', 'पाठवा', 'आणा', 'डिलिव्हरी', 'ಕಳುಹಿಸಿ', 'ತನ್ನಿ', 'ಡೆಲಿವರಿ']),
  human: lexicon(
    ['agent', 'human', 'real person', 'person', 'executive', 'customer care', 'call me', 'talk to (?:someone|somebody|a person)', 'speak to', 'manager', 'supervisor', 'insaan', 'baat karni', 'baat karao', 'call karo'],
    ['बात करनी', 'बात कराओ', 'एजेंट', 'कॉल करो', 'அதிகாரி', 'பேச வேண்டும்', 'அழைக்கவும்', 'কথা বলতে চাই', 'মানুষের সাথে', 'మాట్లాడాలి', 'మనిషితో', 'बोलायचे आहे', 'बोलायचं आहे', 'ಮಾತನಾಡಬೇಕು', 'ಮನುಷ್ಯರ ಜೊತೆ']),
  yes: lexicon(
    ['yes', 'yeah', 'yep', 'yup', 'ya', 'yaa', 'yah', 'ok', 'okay', 'okk', 'sure', 'correct', 'confirm\\w*', 'right', 'done', 'fine', 'haan', 'han', 'haa', 'ha', 'ji', 'ji haan', 'theek hai', 'thik hai', 'sahi', 'sahi hai', 'bilkul', 'aama', 'aamaa', 'ama', 'seri', 'sari', 'yes da', 'k', 'sounds good', 'perfect', 'great', 'go ahead', 'works', 'alright', 'cool', 'chalega', 'chalo'],
    ['हाँ', 'हां', 'जी', 'ठीक', 'सही', 'बिल्कुल', 'ஆமாம்', 'ஆம்', 'சரி', 'ஓகே', '👍', '👌', '✅', 'হ্যাঁ', 'হাঁ', 'ঠিক আছে', 'অবশ্যই', 'అవును', 'సరే', 'ఓకే', '(?<![\\u0900-\\u097F])हो(?![\\u0900-\\u097F])', 'होय', 'ठीक आहे', 'ಹೌದು', 'ಸರಿ', 'ಓಕೆ']),
  no: lexicon(
    ['no', 'nope', 'nah', 'not correct', 'wrong', 'incorrect', 'nahi', 'nahin', 'na', 'galat', 'illa', 'illai', 'thappu'],
    ['नहीं', 'ना', 'गलत', 'இல்லை', 'தவறு', '(?<![\\u0980-\\u09FF])না(?![\\u0980-\\u09FF])', 'ভুল', 'కాదు', 'లేదు', 'వద్దు', 'తప్పు', 'नाही', 'नको', 'चूक', 'ಇಲ್ಲ', 'ಬೇಡ', 'ತಪ್ಪು']),
  ordered: lexicon(['i ordered', 'i did(?!\\s*(?:not|n\'?t))', 'my order', 'maine kiya', 'maine order kiya', 'naan order panninen'], ['मैंने किया', 'मैंने ऑर्डर किया', 'நான் ஆர்டர் செய்தேன்']),
  greeting: lexicon(['hi', 'hello', 'hey', 'hii+', 'namaste', 'namaskar', 'vanakkam', 'good (?:morning|evening|afternoon)'], ['नमस्ते', 'வணக்கம்', 'নমস্কার', 'నమస్కారం', 'నమస్తే', 'नमस्कार', 'ನಮಸ್ಕಾರ']),
  offTopic: lexicon(['weather', 'cricket', 'match', 'score', 'movie', 'joke', 'poem', 'politics', 'news', 'recommend', '(?:good|best|accha|achha|nalla) (?:phone|mobile|laptop|tv)', 'who are you', 'what is your name', 'mausam', 'film', 'kaun jeeta'], ['मौसम', 'क्रिकेट', 'मैच', 'जीता', 'வானிலை', 'கிரிக்கெட்', 'மேட்ச்', 'ஜெயித்', 'படம்']),
  // "I'll pay cash after all": takes a customer back out of the prepaid flow.
  cash: lexicon(['cash', 'cod', 'nakad', 'naqad', 'cash on delivery', 'kaasu', 'panam'], ['नकद', 'कैश', 'நேரடியாக பணம்', 'கேஷ்', 'ரொக்கம்', 'নগদ', 'క్యాష్', 'నగదు', 'रोख', 'ನಗದು', 'ಕ್ಯಾಶ್']),
  noLandmark: lexicon(['no landmark', 'none', 'nothing', 'nil', 'no', 'nahi', 'koi nahi', 'illa', 'illai', 'onnum illa'], ['कोई नहीं', 'नहीं', 'இல்லை', 'எதுவும் இல்லை', 'কিছু নেই', 'ఏమీ లేదు', 'काही नाही', 'ಏನೂ ಇಲ್ಲ']),
};

// ---------- dates ----------
const WEEKDAYS = [
  ['sunday', 'sun', 'ravivar', 'itvaar', 'itwar', 'रविवार', 'इतवार', 'ஞாயிறு', 'nyayiru', 'gnayiru', 'রবিবার', 'ఆదివారం', 'ಭಾನುವಾರ'],
  ['monday', 'mon', 'somvar', 'सोमवार', 'திங்கள்', 'thingal', 'thingakizhamai', 'সোমবার', 'సోమవారం', 'ಸೋಮವಾರ'],
  ['tuesday', 'tue', 'tues', 'mangalvar', 'मंगलवार', 'मंगळवार', 'செவ்வாய்', 'sevvai', 'মঙ্গলবার', 'మంగళవారం', 'ಮಂಗಳವಾರ'],
  ['wednesday', 'wed', 'budhvar', 'बुधवार', 'புதன்', 'budhan', 'puthan', 'বুধবার', 'బుధవారం', 'ಬುಧವಾರ'],
  ['thursday', 'thu', 'thurs', 'guruvar', 'veervar', 'brihaspativar', 'गुरुवार', 'वीरवार', 'வியாழன்', 'vyazhan', 'viyazhan', 'বৃহস্পতিবার', 'గురువారం', 'ಗುರುವಾರ'],
  ['friday', 'fri', 'shukravar', 'शुक्रवार', 'வெள்ளி', 'velli', 'শুক্রবার', 'శుక్రవారం', 'ಶುಕ್ರವಾರ'],
  ['saturday', 'sat', 'shanivar', 'शनिवार', 'சனி', 'sani', 'শনিবার', 'శనివారం', 'ಶನಿವಾರ'],
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const has = (text, words) => words.some((w) => (/^[a-z]/i.test(w) ? new RegExp(`\\b${w}\\b`, 'i').test(text) : text.includes(w)));

/** Resolves a delivery date mentioned in `text` relative to `today` ('YYYY-MM-DD'). */
export function parseDate(text, today) {
  const t = text.toLowerCase();
  if (has(t, ['day after tomorrow', 'day after', 'parso', 'parson', 'parsho', 'naalai marunaal', 'nalai marunaal', 'marunaal']) || /परसों|நாளை மறுநாள்|மறுநாள்|পরশু|ఎల్లుండి|परवा|ನಾಡಿದ್ದು/.test(t)) return addDays(today, 2);
  if (has(t, ['tomorrow', 'tmrw', 'tmr', 'tomorow', 'tommorow', 'tmrow', 'tmorow', 'tomrw', 'tommorrow', '2morrow', '2moro', 'kal', 'naalai', 'nalai', 'nalaiku', 'naaliku', 'naalaiku']) || /कल|நாளை|আগামীকাল|(?<![\u0980-\u09FF])কাল|రేపు|उद्या|ನಾಳೆ/.test(t)) return addDays(today, 1);
  if (has(t, ['today', 'tonight', 'aaj', 'inniku', 'indru', 'innaiku']) || /आज|இன்று|(?<![\u0980-\u09FF])আজ|ఈరోజు|ఈ రోజు|ఇవాళ|ಇಂದು|ಇವತ್ತು/.test(t)) return today;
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
// A message can name more than one time: "kal subah nahi, parso shaam",
// "tomorrow but not in the morning, evening works", "make it evening, I have a call in
// the morning". We find every time mentioned, drop the ones that are negated, and if
// more than one is left we take the one next to a day or a "make it / instead".
// If every time mentioned is negated ("subah nahi"), we return null and ask again.
const SLOT_WORDS = {
  MORNING: [/\b(?:morning|mrng|morng|mornin|mrning|subah|subha|savere|kaalai|kalai|kaalaila|kalaila|before noon)\b/, /सुबह|காலை|সকাল|ఉదయం|పొద్దున|सकाळ|ಬೆಳಿಗ್ಗೆ|ಬೆಳಗ್ಗೆ/],
  AFTERNOON: [/\b(?:afternoon|noon|lunch|dopahar|dophar|madhiyam|mathiyam|madhiyanam)\b/, /दोपहर|மதியம்|দুপুর|మధ్యాహ్నం|दुपार|ಮಧ್ಯಾಹ್ನ/],
  EVENING: [/\b(?:evening|evning|evenng|night|tonight|shaam|sham|raat|maalai|saayangalam|sayangalam|saayankalam|after office|evng|eve|evenin)\b/, /शाम|रात|மாலை|இரவு|சாயங்காலம்|சாயந்திரம்|সন্ধ্যা|বিকেল|রাতে|సాయంత్రం|రాత్రి|संध्याकाळ|ಸಂಜೆ|ರಾತ್ರಿ/],
  ANY: [/\b(?:any ?time|kabhi bhi|koi bhi time|endha neramum|eppo venalum|whatever time|all day|whole day|full day|pura din|din bhar|any time is fine)\b/, /किसी भी समय|எப்போது வேண்டுமானாலும்|যেকোনো সময়|ఎప్పుడైనా|कधीही|ಯಾವಾಗ ಬೇಕಾದರೂ/],
};
// English puts "not" before the time ("not in the morning"); Hindi, Tamil and the
// others put it after ("subah nahi", "காலை வேண்டாம்").
const NEG_BEFORE = /\b(?:not|don'?t|no|never|can'?t do)\b[^,.;]{0,18}$/;
const NEG_AFTER = /^[^,.;]{0,14}(?:\b(?:nahi|nahin|nai|illa|illai|vendam|venam|not possible|won'?t work|doesn'?t work|not ok)\b|नहीं|मत|இல்லை|வேண்டாம்|மாட்டேன்|না(?![\u0980-\u09FF])|নয়|వద్దు|కాదు|లేదు|नाही|नको|ಬೇಡ|ಇಲ್ಲ)/;
const CLAUSE_BREAK = /[,;.!?।]|\b(?:but|lekin|par|magar|aana|aanaa)\b|लेकिन|पर|ஆனா|ஆனால்|কিন্তু|కానీ|पण|ಆದರೆ/gi;
const DAY_OR_CHANGE = /\b(?:tomorrow|tmrw|kal|parso|today|monday|tuesday|wednesday|thursday|friday|saturday|mon|tue|wed|thu|fri|sat|make it|change|instead|rather|better|works)\b|\d{1,2}[/.-]\d{1,2}|कल|परसों|நாளை|আগামীকাল|రేపు|उद्या|ನಾಳೆ/;

/** Every time-of-day mentioned in one clause, with where it is. */
function slotsIn(clause) {
  const found = [];
  const time = clause.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm|baje|bje)\b/) || clause.match(/(\d{1,2})\s*बजे/);
  if (time) {
    let h = Number(time[1]);
    const suffix = time[2] || 'baje';
    if (suffix === 'pm' && h < 12) h += 12;
    if (suffix !== 'am' && suffix !== 'pm' && h >= 1 && h <= 7) h += 12; // "5 baje" -> evening
    found.push({ slot: h < 12 ? 'MORNING' : h < 16 ? 'AFTERNOON' : 'EVENING', index: time.index, length: time[0].length });
  }
  for (const [slot, patterns] of Object.entries(SLOT_WORDS)) {
    for (const re of patterns) {
      const m = clause.match(re);
      if (m) found.push({ slot, index: m.index, length: m[0].length });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

export function parseSlot(text) {
  const lower = String(text).toLowerCase();
  const mentions = [];
  for (const clause of lower.split(CLAUSE_BREAK)) {
    if (!clause) continue;
    for (const m of slotsIn(clause)) {
      const negated = NEG_BEFORE.test(clause.slice(0, m.index)) || NEG_AFTER.test(clause.slice(m.index + m.length));
      mentions.push({ ...m, clause, negated });
    }
  }
  const live = mentions.filter((m) => !m.negated);
  if (!live.length) return null;
  if (new Set(live.map((m) => m.slot)).size === 1) return live[0].slot;
  return (live.find((m) => DAY_OR_CHANGE.test(m.clause)) || live[0]).slot;
}

/** "Keep the old address" / "address same hai": they don't want the address changed. */
export const KEEP_ADDRESS = /\b(?:keep|same|old|previous|current|existing|purana|wahi|pehle wala|wohi)\b[^.]{0,15}\baddress\b|\baddress\b[^.]{0,12}\b(?:same|sahi|theek|correct|is fine|is ok)\b/i;

// ---------- address parts ----------
// Words people put before a pincode, in all our languages.
const PIN_WORD = '(?:pincode|pin code|pin|postal code|zip|பின்கோடு|பின் கோடு|पिनकोड|पिन कोड|पिन)';
const PIN_LABELLED = new RegExp(`${PIN_WORD}\\s*(?:is|hai|:|-)?\\s*(\\d[\\d\\s]{2,8}\\d)`, 'i');

/**
 * Finds the pincode. A 6-digit number is a pincode; a labelled number ("pincode 41102")
 * or a short number ending an address that is not 6 digits is an invalid pincode.
 */
export function parsePincode(text) {
  const s = String(text);
  const labelled = s.match(PIN_LABELLED);
  if (labelled) {
    const digits = labelled[1].replace(/\s/g, '');
    return /^[1-8]\d{5}$/.test(digits) ? { pincode: digits, invalid: false } : { pincode: null, invalid: true, rejected: digits };
  }
  const m = s.match(/(?<!\d)(\d{3})\s?(\d{3})(?!\d)/);
  if (m) {
    const pin = m[1] + m[2];
    return /^[1-8]/.test(pin) ? { pincode: pin, invalid: false } : { pincode: null, invalid: true, rejected: pin };
  }
  // "…, landmark SBI ATM, 40002": a 5-digit number at the end of an address.
  const tail = s.match(/,\s*(\d{4,5})\s*[.!]?\s*$/);
  if (tail) return { pincode: null, invalid: true, rejected: tail[1] };
  return { pincode: null, invalid: false };
}

// Each pattern captures the landmark's name (group 1).
const LANDMARK_PATTERNS = [
  /\b(?:landmark|near|nearby|opposite|opp\.?|behind|next to|beside|close to)\b\s*(?:is|:|-)?\s+([^,.\n।]+)/i,
  /([^,.\n।]+?)\s+(?:ke paas|ke pass|ke saamne|ke samne|ke peeche|ke piche)\b/i,
  /([^,.\n।]+?)\s+(?:के पास|के सामने|के पीछे)/,
  /([^,.\n।]+?)\s*(?:அருகில்|அருகே|எதிரில்|பின்னால்|பக்கத்தில்)/,
  /([^,.\n।]+?)\s+(?:pakkathula|pakkam|pakkathil|ethirla|ethire|kitta)\b/i,
];

export function parseLandmark(text) {
  for (const re of LANDMARK_PATTERNS) {
    const m = String(text).match(re);
    if (m) return m[1].trim().replace(/^(?:landmark|near)\s+/i, '').replace(/\s*(?<!\d)\d{5,6}$/, '') || null;
  }
  return null;
}

// Phrases people put right before the address itself.
const ADDRESS_LEADS = [
  /^(?:it\s+is|it's|its)\s+/i,
  /^(?:my\s+)?(?:new\s+|correct\s+|full\s+|complete\s+)?address\s*(?:is|:|-)\s*/i,
  /^(?:naya|sahi|poora|pura)\s+address\s*(?:hai)?\s*[:-]?\s*/i, /^pudhu address\s*[:-]?\s*/i,
  /^(?:नया|सही|पूरा)\s+पता\s*(?:है)?\s*[:-]?\s*/, /^(?:புதிய|சரியான|முழு)\s+முகவரி\s*[:-]?\s*/,
];
const isLandmarkPart = (part) => LANDMARK_PATTERNS.some((re) => re.test(part));
const isPincodePart = (part) => new RegExp(`^${PIN_WORD}\\b`, 'i').test(part) || new RegExp(`^${PIN_WORD}\\s*\\d`, 'i').test(part) || /^\d{4,7}$/.test(part.replace(/\s/g, ''));

/**
 * Cleans an address message into the address line only, e.g.
 * "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038"
 *   -> "Flat 302, Shanti Apartments, Sector 21"
 * 1. drop leading sentences with no digits ("The address is wrong.", "पता गलत है।")
 * 2. drop lead-in phrases ("It is", "Full address:")
 * 3. split on commas and drop the landmark part and the pincode part.
 */
export function extractAddress(text) {
  let t = String(text).replace(/\s+/g, ' ').trim();
  const sentences = t.split(/(?<=[.।!?])\s+/);
  while (sentences.length > 1 && !/\d/.test(sentences[0])) sentences.shift();
  t = sentences.join(' ');
  for (let changed = true; changed;) {
    const before = t;
    for (const lead of ADDRESS_LEADS) t = t.replace(lead, '');
    changed = t !== before;
  }
  const parts = t.split(',').map((p) => p.trim().replace(/[.।!]+$/, '')).filter(Boolean)
    // "Rajendra Nagar near Hanuman Mandir": keep the part before "near".
    .map((p) => { const m = p.match(LANDMARK_PATTERNS[0]); return m && m.index > 0 ? p.slice(0, m.index).trim() : p; })
    .filter((p) => p && !isLandmarkPart(p) && !isPincodePart(p));
  // A pincode stuck to the last part without a comma ("Sector 21 560038").
  const line = parts.join(', ').replace(/\s+(?<!\d)\d{6}(?!\d)$/, '').trim();
  return line.length >= 6 ? line : null;
}

const looksLikeAddress = (text) => LEX.address.test(text) && /\d/.test(text);

/**
 * Understands one message. `ctx.state` (what we last asked) helps with short
 * answers: in await_landmark any text is the landmark, in await_address any
 * longer text is the address.
 */
// ---------- notes for the courier (idea 4) ----------
// "leave it with the guard", "call before coming", "guard ko de dena", "aane se pehle call karna".
// We keep the customer's own words (the sentence that holds the instruction), so the
// courier reads exactly what they asked for.
const COURIER_NOTE = lexicon(
  ['leave (?:it |the parcel |the package )?(?:with|at|outside|near) (?:the |my )?\\w+', 'hand (?:it )?(?:over )?to (?:the |my )?\\w+', 'give (?:it )?to (?:the |my )?(?:guard|security|watchman|neighbou?r|reception\\w*|mother|father|wife|husband|son|daughter)',
    'call (?:me )?(?:before|when) (?:coming|arriving|you come|you arrive|reaching|you reach)', 'call (?:me )?(?:once|after) (?:you )?(?:reach|arrive)\\w*', 'ring (?:the )?(?:door ?)?bell', "don'?t ring", 'do not ring', 'knock',
    'gate (?:no\\.?|number) ?\\d+', 'back (?:gate|door|entrance)', 'use the \\w+ (?:gate|entrance|lift)',
    'guard ko de\\w*', 'security ko de\\w*', 'watchman ko de\\w*', 'padosi ko de\\w*', 'neighbou?r ko de\\w*', 'aane se pehle (?:call|phone) kar\\w*', 'pahunch ?kar (?:call|phone) kar\\w*', 'bell mat baja\\w*', 'gate pe (?:chhod|rakh)\\w*',
    'watchman kitta (?:kudunga|kodunga)', 'guard kitta (?:kudunga|kodunga)', 'varradhukku munnadi call pannunga', 'vara munnadi call pannunga'],
  ['गार्ड को दे', 'चौकीदार को दे', 'पड़ोसी को दे', 'आने से पहले फ़ोन', 'आने से पहले फोन', 'आने से पहले कॉल', 'घंटी मत', 'वாட்ச்மேனிடம் கொடு', 'காவலாளியிடம் கொடு', 'வருவதற்கு முன் அழை', 'வருவதற்கு முன் கால்']);

/** The customer's instruction for the courier, in their own words, or null. */
export function extractCourierNote(text) {
  const raw = String(text || '').trim();
  if (!COURIER_NOTE.test(raw)) return null;
  // Keep only the sentence (or comma part) that holds the instruction.
  const parts = raw.split(/(?<=[.!?।])\s+|\s*[,;]\s*|\s+(?:and|aur|but|lekin|also)\s+/i).filter(Boolean);
  const hit = parts.filter((p) => COURIER_NOTE.test(p)).join(', ') || raw;
  return hit.replace(/^(?:(?:and|also|please|pls|plz)\s+)+/i, '').trim().slice(0, 140);
}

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
  if (pin.rejected) u.rejectedPincode = pin.rejected;
  u.landmark = parseLandmark(raw);

  // "no landmark" said at any point (often while we read the address back).
  if (/\bno landmark\b|\blandmark (?:nahi|nahin|illa|illai|is not there)\b|कोई लैंडमार्क नहीं/.test(t)) u.noLandmark = true;
  if (ctx.state === 'await_landmark' && !u.pincode) {
    if (LEX.noLandmark.test(t) && t.split(/\s+/).length <= 3) u.noLandmark = true;
    else if (!u.landmark && raw.length >= 3 && !LEX.yes.test(t)) u.landmark = raw;
  }
  // While we wait for an address, free text counts as one unless it is clearly something else.
  const otherIntent = u.date || u.slot || u.asksMoney || [LEX.cancel, LEX.prepaid, LEX.notOrdered, LEX.human, LEX.offTopic].some((re) => re.test(t));
  const addressy = looksLikeAddress(raw) || (ctx.state === 'await_address' && raw.length >= 10 && !otherIntent);
  if (addressy) u.addressText = extractAddress(raw);

  // Intent, in priority order.
  if (LEX.notOrdered.test(t)) u.intent = 'not_ordered';
  else if (LEX.cancel.test(t)) u.intent = 'cancel';
  else if (LEX.prepaid.test(t)) u.intent = 'prepaid';
  else if (u.addressText || (LEX.address.test(t) && !u.date)) u.intent = 'update_address';
  else if (LEX.offTopic.test(t) && !u.slot && !LEX.reschedule.test(t)) {
    u.intent = 'off_topic';
    u.date = null; // the "today" in "who won today's match?" is not a delivery day
  }
  else if (u.date || u.slot) u.intent = 'reschedule';
  else if (LEX.human.test(t)) u.intent = 'human';
  else if (LEX.ordered.test(t)) u.intent = 'ordered';
  else if (LEX.no.test(t) && t.split(/\s+/).length <= 4) u.intent = 'no';
  else if (LEX.yes.test(t) && t.split(/\s+/).length <= 5) u.intent = 'yes';
  // "yes yes that is perfect, please make sure he comes this time": a longer yes.
  else if (/^\W*(?:yes|yeah|yep|yup|ok|okay|sure|haan|han|ji|correct|perfect|done|confirm\w*)\b/i.test(t)) u.intent = 'yes';
  else if (LEX.reschedule.test(t)) u.intent = 'reschedule';
  else if (LEX.offTopic.test(t) || (/\?\s*$/.test(t) && !LEX.reschedule.test(t))) u.intent = 'off_topic';
  else if (LEX.greeting.test(t)) u.intent = 'greeting';

  // "Call me before coming" is a note for the courier, not a request to talk to a person.
  u.courierNote = extractCourierNote(raw);
  if (u.courierNote && u.intent === 'human' && !LEX.human.test(t.replace(u.courierNote.toLowerCase(), ''))) u.intent = null;
  if (u.courierNote && !u.intent && (u.date || u.slot)) u.intent = 'reschedule';

  u.paysCash = LEX.cash.test(t) && !LEX.prepaid.test(t);
  u.keepsAddress = KEEP_ADDRESS.test(t);
  u.wantsHuman = u.intent === 'human';
  if (u.asksMoney && (u.intent === 'off_topic' || u.intent === null)) u.intent = 'money_question';
  return u;
}

export { LEX };
