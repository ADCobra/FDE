// Structured JSON logger. Every line passes through maskPii, so phone numbers,
// emails, pincodes and house numbers never reach the logs even by accident.
import { maskPii } from '../agent/safety.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const threshold = () => LEVELS[process.env.LOG_LEVEL || (process.env.NODE_ENV === 'test' ? 'silent' : 'info')] ?? 20;

function write(level, msg, data = {}) {
  if (LEVELS[level] < threshold()) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...data });
  (level === 'error' ? console.error : console.log)(maskPii(line));
}

export const log = {
  debug: (msg, data) => write('debug', msg, data),
  info: (msg, data) => write('info', msg, data),
  warn: (msg, data) => write('warn', msg, data),
  error: (msg, data) => write('error', msg, data),
};
