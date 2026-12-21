// Customer channel: the WhatsApp-style web chat at /chat/:conversationId.
// The page polls for new messages and posts the customer's messages here.
import express from 'express';
import { maskPhone } from '../agent/safety.js';
import { brandConfig } from '../brands.js';

export function chatRoutes({ db, orchestrator }) {
  const r = express.Router();

  r.get('/:id', (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: 'not found' });
    const afterId = Number(req.query.after || 0);
    res.json({
      id: conv.id,
      brand: brandConfig(conv.brand).display_name,
      awb: conv.awb,
      phone: maskPhone(conv.customer_phone || ''),
      status: conv.status,
      language: conv.language,
      // The customer sees agent, ops and their own messages (not internal system notes).
      messages: db.getMessages(conv.id, { afterId }).map((m) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at })),
    });
  });

  r.post('/:id/messages', async (req, res, next) => {
    try {
      const text = String(req.body?.text || '').trim();
      if (!text) return res.status(400).json({ error: 'text is required' });
      const replies = await orchestrator.handleCustomerMessage(req.params.id, text.slice(0, 1000));
      res.json({ messages: replies.map((t) => ({ text: t })) });
    } catch (err) { next(err); }
  });

  return r;
}
