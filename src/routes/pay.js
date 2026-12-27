// Test pay-now link (idea 5). The chat sends {PUBLIC_URL}/pay/{awb}; that page shows
// the amount and a "Pay (test)" button which calls POST /api/pay/{awb}. Nothing is
// charged: there is no payment provider yet. The chat then says the payment arrived.
// With a real provider, its webhook would call markPaid() instead of this button.
import express from 'express';
import { brandConfig } from '../brands.js';

export function payRoutes({ db, orchestrator }) {
  const r = express.Router();
  // The latest chat for this AWB that chose online payment.
  const findConv = (awb) => db.listConversations({ q: awb, limit: 20 }).find((c) => c.awb === awb && (c.outcome?.type === 'prepaid' || c.draft?.type === 'prepaid'))
    || db.listConversations({ q: awb, limit: 1 }).find((c) => c.awb === awb);

  r.get('/:awb', (req, res) => {
    const c = findConv(req.params.awb);
    if (!c) return res.status(404).json({ error: 'unknown order' });
    res.json({ awb: c.awb, brand: brandConfig(c.brand).display_name, amount: c.shipment?.codAmount, paid: Boolean(c.paid_at), item: c.shipment?.items?.[0]?.name || null });
  });
  r.post('/:awb', (req, res) => {
    const c = findConv(req.params.awb);
    if (!c) return res.status(404).json({ error: 'unknown order' });
    if (c.paid_at) return res.json({ ok: true, already: true });
    orchestrator.markPaid(c.id);
    res.json({ ok: true });
  });
  return r;
}
