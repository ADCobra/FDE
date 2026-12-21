// Language detection for the 5 variants we reply in:
//   en        English
//   hi        Hindi in Devanagari script
//   hinglish  Hindi written in Latin letters ("kal shaam ko bhej do")
//   ta        Tamil in Tamil script
//   tanglish  Tamil written in Latin letters ("naalai vaanga")
// Script is decisive; for Latin text we count tell-tale words.

export const LANGUAGES = ['en', 'hi', 'hinglish', 'ta', 'tanglish'];
export const LANGUAGE_NAMES = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil', tanglish: 'Tanglish' };

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/;
const DEVANAGARI = /[\u0900-\u097F]/;

const HINGLISH_WORDS = new Set(('hai hain nahi nahin kal parso karo kar kardo kardena bhej bhejo bhejna kya mera meri mujhe ' +
  'haan han haa ji aap aapka ko mein ka ki ke dena dedo de chahiye bhai bhaiya theek thik accha acha abhi ' +
  'wapas paisa paise mat subah shaam sham dopahar raat baje aaj ghar pata galat sahi bilkul lena lunga dunga ' +
  'hoon hu tha thi aana aao jao jaana kab kaun kyun kaise wala wali paas saamne samne liye bahut bohot naya').split(' '));

const TANGLISH_WORDS = new Set(('naan nan enakku enaku venam vendam venum venuma illa illai pannunga panren pannala ' +
  'naalai nalai nalaiku naaliku kaalai kalai kaalaila saayangalam sayangalam madhiyam mathiyam seri sari aama ama aamaa ' +
  'vaanga vanga kondu thappu pudhu puthu enna epdi eppadi eppo sollunga romba nandri kattaren inniku indru thirupi ' +
  'anuppunga kidaikuma pakkathula pakkam veedu veetu theru ungal unga engal nga da di panni pannu vandhu ethirla').split(' '));

const ENGLISH_HINT = /\b(the|please|deliver|tomorrow|address|yes|no|want|order|my|is|i|you|send|can|will|evening|morning)\b/i;

/**
 * Returns { lang, confident }. `lang` is null when the text has no language
 * signal at all (e.g. "1", "👍", a pincode), so the caller keeps the current one.
 */
export function detectLanguage(text = '') {
  const t = String(text);
  if (TAMIL_SCRIPT.test(t)) return { lang: 'ta', confident: true };
  if (DEVANAGARI.test(t)) return { lang: 'hi', confident: true };
  const words = t.toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length) return { lang: null, confident: false };
  let hi = 0;
  let ta = 0;
  for (const w of words) {
    if (HINGLISH_WORDS.has(w)) hi++;
    if (TANGLISH_WORDS.has(w)) ta++;
  }
  if (ta > hi && ta > 0) return { lang: 'tanglish', confident: ta >= 1 && words.length >= 1 };
  if (hi > ta && hi > 0) return { lang: 'hinglish', confident: hi >= 1 };
  if (ENGLISH_HINT.test(t) || words.length >= 3) return { lang: 'en', confident: words.length >= 2 };
  return { lang: null, confident: false };
}

/**
 * Decides the reply language after a customer message. We switch only on a
 * confident signal so a bare "ok" or "yes" doesn't flip a Hindi chat to English.
 * `allowed` is the brand's language list (G2); unsupported ones fall back sensibly.
 */
export function nextLanguage(current, text, allowed = LANGUAGES) {
  const { lang, confident } = detectLanguage(text);
  const chosen = lang && confident ? lang : current;
  return constrainLanguage(chosen, allowed);
}

export function constrainLanguage(lang, allowed = LANGUAGES) {
  if (allowed.includes(lang)) return lang;
  const fallbacks = { hinglish: ['hi', 'en'], hi: ['hinglish', 'en'], tanglish: ['ta', 'en'], ta: ['tanglish', 'en'], en: [] };
  for (const f of fallbacks[lang] || []) if (allowed.includes(f)) return f;
  return allowed.includes('en') ? 'en' : allowed[0];
}
