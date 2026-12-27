// Pincode checks (bonus): format, region sanity, and serviceability.
// Serviceability asks the TMS first (GET /v1/pincodes/{pin}); only if the TMS
// is down after retries is a local list of non-serviceable prefixes used.
import { log } from '../util/log.js';

// Remote areas Dellivery's couriers don't cover in this pilot (assumption,
// configurable): Andamans, Ladakh, parts of the North-East.
const LOCAL_UNSERVICEABLE = ['744', '194', '737', '791', '795', '796', '797', '798'];

// First digit of an Indian pincode = postal zone.
const ZONES = { 1: 'North (Delhi, HR, PB, HP, J&K)', 2: 'North (UP, UK)', 3: 'West (RJ, GJ)', 4: 'West (MH, MP, CG, GA)', 5: 'South (AP, TS, KA)', 6: 'South (TN, KL)', 7: 'East (WB, OD, NE)', 8: 'East (BR, JH)' };

export const isValidPincode = (pin) => /^[1-8]\d{5}$/.test(String(pin || ''));
export const pincodeZone = (pin) => ZONES[String(pin)[0]] || null;

/** Quick check without calling the TMS: 'ok' | 'unserviceable' | 'invalid'. */
export function localPincodeStatus(pin) {
  if (!isValidPincode(pin)) return 'invalid';
  return LOCAL_UNSERVICEABLE.some((p) => String(pin).startsWith(p)) ? 'unserviceable' : 'ok';
}

// Where couriers go is the same for every API key and changes rarely, so the TMS's answer
// for a pincode is kept for 6 hours: one call fewer against the 30-a-minute limit.
const CACHE_MS = 6 * 60 * 60 * 1000;
const cache = new Map(); // "<TMS address> <pincode>" -> { status, at }

/** Returns 'ok' | 'unserviceable' | 'invalid'. */
export async function checkPincode(pin, tms) {
  if (!isValidPincode(pin)) return 'invalid';
  if (tms) {
    const key = `${tms.baseUrl} ${pin}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.status;
    try {
      const res = await tms.checkPincode(pin); // { pincode, valid, serviceable }
      let status = null;
      if (res?.valid === false) status = 'invalid';
      else if (res && typeof res.serviceable === 'boolean') status = res.serviceable ? 'ok' : 'unserviceable';
      if (status) { cache.set(key, { status, at: Date.now() }); return status; }
    } catch (err) {
      log.warn('pincode check via TMS failed, using local list', { error: err.message });
    }
  }
  return LOCAL_UNSERVICEABLE.some((p) => String(pin).startsWith(p)) ? 'unserviceable' : 'ok';
}
