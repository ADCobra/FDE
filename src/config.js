// Central configuration. Every tunable value is read from the environment here,
// so the rest of the code never touches process.env directly.
import fs from 'node:fs';

// Node 22+ can load a .env file without extra packages.
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const env = process.env;
const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

const port = num(env.PORT, 3000);

/** "21-9" -> { start: 21, end: 9 }; "off" -> null. */
function parseHours(value) {
  const m = String(value).match(/^(\d{1,2})-(\d{1,2})$/);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
}

export const config = {
  port,
  publicUrl: env.PUBLIC_URL || `http://localhost:${port}`,
  dbPath: env.DB_PATH || 'data/app.db',

  tms: {
    // The hosted sandbox by default; `npm run dev:mock` points this at the local mock.
    baseUrl: (env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
    apiKey: env.TMS_API_KEY || '',
    rateLimitPerMin: num(env.TMS_RATE_LIMIT_PER_MIN, 30),
    maxRetries: num(env.TMS_MAX_RETRIES, 6),
    timeoutMs: num(env.TMS_TIMEOUT_MS, 10_000),
    pollIntervalMs: num(env.TMS_POLL_INTERVAL_MS, 60_000),
  },

  // The automated contest tests call /api/eval/*. They are off unless this flag is set.
  evalHooksEnabled: env.ENABLE_EVAL_HOOKS === 'true',

  llm: {
    // Provider: 'gemini', 'anthropic', or 'auto' (Gemini if GEMINI_API_KEY is set, else Anthropic).
    provider: env.LLM_PROVIDER || 'auto',
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.LLM_MODEL || 'claude-opus-5-5',
    geminiApiKey: env.GEMINI_API_KEY || '',
    geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    // Asked in order when the main model is out of its daily free allowance or busy.
    geminiFallbackModels: (env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.1-flash-lite').split(',').map((m) => m.trim()).filter(Boolean),
    // USD per million tokens, used for the ₹ cost-per-rescue metric.
    prices: {
      'claude-opus-5-5': { input: 4, output: 20 },
      'claude-sonnet-5-5': { input: 2, output: 10 },
      'claude-haiku-5-5': { input: 0.1, output: 0.5 },
      // Gemini price is an estimate; set GEMINI_PRICE_IN / GEMINI_PRICE_OUT (USD per 1M tokens) from Google's pricing page.
      gemini: { input: num(env.GEMINI_PRICE_IN, 0.1), output: num(env.GEMINI_PRICE_OUT, 0.4) },
    },
    usdToInr: num(env.USD_TO_INR, 85),
  },

  followUp: {
    reminderAfterMs: num(env.REMINDER_AFTER_MS, 2 * 60 * 60 * 1000),
    voiceAfterMs: num(env.VOICE_AFTER_MS, 30 * 60 * 1000),
    handoffAfterMs: num(env.HANDOFF_AFTER_MS, 60 * 60 * 1000),
    tickMs: num(env.SCHEDULER_TICK_MS, 15_000),
  },

  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    fromNumber: env.TWILIO_FROM_NUMBER || '',
    // Trial accounts can only call verified numbers, and the demo customers are
    // fake, so every demo call goes to this number instead of the customer's.
    demoTo: env.TWILIO_DEMO_TO || '',
  },

  // A/B test of the opening message (src/agent/experiments.js).
  abTest: {
    enabled: env.AB_TEST !== 'off',
    minPerVariant: num(env.AB_MIN_PER_VARIANT, 30),
    explore: num(env.AB_EXPLORE, 0.1),
  },

  // Quiet hours (IST): chats we start ourselves wait until morning instead of
  // pinging customers late at night. "22-8" = 10 PM to 8 AM. "off" turns it off.
  // Kept short because the brief wants customers reached within 30 minutes.
  quietHours: parseHours(env.QUIET_HOURS ?? '22-8'),
  // Morning reminder on the booked delivery day is sent from this hour (IST).
  dayReminderHour: num(env.DAY_REMINDER_HOUR, 8),

  // Ops console login. Empty = no login (tests). server.js makes one up if it's not set.
  ops: { password: env.OPS_PASSWORD || '' },

  // Customer photos (doorstep) and weekly report emails are saved here.
  uploadDir: env.UPLOAD_DIR || 'data/uploads',
  outboxDir: env.OUTBOX_DIR || 'data/outbox',

  // Business numbers used in metrics.
  rtoCostInr: num(env.RTO_COST_INR, 175),
  // Channel costs for the ₹-per-rescue figure. WhatsApp: Meta's India utility-template
  // rate, ₹0.115 + 18% GST (from 1 Oct 2026). Replies inside the customer's 24h
  // window are free-form service messages and cost nothing. Voice: an estimate.
  channelCost: {
    waTemplateInr: num(env.WA_TEMPLATE_INR, 0.136),
    voiceCallInr: num(env.VOICE_CALL_INR, 2),
  },
};
