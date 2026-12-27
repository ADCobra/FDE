// LLM-assisted understanding. Two providers, same JSON schema:
//   - Google Gemini (REST generateContent with a JSON response schema)
//   - Anthropic Claude (official SDK, structured outputs)
//
// The LLM only EXTRACTS structure from the customer's message (intent, date,
// slot, flags). It never writes the reply and never decides what to do: the
// policy (policy.js) does that deterministically. The text it sees is already
// PII-masked (safety.maskPii). If no API key is set, or the call fails or is
// refused, the caller falls back to the rule-based NLU.
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { config } from '../config.js';
import { log } from '../util/log.js';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'date', 'slot', 'address_mentioned', 'landmark', 'is_abusive', 'asks_refund_or_discount', 'wants_human', 'language'],
  properties: {
    intent: {
      type: 'string',
      enum: ['reschedule', 'update_address', 'prepaid', 'cancel', 'not_ordered', 'ordered', 'yes', 'no', 'human', 'greeting', 'off_topic', 'money_question', 'unclear'],
    },
    date: { type: ['string', 'null'], description: 'Requested delivery date as YYYY-MM-DD, or null' },
    slot: { type: ['string', 'null'], enum: ['MORNING', 'AFTERNOON', 'EVENING', 'ANY', null] },
    address_mentioned: { type: 'boolean' },
    landmark: { type: ['string', 'null'] },
    is_abusive: { type: 'boolean' },
    asks_refund_or_discount: { type: 'boolean' },
    wants_human: { type: 'boolean' },
    language: { type: 'string', enum: ['en', 'hi', 'hinglish', 'ta', 'tanglish', 'bn', 'te', 'mr', 'kn'] },
  },
};

const SYSTEM = `You read one WhatsApp message from an Indian e-commerce customer whose cash-on-delivery parcel could not be delivered. Extract what they want as JSON.

The customer may write in English, Hindi (Devanagari), Hinglish (Hindi in Latin letters), Tamil (Tamil script) or Tanglish (Tamil in Latin letters). Personal details are masked as <PHONE>, <PINCODE>, <HOUSE_NO>, <NAME>, <EMAIL>.

intent:
- reschedule: wants delivery on another day/time, or says when to come
- update_address: gives or wants to correct the address
- prepaid: wants to pay online/UPI/card instead of cash
- cancel: does not want the parcel / refuse / return it
- not_ordered: says they never placed this order
- ordered: confirms they did place the order
- yes / no: a plain answer to the assistant's last question
- human: asks for a person / agent / call
- money_question: asks about refund, discount, cashback, compensation
- greeting, off_topic, unclear
Use the assistant's last question to interpret short answers. "kal" in Hindi means tomorrow here.
date: resolve relative days ("tomorrow", "kal", "parso", "naalai", weekdays) against TODAY. null if no day is mentioned.
slot: MORNING (before 12), AFTERNOON (12-4pm), EVENING (after 4pm), ANY, or null.
landmark: a nearby place they mention ("near SBI ATM"), else null.`;

let client = null;
const getClient = () => (client ||= new Anthropic({ apiKey: config.llm.apiKey }));

/** Which provider to use: 'gemini' | 'anthropic' | null (rules only). */
export function llmProvider() {
  if (process.env.LLM_DISABLED === 'true') return null;
  const { provider, geminiApiKey, apiKey } = config.llm;
  if (provider === 'gemini') return geminiApiKey ? 'gemini' : null;
  if (provider === 'anthropic') return apiKey ? 'anthropic' : null;
  if (geminiApiKey) return 'gemini';
  return apiKey ? 'anthropic' : null;
}
export const llmEnabled = () => llmProvider() !== null;
export const llmModelName = () => (llmProvider() === 'gemini' ? config.llm.geminiModel : config.llm.model);

export function costInr(model, usage) {
  const p = config.llm.prices[model] || (String(model).startsWith('gemini') ? config.llm.prices.gemini : config.llm.prices['claude-opus-5-5']);
  const usd = ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output) / 1_000_000;
  return usd * config.llm.usdToInr;
}

/**
 * @param maskedText customer message with PII masked
 * @param ctx { today, lastQuestion, reason, language }
 * @returns { result, usage } or null on any failure
 */
