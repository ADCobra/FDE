// One-time helper: translates every English reply template into Bengali, Telugu,
// Marathi and Kannada with Gemini, and writes src/agent/templates-indic.js.
// The app never translates at run time: the file this writes is reviewed and committed,
// so customers always get the same, fixed wording.
//
//   node scripts/translate-templates.js            (needs GEMINI_API_KEY in .env)
import fs from 'node:fs';
import { TEMPLATES, SLOT_NAMES } from '../src/agent/templates.js';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const key = process.env.GEMINI_API_KEY;
if (!key) throw new Error('Set GEMINI_API_KEY in .env');
const model = process.env.TRANSLATE_MODEL || 'gemini-3.5-flash';
const LANGS = { bn: 'Bengali', te: 'Telugu', mr: 'Marathi', kn: 'Kannada' };

// Everything to translate, as { id: english text }.
const source = {};
for (const [k, v] of Object.entries(TEMPLATES)) source[`t.${k}`] = v.en;
for (const [k, v] of Object.entries(SLOT_NAMES)) source[`s.${k}`] = v.en;

async function translate(lang) {
  const prompt = `Translate these WhatsApp messages from an Indian delivery company's assistant into ${LANGS[lang]}, written in ${LANGS[lang]} script.
Rules:
- Natural, polite, everyday ${LANGS[lang]} that a customer in a small town would understand. Short sentences.
- Keep every {placeholder} exactly as it is, in English, with the braces. Do not translate or drop any.
- Keep numbers, ₹, emojis, "AWB", URLs, "1", "2", "3", "4", "YES", "STOP" and line breaks as they are.
- Keep brand words like "COD" if a local word would confuse; "cash on delivery" may be translated.
- Return JSON: an object with the same keys and the translated strings.

${JSON.stringify(source, null, 1)}`;
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || res.status);
  const out = JSON.parse(data.candidates[0].content.parts.map((p) => p.text || '').join(''));
  // Check: same keys, same placeholders.
  const problems = [];
  for (const [id, en] of Object.entries(source)) {
    if (typeof out[id] !== 'string' || !out[id].trim()) { problems.push(`${id}: missing`); continue; }
    const want = (en.match(/\{\w+\}/g) || []).sort().join();
    const got = (out[id].match(/\{\w+\}/g) || []).sort().join();
    if (want !== got) problems.push(`${id}: placeholders ${got} vs ${want}`);
  }
  return { out, problems };
}

const result = {};
for (const lang of Object.keys(LANGS)) {
  let tries = 0;
  for (;;) {
    const { out, problems } = await translate(lang);
    if (!problems.length) { result[lang] = out; console.log(`${LANGS[lang]}: ok`); break; }
    console.log(`${LANGS[lang]}: ${problems.length} problems, retrying`, problems.slice(0, 5));
    if (++tries >= 3) throw new Error(`could not translate ${lang}`);
  }
}

// Write the file: { templateKey: { bn, te, mr, kn } } and the slot names.
const templates = {};
const slots = {};
for (const [lang, out] of Object.entries(result)) {
  for (const [id, text] of Object.entries(out)) {
    const [kind, k] = [id.slice(0, 1), id.slice(2)];
    const target = kind === 't' ? templates : slots;
    (target[k] ||= {})[lang] = text;
  }
}
const file = `// Bengali (bn), Telugu (te), Marathi (mr) and Kannada (kn) wording for every reply.
// Made by scripts/translate-templates.js (Gemini), then checked: every {placeholder}
// is kept. Fixed text, so the same message always reads the same way.
// To change a line, edit it here; to redo everything, run the script again.

export const INDIC_TEMPLATES = ${JSON.stringify(templates, null, 2)};

export const INDIC_SLOT_NAMES = ${JSON.stringify(slots, null, 2)};
`;
fs.writeFileSync('src/agent/templates-indic.js', file);
console.log('wrote src/agent/templates-indic.js');
