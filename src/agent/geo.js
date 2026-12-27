// Checks a customer's shared map pin against their pincode (idea 2).
// The TMS can't turn a pincode into a place, so we keep the rough centre of each
// pincode area the pilot covers (first 3 digits = the sorting district). If the pin
// is more than MAX_KM from that centre, we ask the customer to check the address.
// For pincodes outside this table we can't check, and we just pass the pin on.
export const MAX_KM = 35;

const AREA_CENTRES = {
  400: { city: 'Mumbai', lat: 19.076, lng: 72.8777 },
  110: { city: 'Delhi', lat: 28.6139, lng: 77.209 },
  560: { city: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
  302: { city: 'Jaipur', lat: 26.9124, lng: 75.7873 },
  411: { city: 'Pune', lat: 18.5204, lng: 73.8567 },
  641: { city: 'Coimbatore', lat: 11.0168, lng: 76.9558 },
  226: { city: 'Lucknow', lat: 26.8467, lng: 80.9462 },
  500: { city: 'Hyderabad', lat: 17.385, lng: 78.4867 },
  600: { city: 'Chennai', lat: 13.0827, lng: 80.2707 },
  800: { city: 'Patna', lat: 25.5941, lng: 85.1376 },
};

/** Straight-line distance in km between two points (haversine formula). */
export function distanceKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const validLatLng = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
export const mapLink = ({ lat, lng }) => `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;

/** Returns { result: 'ok' | 'far' | 'unknown', km, city }. */
export function checkPinAgainstPincode(pin, pincode) {
  const centre = AREA_CENTRES[String(pincode || '').slice(0, 3)];
  if (!centre) return { result: 'unknown', km: null, city: null };
  const km = Math.round(distanceKm(pin, centre));
  return { result: km <= MAX_KM ? 'ok' : 'far', km, city: centre.city };
}
