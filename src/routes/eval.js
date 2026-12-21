// Test hooks used by the contest's automated tests. Kept exactly as specified:
//   POST /api/eval/conversations            { awb, tms_api_key } -> { conversation_id, messages: [{ text }] }
//   POST /api/eval/conversations/:id/messages { text }          -> { messages: [{ text }] }
// The second call returns only after the agent has finished acting on the
// message, including any TMS write-back. Enabled only with ENABLE_EVAL_HOOKS=true.
import express from 'express';
import { config } from '../config.js';

export function evalRoutes({ orchestrator }) {
  const r = express.Router();

  r.use((req, res, next) => {
    if (!config.evalHooksEnabled) return res.status(404).json({ error: 'eval hooks disabled (set ENABLE_EVAL_HOOKS=true)' });
    next();
  });

  r.post('/conversations', async (req, res, next) => {
    try {
      const { awb, tms_api_key: apiKey } = req.body || {};
      if (!awb || !apiKey) return res.status(400).json({ error: 'awb and tms_api_key are required' });
      const { conversation, messages, skipped } = await orchestrator.startFromTms({ awb, apiKey, channel: 'eval' });
      if (!conversation) return res.status(409).json({ error: `not started: ${skipped}`, conversation_id: null, messages: [] });
      res.status(201).json({ conversation_id: conversation.id, messages: messages.map((text) => ({ text })) });
    } catch (err) { next(err); }
  });

  r.post('/conversations/:id/messages', async (req, res, next) => {
    try {
      const text = req.body?.text;
      if (typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
      const replies = await orchestrator.handleCustomerMessage(req.params.id, text);
      res.json({ messages: replies.map((t) => ({ text: t })) });
    } catch (err) { next(err); }
  });

  return r;
}
