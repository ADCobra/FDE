// Central configuration. Every tunable value is read from the environment here,
// so the rest of the code never touches process.env directly.
import fs from 'node:fs';

// Node 22+ can load a .env file without extra packages.
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const env = process.env;
const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

const port = num(env.PORT, 3000);

export const config = {
  port,
  publicUrl: env.PUBLIC_URL || `http://localhost:${port}`,
  dbPath: env.DB_PATH || 'data/app.db',

  tms: {
    baseUrl: (env.TMS_BASE_URL || 'http://localhost:4010').replace(/\/$/, ''),
    apiKey: env.TMS_API_KEY || '',
    rateLimitPerMin: num(env.TMS_RATE_LIMIT_PER_MIN, 30),
    maxRetries: num(env.TMS_MAX_RETRIES, 6),
    timeoutMs: num(env.TMS_TIMEOUT_MS, 10_000),
    pollIntervalMs: num(env.TMS_POLL_INTERVAL_MS, 60_000),
  },

  // The automated contest tests call /api/eval/*. They are off unless this flag is set.
  evalHooksEnabled: env.ENABLE_EVAL_HOOKS === 'true',

  llm: {
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.LLM_MODEL || 'claude-opus-5-5',
    // USD per million tokens, used for the ₹ cost-per-rescue metric.
    prices: {
      'claude-opus-5-5': { input: 4, output: 20 },
      'claude-sonnet-5-5': { input: 2, output: 10 },
      'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    },
    usdToInr: num(env.USD_TO_INR, 85),
  },

  followUp: {
    reminderAfterMs: num(env.REMINDER_AFTER_MS, 2 * 60 * 60 * 1000),
    voiceAfterMs: num(env.VOICE_AFTER_MS, 60 * 60 * 1000),
    giveUpAfterMs: num(env.GIVE_UP_AFTER_MS, 24 * 60 * 60 * 1000),
    tickMs: num(env.SCHEDULER_TICK_MS, 15_000),
  },

  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    fromNumber: env.TWILIO_FROM_NUMBER || '',
  },

  // Business numbers used in metrics.
  rtoCostInr: num(env.RTO_COST_INR, 175),
};
