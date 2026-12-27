// Weekly report for each seller (idea 9): parcels saved, money saved, the most
// common failure reasons and what customers thought of the chat.
// The scheduler writes one email per seller every Monday into data/outbox/ as an
// .eml file (opens in any mail app). Sending needs an email provider, which we
// don't have yet; the console can also show each report as a web page.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { brandConfig } from './brands.js';
import { istDate, addDays } from './util/time.js';

const REASON_WORDS = { unreachable: "Couldn't reach customer", later: 'Asked for a later day', address: 'Address problem', cod: 'Cash not ready', refused: 'Refused at the door', not_ordered: "Says they didn't order", other: 'Other' };

/**
 * The numbers for one seller over 7 days: the 7 full days before `now` (the Monday
 * email), or with upToNow the last 7 days including today (the console preview).
 */
export function weeklyReport(db, brand, { now = new Date(), upToNow = false } = {}) {
  const to = upToNow ? addDays(istDate(now), 1) : istDate(now); // end is not included
  const from = addDays(to, -7);
  const range = [`${from}T00:00:00+05:30`, `${to}T00:00:00+05:30`].map((d) => new Date(d).toISOString());
  const q = (sql) => db.raw.prepare(sql).all(brand, ...range);
  const one = (sql) => db.raw.prepare(sql).get(brand, ...range);
  const where = 'brand = ? AND created_at >= ? AND created_at < ?';
  const totals = one(`SELECT COUNT(*) AS contacted, SUM(status = 'resolved') AS rescued, SUM(status = 'rto_confirmed') AS returned,
    SUM(feedback = 'up') AS up, SUM(feedback = 'down') AS down FROM conversations WHERE ${where}`);
  const reasons = q(`SELECT reason, COUNT(*) AS n, SUM(status = 'resolved') AS rescued FROM conversations WHERE ${where} GROUP BY reason ORDER BY n DESC LIMIT 3`);
  const rescued = totals.rescued || 0;
  return {
    brand: brandConfig(brand).display_name,
    from, to: addDays(to, -1),
    contacted: totals.contacted || 0,
    rescued,
    returned: totals.returned || 0,
    rescued_pct: totals.contacted ? Math.round((rescued / totals.contacted) * 1000) / 10 : 0,
    saved_inr: rescued * config.rtoCostInr,
    feedback: { up: totals.up || 0, down: totals.down || 0 },
    top_reasons: reasons.map((r) => ({ reason: REASON_WORDS[r.reason] || r.reason, chats: r.n, rescued: r.rescued || 0 })),
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;

/** The report as a small, email-safe HTML page (inline styles, one column). */
export function reportHtml(r) {
  const rows = r.top_reasons.map((x) => `<tr><td style="padding:6px 0">${esc(x.reason)}</td><td style="text-align:right">${x.chats} chats, ${x.rescued} saved</td></tr>`).join('')
    || '<tr><td style="padding:6px 0;color:#777">No failed deliveries this week.</td></tr>';
  const votes = r.feedback.up + r.feedback.down;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.brand)}: weekly delivery report</title></head>
<body style="font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;color:#222;max-width:560px;margin:24px auto;padding:0 16px;line-height:1.5">
<p style="color:#777;margin:0">Dellivery · ${esc(r.from)} to ${esc(r.to)}</p>
<h1 style="font-size:22px;margin:4px 0 16px">${esc(r.brand)}: your week in failed deliveries</h1>
<p style="font-size:17px">We messaged <b>${r.contacted}</b> customers whose cash-on-delivery parcel couldn't be delivered, and saved <b>${r.rescued}</b> of them (${r.rescued_pct}%). That's about <b>${inr(r.saved_inr)}</b> in return shipping you didn't pay.</p>
<table style="width:100%;border-collapse:collapse;margin:8px 0 16px">
<tr><td style="padding:6px 0;border-bottom:1px solid #eee">Delivered on a new day, new address or paid online</td><td style="text-align:right;border-bottom:1px solid #eee"><b>${r.rescued}</b></td></tr>
<tr><td style="padding:6px 0;border-bottom:1px solid #eee">Sent back at the customer's request</td><td style="text-align:right;border-bottom:1px solid #eee">${r.returned}</td></tr>
<tr><td style="padding:6px 0">Customers who found the chat helpful</td><td style="text-align:right">${votes ? `${r.feedback.up} of ${votes}` : 'no answers yet'}</td></tr>
</table>
<h2 style="font-size:16px;margin:16px 0 4px">Most common reasons</h2>
<table style="width:100%;border-collapse:collapse">${rows}</table>
<p style="color:#777;font-size:13px;margin-top:24px">Return cost counted at ${inr(config.rtoCostInr)} per parcel. Reply to this email with any questions.</p>
</body></html>`;
}

/** Writes this week's email for every seller with chats into the outbox folder. Returns the files. */
export function writeWeeklyEmails(db, { now = new Date(), dir = config.outboxDir } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const brands = db.raw.prepare('SELECT DISTINCT brand FROM conversations WHERE brand IS NOT NULL').all().map((r) => r.brand);
  const files = [];
  for (const brand of brands) {
    const r = weeklyReport(db, brand, { now });
    if (!r.contacted) continue;
    const to = brandConfig(brand).report_email || 'seller-contact-not-set@example.com';
    const eml = [
      'From: Dellivery NDR desk <ndr-desk@dellivery.example>',
      `To: ${to}`,
      `Subject: ${r.brand}: ${r.rescued} deliveries saved this week (${r.from} to ${r.to})`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      reportHtml(r),
    ].join('\r\n');
    const file = path.join(dir, `weekly-${brand.replace(/[^\w-]+/g, '_')}-${r.to}.eml`);
    fs.writeFileSync(file, eml);
    files.push(file);
  }
  return files;
}