export async function understandWithLlm(maskedText, ctx) {
  const provider = llmProvider();
  if (!provider) return null;
  const prompt = `TODAY: ${ctx.today}\nFailure reason: ${ctx.reason}\nAssistant's last question: ${ctx.lastQuestion || '(none)'}\nCustomer message: """${maskedText}"""`;
  return provider === 'gemini' ? understandWithGemini(prompt) : understandWithClaude(prompt);
}

async function understandWithClaude(prompt) {
  const model = config.llm.model;
  try {
    const response = await getClient().messages.parse({
      model,
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { effort: 'low', format: jsonSchemaOutputFormat(SCHEMA) },
      messages: [{ role: 'user', content: prompt }],
    });
    const usage = { input_tokens: response.usage?.input_tokens || 0, output_tokens: response.usage?.output_tokens || 0 };
    if (response.stop_reason === 'refusal' || !response.parsed_output) {
      log.warn('llm gave no usable output', { stop_reason: response.stop_reason });
      return { result: null, usage, model };
    }
    return { result: response.parsed_output, usage, model };
  } catch (err) {
    log.warn('llm call failed, using rules', { error: err.message });
    return null;
  }
}

// Gemini via its REST API (no extra dependency). The response is constrained to
// SCHEMA with responseMimeType + responseJsonSchema, then validated again here.
// ---------- which Gemini model to ask ----------
// A free key gets a daily allowance per model (500 requests a day for flash-lite). When a model
// answers 429 "allowance used up", we leave it alone until Google says it resets and ask the
// next one in GEMINI_FALLBACK_MODELS. If every model is out or busy, the rules carry on alone.
const restingUntil = new Map(); // model -> time (ms) when we may ask it again
export function geminiModels(now = Date.now()) {
  return [config.llm.geminiModel, ...config.llm.geminiFallbackModels].filter((m, i, all) => all.indexOf(m) === i && !(restingUntil.get(m) > now));
}
/** Rests a model for as long as Google's RetryInfo says (an hour if it doesn't say, at most a day). */
function rest(model, data) {
  const info = (data?.error?.details || []).find((d) => String(d['@type']).includes('RetryInfo'));
  const secs = Math.min(parseFloat(info?.retryDelay) || 3600, 86400);
  restingUntil.set(model, Date.now() + secs * 1000);
  log.warn('gemini model out of allowance, using the next one', { model, retry_in_s: Math.round(secs) });
}
const geminiUrl = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

async function understandWithGemini(prompt, fetchImpl = globalThis.fetch) {
  const started = Date.now();
  for (const model of geminiModels()) {
    // One quick retry when a model is busy for a moment (503 "high demand").
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (Date.now() - started > 9_000) return null; // the customer is waiting: let the rules answer
      const out = await geminiOnce(geminiUrl(model), model, prompt, fetchImpl);
      if (out === 'next') break;
      if (out !== 'retry') return out;
      if (attempt === 1) await new Promise((r) => setTimeout(r, 800));
    }
  }
  return null;
}

async function geminiOnce(url, model, prompt, fetchImpl) {
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiApiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: SCHEMA,
          // Extraction is easy: keep thinking low for speed and cost (Gemini 3+ only).
          ...(/^gemini-[3-9]/.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
        },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = await res.json();
    if (res.status === 429) { rest(model, data); return 'next'; }
    if (res.status === 503) { log.warn('gemini busy', { model, status: res.status }); return 'retry'; }
    if (!res.ok) throw new Error(data?.error?.message || `gemini ${res.status}`);
    const usage = { input_tokens: data.usageMetadata?.promptTokenCount || 0, output_tokens: (data.usageMetadata?.candidatesTokenCount || 0) + (data.usageMetadata?.thoughtsTokenCount || 0) };
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    const result = validate(parseJson(text));
    if (!result) log.warn('gemini gave no usable output', { finishReason: data.candidates?.[0]?.finishReason });
    return { result, usage, model };
  } catch (err) {
    log.warn('gemini call failed, using rules', { error: err.message });
    return null;
  }
}

