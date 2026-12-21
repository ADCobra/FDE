// Converts a TMS shipment (and optional NDR event) into the one shape the
// agent uses. It accepts a few common field names so small differences in the
// real sandbox's JSON don't break the agent.
const first = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');

export function normalizeShipment(raw = {}, ndrEvent = null) {
  const c = raw.customer || raw.consignee || raw.receiver || {};
  const a = raw.address || raw.delivery_address || c.address || raw.shipping_address || {};
  const n = raw.ndr || raw.latest_ndr || raw.last_ndr || {};
  const e = ndrEvent || {};
  return {
    awb: first(raw.awb, raw.awb_number, raw.tracking_number, e.awb),
    orderId: first(raw.order_id, raw.orderId, raw.order_number),
    brand: first(raw.brand, raw.brand_id, raw.merchant, raw.seller, 'default'),
    status: first(raw.status, raw.shipment_status),
    paymentMode: String(first(raw.payment_mode, raw.payment_type, raw.paymentMode, 'COD')).toUpperCase(),
    codAmount: Number(first(raw.cod_amount, raw.amount, raw.cod_value, raw.order_value, 0)),
    customer: {
      name: first(c.name, raw.customer_name, raw.consignee_name, 'Customer'),
      phone: first(c.phone, c.mobile, raw.customer_phone, raw.phone),
      language: first(c.preferred_language, c.language, raw.language),
    },
    address: {
      line1: first(a.line1, a.address_line1, a.street, typeof a === 'string' ? a : undefined, ''),
      landmark: first(a.landmark, ''),
      city: first(a.city, ''),
      state: first(a.state, ''),
      pincode: String(first(a.pincode, a.pin, a.zip, a.postal_code, '')),
    },
    ndr: {
      reasonCode: first(e.reason_code, n.reason_code, n.code, raw.ndr_reason, raw.failure_reason, 'UNKNOWN'),
      reasonText: first(e.reason_text, e.reason, n.reason_text, n.reason, raw.ndr_remarks, ''),
      attempt: Number(first(e.attempt_number, n.attempt_number, n.attempt, raw.attempt_count, 1)),
      eventId: first(e.event_id, e.id, null),
    },
  };
}
