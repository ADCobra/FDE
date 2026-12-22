// Converts a TMS shipment plus its NDR event into the one shape the agent uses.
//
// The sandbox splits the data in two:
//   GET /v1/shipments/{awb}  -> status, address (current), payment, next_attempt, opted_out, timeline
//   GET /v1/ndr?awb=         -> ndr_id, reason_code, courier_remark, attempt_no, customer {name, phone, preferred_language}
// So the customer comes from the NDR event and the address from the shipment
// (it is the latest one, e.g. after an address fix).
const first = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');

export function normalizeShipment(raw = {}, ndrEvent = null) {
  const e = ndrEvent || {};
  const c = e.customer || raw.customer || {};
  const a = raw.address || e.address || {};
  return {
    awb: first(raw.awb, e.awb),
    brand: first(raw.brand, e.brand, 'default'),
    status: first(raw.status, 'NDR'),
    optedOut: raw.opted_out === true,
    paymentMode: String(first(raw.payment_mode, e.payment_mode, 'COD')).toUpperCase(),
    codAmount: Number(first(raw.cod_amount, e.cod_amount, 0)),
    items: e.items || [],
    customer: {
      name: first(c.name, 'Customer'),
      phone: first(c.phone),
      language: first(c.preferred_language),
    },
    address: {
      line1: first(a.line1, ''),
      landmark: first(a.landmark, ''),
      city: first(a.city, ''),
      pincode: String(first(a.pincode, '')),
    },
    ndr: {
      reasonCode: first(e.reason_code, raw.timeline?.find((t) => t.event === 'DELIVERY_FAILED')?.detail, 'UNKNOWN'),
      reasonText: first(e.courier_remark, ''),
      attempt: Number(first(e.attempt_no, 1)),
      eventId: first(e.ndr_id, null),
      attemptedAt: first(e.attempted_at, null),
    },
  };
}