const parseJson = (text) => { try { return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { return null; } };

// Keeps only values the schema allows, so a sloppy reply can't confuse the policy.
function validate(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const intents = SCHEMA.properties.intent.enum;
  if (!intents.includes(obj.intent)) return null;
  return {
    intent: obj.intent,
    date: typeof obj.date === 'string' ? obj.date : null,
    slot: ['MORNING', 'AFTERNOON', 'EVENING', 'ANY'].includes(obj.slot) ? obj.slot : null,
    address_mentioned: Boolean(obj.address_mentioned),
    landmark: typeof obj.landmark === 'string' && obj.landmark.trim() ? obj.landmark.trim() : null,
    is_abusive: Boolean(obj.is_abusive),
    asks_refund_or_discount: Boolean(obj.asks_refund_or_discount),
    wants_human: Boolean(obj.wants_human),
    language: SCHEMA.properties.language.enum.includes(obj.language) ? obj.language : null,
  };
}
export { validate as validateLlmOutput };

/** Merges LLM output into the rule-based result. Rules win on deterministic fields. */
export function mergeUnderstanding(rules, llm, today) {
  if (!llm) return rules;
  const u = { ...rules, source: 'llm+rules' };
  const validDate = typeof llm.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(llm.date) && llm.date >= today;
  if (llm.intent && llm.intent !== 'unclear') {
    // Keep the rules' intent when it came from a hard signal (menu number, address with pincode).
    // Also keep a clear yes/no from the rules: "haan" to a confirmation question must stay a yes,
    // even if the LLM reads it as "reschedule" because the question was about a date.
    const hardRule = rules.intent && (rules.addressText || /^\s*[1-4]\s*$/.test(rules.rawText || '') || ['yes', 'no'].includes(rules.intent));
    if (!hardRule) u.intent = llm.intent;
  }
  // A plain yes/no carries no new details. The LLM tends to copy the date from the question
  // it was shown ("Confirm Tue 22 Dec?"), which the policy would read as a change request.
  const plainAnswer = ['yes', 'no'].includes(u.intent);
  u.date = rules.date || (validDate && !plainAnswer ? llm.date : null);
  u.slot = rules.slot || (plainAnswer ? null : llm.slot) || null;
  u.landmark = rules.landmark || (plainAnswer ? null : llm.landmark) || null;
  // A "landmark" the AI copied out of the address itself ("Lake View, Kothrud") is not one.
  if (!rules.landmark && u.landmark && rules.addressText && rules.addressText.toLowerCase().includes(String(u.landmark).toLowerCase())) u.landmark = null;
  u.abusive = rules.abusive || llm.is_abusive;
  u.asksMoney = rules.asksMoney || llm.asks_refund_or_discount;
  u.wantsHuman = rules.wantsHuman || llm.wants_human || llm.intent === 'human';
  u.llmLanguage = llm.language;
  return u;
}

// ---------- voice notes (idea 1) ----------
// Gemini can listen to audio. We ask for a word-for-word transcript in the language and
// script the customer spoke, then treat it like a typed message (same rules, same policy).
// Returns { text, usage, model } or null. Needs GEMINI_API_KEY.
export async function transcribeAudio({ audio, mime = 'audio/wav' }, fetchImpl = globalThis.fetch) {
  if (llmProvider() !== 'gemini') return null;
  for (const model of geminiModels()) {
    const out = await transcribeOnce(model, audio, mime, fetchImpl);
    if (out !== 'next') return out;
  }
  return null;
}

async function transcribeOnce(model, audio, mime, fetchImpl) {
  try {
    const res = await fetchImpl(geminiUrl(model), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.llm.geminiApiKey },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: 'This is a WhatsApp voice note from an Indian customer about a parcel delivery. Write down exactly what they say, in the language and script they speak (Hindi and Marathi in Devanagari, Tamil, Bengali, Telugu and Kannada in their own scripts, Hinglish in Latin letters, and so on). Output only the words. If there is no clear speech, output nothing.' },
            { inline_data: { mime_type: mime, data: audio } },
          ],
        }],
        ...(/^gemini-[3-9]/.test(model) ? { generationConfig: { thinkingConfig: { thinkingLevel: 'low' } } } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json();
    if (res.status === 429) { rest(model, data); return 'next'; }
    if (res.status === 503) return 'next'; // busy: try the next model
    if (!res.ok) throw new Error(data?.error?.message || `gemini ${res.status}`);
    const usage = { input_tokens: data.usageMetadata?.promptTokenCount || 0, output_tokens: (data.usageMetadata?.candidatesTokenCount || 0) + (data.usageMetadata?.thoughtsTokenCount || 0) };
    const text = (data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '').trim().slice(0, 1000);
    return { text, usage, model };
  } catch (err) {
    log.warn('voice note transcription failed', { error: err.message });
    return null;
  }
}
