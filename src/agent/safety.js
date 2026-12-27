// Safety rules (requirement M6):
//   1. PII is masked before any text goes to the LLM or to logs.
//   2. The agent never promises refunds, discounts or cashback.
//   3. "STOP" (and equivalents) opts the customer out.
//   4. Abuse is detected so the agent can close politely.

// ---------- 1. PII masking ----------
const PATTERNS = [
  [/[\w.+-]+@[\w-]+\.[\w.]+/g, '<EMAIL>'],
  [/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, '<PHONE>'],
  [/\b[1-8]\d{2}\s?\d{3}\b/g, '<PINCODE>'],
  // House / flat numbers: "Flat 302", "H.No 45", "#12", "No. 14", "मकान नंबर 45"
  [/(?:flat|house|h\.?\s?no\.?|door|plot|no\.|#|मकान\s?(?:नंबर|नं\.?)|வீட்டு\s?எண்)\s*[:-]?\s*[\w/-]*\d[\w/-]*/gi, '<HOUSE_NO>'],
  [/\b\d{1,4}(?:\/\d{1,4})?,(?=\s+\p{L})/gu, '<HOUSE_NO>,'], // "14, Temple Street"
  [/\b\d{12}\b/g, '<ID_NUMBER>'],
];

/**
 * Masks phone numbers, emails, pincodes, house numbers and (when given) the
 * customer's own name. Used for LLM prompts, logs and the "masked" copy of messages.
 */
export function maskPii(text, { names = [] } = {}) {
  if (!text) return text;
  let out = String(text);
  for (const [re, token] of PATTERNS) out = out.replace(re, token);
  for (const name of names.filter(Boolean)) {
    for (const part of String(name).split(/\s+/).filter((p) => p.length > 2)) {
      out = out.replace(new RegExp(`\\b${escapeRe(part)}\\b`, 'gi'), '<NAME>');
    }
  }
  return out;
}

export const maskPhone = (phone = '') => (phone.length > 4 ? `${'•'.repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}` : phone);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- 2. No refund / discount promises ----------
// Words that must never appear in an agent reply as an offer.
const PROMISE_WORDS = /\b(refund|discount|cashback|cash back|coupon|voucher|free delivery|compensat\w*|money back|off on)\b|रिफंड|डिस्काउंट|छूट|कैशबैक|पैसे वापस|திருப்பி\s?பணம்|தள்ளுபடி|ரீஃபண்ட்|கேஷ்பேக்/i;

// Customer is asking about money back / discounts (we answer, but never promise).
const ASKS_MONEY = /\b(refund|discount|cashback|cash back|coupon|voucher|compensation|money back|paisa wapas|paise wapas|offer)\b|रिफंड|डिस्काउंट|छूट|कैशबैक|पैसे वापस|தள்ளுபடி|ரீஃபண்ட்|பணம் திருப்பி|kidaikuma/i;

export const asksForMoney = (text) => ASKS_MONEY.test(text || '');

/**
 * Last line of defence on every outbound agent message: if a reply would mention
 * refunds or discounts in an offering way, it is replaced by the safe template.
 * Our own "we can't promise a refund" template is allowed through via allowKeys.
 */
export function guardReply(text, { allowed = false } = {}) {
  if (allowed) return { text, blocked: false };
  if (PROMISE_WORDS.test(text)) return { text: null, blocked: true };
  return { text, blocked: false };
}

// ---------- 3. Opt-out ----------
// A one-word "stop" (the whole message), or a clear opt-out phrase anywhere in it.
const STOP_RE = /^\s*(stop|unsubscribe|opt[\s-]?out|band karo|मैसेज मत करो|बंद करो|रोको|நிறுத்து|நிறுத்துங்கள்|niruthu|niruthunga|বন্ধ করুন|বন্ধ করো|ఆపండి|ఆపు|थांबवा|बंद करा|ನಿಲ್ಲಿಸಿ)\s*[.!।]*\s*$/i;
const STOP_PHRASE_RE = /\b(stop (?:messaging|texting|calling|contacting|sending)|(?:don'?t|do not|never) (?:message|text|call|contact) me|unsubscribe|opt me out|remove my number|message(?:s)? mat (?:karo|bhejo)|msg mat karo|call mat karo|message band karo|(?:stop|message|msg)\s+bhejna\s+band\s+karo|bhejna band karo|messages? anuppa vendam)\b|मैसेज मत (?:करो|भेजो)|कॉल मत करो|மெசேஜ் அனுப்ப வேண்டாம்|தொடர்பு கொள்ள வேண்டாம்|মেসেজ পাঠাবেন না|মেসেজ করবেন না|మెసేజ్ పంపవద్దు|మెసేజ్‌లు పంపవద్దు|मेसेज पाठवू नका|मेसेज करू नका|ಮೆಸೇಜ್ ಕಳುಹಿಸಬೇಡಿ|ಮೆಸೇಜ್ ಮಾಡಬೇಡಿ/i;
export const isStop = (text) => STOP_RE.test(text || '') || STOP_PHRASE_RE.test(text || '');

// ---------- 4. Abuse ----------
// Insults and hostile brush-offs. The desk's rule: don't argue, end politely.
// (Not the Latin word "bewakoof": Bewakoof is one of the pilot brands.)
const ABUSE_RE = /\bf[*#@$]{2,}k?\w*|\b(idiot|idiots|stupid|bastard|fuck\w*|wtf|shit|bloody|morons?|scam\w*|chutiya|bc|mc|bsdk|madarchod|behenchod|gandu|harami|kamina|pagal|saala|saale|loosu|naaye|porukki|otha|thevdiya|useless|worthless|go to hell|worst company|bekaar|bekar|bakwaas|dimaag mat khao|dimag mat khao)\b|बेवकूफ|पागल|कमीने|हरामी|बकवास|साला|मूर्ख|बेकार|परेशान मत करो|முட்டாள்|நாயே|பொறுக்கி|லூசு|பயனற்ற|தொல்லை செய்யாதீர்கள்/i;
export const isAbusive = (text) => ABUSE_RE.test(text || '');
