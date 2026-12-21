// Per-brand configuration (requirement G2): tone, allowed actions, languages.
// Stored in config/brands.json; unknown brands use the "default" block.
import fs from 'node:fs';

let cache = null;

export function loadBrands(file = 'config/brands.json') {
  cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cache;
}

export function brandConfig(brandId) {
  const all = cache || loadBrands();
  const base = all.default;
  const own = all[brandId] || {};
  return { id: brandId || 'default', ...base, ...own, display_name: own.display_name || brandId || base.display_name };
}

export function listBrands() {
  const all = cache || loadBrands();
  return Object.keys(all).filter((k) => !k.startsWith('_')).map((k) => brandConfig(k));
}
