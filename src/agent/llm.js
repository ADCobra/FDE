// LLM-assisted understanding (Claude via the official Anthropic SDK).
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
    language: { type: 'string', enum: ['en', 'hi', 'hinglish', 'ta', 'tanglish'] },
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

export const llmEnabled = () => Boolean(config.llm.apiKey) && process.env.LLM_DISABLED !== 'true';

export function costInr(model, usage) {
  const p = config.llm.prices[model] || config.llm.prices['claude-opus-5-5'];
  const usd = ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output) / 1_000_000;
  return usd * config.llm.usdToInr;
}

/**
 * @param maskedText customer message with PII masked
 * @param ctx { today, lastQuestion, reason, language }
 * @returns { result, usage } or null on any failure
 */
export async function understandWithLlm(maskedText, ctx) {
  if (!llmEnabled()) return null;
  const model = config.llm.model;
  try {
    const response = await getClient().messages.parse({
      model,
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { effort: 'low', format: jsonSchemaOutputFormat(SCHEMA) },
      messages: [{
        role: 'user',
        content: `TODAY: ${ctx.today}\nFailure reason: ${ctx.reason}\nAssistant's last question: ${ctx.lastQuestion || '(none)'}\nCustomer message: """${maskedText}"""`,
      }],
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

/** Merges LLM output into the rule-based result. Rules win on deterministic fields. */
export function mergeUnderstanding(rules, llm, today) {
  if (!llm) return rules;
  const u = { ...rules, source: 'llm+rules' };
  const validDate = typeof llm.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(llm.date) && llm.date >= today;
  if (llm.intent && llm.intent !== 'unclear') {
    // Keep the rules' intent when it came from a hard signal (menu number, address with pincode).
    const hardRule = rules.intent && (rules.addressText || /^\s*[1-4]\s*$/.test(rules.rawText || ''));
    if (!hardRule) u.intent = llm.intent;
  }
  u.date = rules.date || (validDate ? llm.date : null);
  u.slot = rules.slot || llm.slot || null;
  u.landmark = rules.landmark || llm.landmark || null;
  u.abusive = rules.abusive || llm.is_abusive;
  u.asksMoney = rules.asksMoney || llm.asks_refund_or_discount;
  u.wantsHuman = rules.wantsHuman || llm.wants_human || llm.intent === 'human';
  u.llmLanguage = llm.language;
  return u;
}
