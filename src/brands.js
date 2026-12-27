// Per-brand configuration (requirement G2): tone, allowed actions, languages.
// Stored in config/brands.json; unknown brands use the "default" block.
import fs from 'node:fs';

let cache = null;
// Changes a seller made in the console (brand voice: bot name, tone, sign-off).
// They are stored in the database and win over config/brands.json.
let overrides = {};
export const BRAND_VOICE_FIELDS = ['bot_name', 'tone', 'sign_off'];
export function setBrandOverrides(map) { overrides = map || {}; }
export function getBrandOverrides() { return overrides; }

export function loadBrands(file = 'config/brands.json') {
  cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cache;
}

export function brandConfig(brandId) {
  const all = cache || loadBrands();
  const base = all.default;
  const own = { ...(all[brandId] || {}), ...(overrides[brandId] || {}) };
  return { id: brandId || 'default', ...base, ...own, display_name: own.display_name || brandId || base.display_name };
}

export function listBrands() {
  const all = cache || loadBrands();
  return Object.keys(all).filter((k) => !k.startsWith('_')).map((k) => brandConfig(k));
}
