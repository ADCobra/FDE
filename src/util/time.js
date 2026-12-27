// Date helpers. Delivery dates are calendar days in India (IST, UTC+5:30),
// stored as 'YYYY-MM-DD' strings.
const IST_OFFSET_MS = 330 * 60 * 1000;

/** 'YYYY-MM-DD' for `date` (default now) in IST, plus `addDays`. */
export function istDate(date = new Date(), addDays = 0) {
  const d = new Date(date.getTime() + IST_OFFSET_MS + addDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

/** 0 = Sunday ... 6 = Saturday for an ISO date. */
export const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();

const LOCALES = { en: 'en-IN', hinglish: 'en-IN', tanglish: 'en-IN', hi: 'hi-IN', ta: 'ta-IN', bn: 'bn-IN', te: 'te-IN', mr: 'mr-IN', kn: 'kn-IN' };

/** Human date in the customer's language, e.g. "Tue, 22 Dec" / "मंगलवार, 22 दिस॰". */
export function formatDate(iso, lang = 'en') {
  return new Intl.DateTimeFormat(LOCALES[lang] || 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${iso}T00:00:00Z`));
}

/** Hour of the day (0-23) in IST. */
export const istHour = (date = new Date()) => new Date(date.getTime() + IST_OFFSET_MS).getUTCHours();

/** True when `date` falls in quiet hours ({ start, end } in IST hours, may wrap past midnight). */
export function inQuietHours(date, hours) {
  if (!hours) return false;
  const h = istHour(date);
  return hours.start > hours.end ? h >= hours.start || h < hours.end : h >= hours.start && h < hours.end;
}

/** The next moment quiet hours end (hour `end`, IST), as a Date. */
export function quietHoursEnd(date, hours) {
  const today = istDate(date);
  const atEnd = (iso) => new Date(Date.parse(`${iso}T${String(hours.end).padStart(2, '0')}:00:00+05:30`));
  const t = atEnd(today);
  return t > date ? t : atEnd(addDays(today, 1));
}
