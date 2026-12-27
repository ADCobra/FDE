// A/B test of the first message's wording (idea 7: "keep the one that saves more parcels").
//   A = the plain opening
//   B = the same opening plus one line: "Please reply soon, so we can deliver it before
//       it's sent back to the seller." (a gentle nudge)
// Until both versions have been sent MIN_PER_VARIANT times, customers are split 50/50
// (by AWB, so the same shipment always gets the same version). After that, most new
// chats get the version that rescues more parcels, and a few (EXPLORE) still get the
// other one, so the test keeps checking that the winner is still the winner.
import crypto from 'node:crypto';
import { config } from '../config.js';

export const VARIANTS = ['A', 'B'];

/** Rescue numbers per variant, for the console and for picking the winner. */
export function variantStats(db) {
  const rows = db.raw.prepare(`SELECT variant, COUNT(*) AS contacted, SUM(status = 'resolved') AS rescued
    FROM conversations WHERE variant IS NOT NULL GROUP BY variant`).all();
  const stats = VARIANTS.map((v) => {
    const r = rows.find((x) => x.variant === v) || { contacted: 0, rescued: 0 };
    return { variant: v, contacted: r.contacted, rescued: r.rescued || 0, rescued_pct: r.contacted ? Math.round(((r.rescued || 0) / r.contacted) * 1000) / 10 : 0 };
  });
  const enough = stats.every((s) => s.contacted >= config.abTest.minPerVariant);
  const [a, b] = stats;
  const winner = enough && a.rescued_pct !== b.rescued_pct ? (a.rescued_pct > b.rescued_pct ? 'A' : 'B') : null;
  return { variants: stats, min_per_variant: config.abTest.minPerVariant, decided: Boolean(winner), winner };
}

/** Which opening a new chat gets. */
export function pickVariant(db, awb, random = Math.random) {
  if (!config.abTest.enabled) return 'A';
  const { winner } = variantStats(db);
  if (winner) return random() < config.abTest.explore ? VARIANTS.find((v) => v !== winner) : winner;
  const firstByte = crypto.createHash('sha256').update(String(awb)).digest()[0];
  return firstByte % 2 === 0 ? 'A' : 'B';
}
