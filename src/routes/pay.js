// Test pay-now link (idea 5). The chat sends {PUBLIC_URL}/pay/{chat id}; that page shows
// the amount and a "Pay (test)" button which calls POST /api/pay/{chat id}. Nothing is
// charged: there is no payment provider yet. The chat then says the payment arrived.
// Only a chat whose customer chose to pay online has a pay page.
// With a real provider, its webhook would call markPaid() instead of this button.
import express from 'express';
import { brandConfig } from '../brands.js';

export function payRoutes({ db, orchestrator }) {
  const r = express.Router();
  const findConv = (id) => {
    const c = db.getConversation(id);
    return c && (c.outcome?.type === 'prepaid' || c.draft?.type === 'prepaid') ? c : null;
  };

  r.get('/:id', (req, res) => {
    const c = findConv(req.params.id);
    if (!c) return res.status(404).json({ error: 'unknown order' });
    res.json({ awb: c.awb, brand: brandConfig(c.brand).display_name, amount: c.shipment?.codAmount, paid: Boolean(c.paid_at), item: c.shipment?.items?.[0]?.name || null });
  });
  r.post('/:id', (req, res) => {
    const c = findConv(req.params.id);
    if (!c) return res.status(404).json({ error: 'unknown order' });
    if (c.paid_at) return res.json({ ok: true, already: true });
    orchestrator.markPaid(c.id);
    res.json({ ok: true });
  });
  return r;
}
