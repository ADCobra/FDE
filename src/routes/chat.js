// Customer channel: the WhatsApp-style web chat at /chat/:conversationId.
// The page polls for new messages and posts the customer's messages here.
// Besides text it takes a voice note, a map pin and a doorstep photo (ideas 1-3).
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { maskPhone } from '../agent/safety.js';
import { brandConfig } from '../brands.js';
import { config } from '../config.js';
import { validLatLng } from '../agent/geo.js';
import { formatDate } from '../util/time.js';

// One-word answers to "what time of day?", in each language. The rules understand every one
// of them (checked in test/features.test.js), so a tap never depends on the AI.
const SLOT_WORDS = {
  en: ['Morning', 'Afternoon', 'Evening'], hinglish: ['Subah', 'Dopahar', 'Shaam'], hi: ['सुबह', 'दोपहर', 'शाम'],
  ta: ['காலை', 'மதியம்', 'மாலை'], tanglish: ['Kaalai', 'Madhiyam', 'Maalai'], bn: ['সকাল', 'দুপুর', 'সন্ধ্যা'],
  te: ['ఉదయం', 'మధ్యాహ్నం', 'సాయంత్రం'], mr: ['सकाळी', 'दुपारी', 'संध्याकाळी'], kn: ['ಬೆಳಿಗ್ಗೆ', 'ಮಧ್ಯಾಹ್ನ', 'ಸಂಜೆ'],
};

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

/** 'jpg' | 'png' | null, from the file's first bytes (not from what the browser says). */
function imageType(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}

export function chatRoutes({ db, orchestrator, transcribe }) {
  const r = express.Router();
  const big = express.json({ limit: '6mb' }); // photos and voice notes come as base64
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
  const find = (req, res) => {
    const conv = db.getConversation(req.params.id);
    if (!conv) res.status(404).json({ error: 'not found' });
    return conv;
  };

  r.get('/:id', (req, res) => {
    const conv = find(req, res);
    if (!conv) return;
    const afterId = Number(req.query.after || 0);
    // Tap-to-reply buttons for the open question: the two offered days (idea 11), then the
    // time of day, then YES. (On WhatsApp these become its quick-reply buttons, 3 at most.)
    let suggestions = [];
    if (conv.status === 'active' && conv.mode !== 'human') {
      if (conv.state === 'await_date') suggestions = (conv.draft?.offers || []).map((d, i) => `${i + 1} · ${formatDate(d, conv.language)}`);
      if (conv.state === 'await_slot') suggestions = SLOT_WORDS[conv.language] || SLOT_WORDS.en;
      if (conv.state === 'await_confirm') suggestions = ['YES'];
    }
    res.json({
      id: conv.id,
      brand: brandConfig(conv.brand).display_name,
      awb: conv.awb,
      phone: maskPhone(conv.customer_phone || ''),
      status: conv.status,
      language: conv.language,
      suggestions,
      feedback_open: Boolean(conv.feedback_asked_at && !conv.feedback),
      // The customer sees agent, ops and their own messages (not internal system notes).
      messages: db.getMessages(conv.id, { afterId }).map((m) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at })),
    });
  });

  r.post('/:id/messages', wrap(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    const replies = await orchestrator.handleCustomerMessage(req.params.id, text.slice(0, 1000));
    res.json({ messages: replies.map((t) => ({ text: t })) });
  }));

  // Voice note: { audio: base64, mime }. Turned into text, then handled like a message.
  r.post('/:id/voice', big, wrap(async (req, res) => {
    if (!find(req, res)) return;
    const audio = String(req.body?.audio || '');
    if (!audio || Buffer.byteLength(audio, 'base64') > MAX_AUDIO_BYTES) return res.status(400).json({ error: 'voice note missing or too long (max ~2 minutes)' });
    const mime = /^audio\/[\w.+-]+$/.test(req.body?.mime || '') ? req.body.mime : 'audio/wav';
    const out = await orchestrator.handleVoiceNote(req.params.id, { audio, mime }, transcribe);
    res.json({ transcript: out.transcript, messages: out.replies.map((t) => ({ text: t })) });
  }));

  // Map pin: { lat, lng }.
  r.post('/:id/location', (req, res) => {
    if (!find(req, res)) return;
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    if (!validLatLng(lat, lng)) return res.status(400).json({ error: 'lat and lng are required' });
    res.json({ messages: orchestrator.handleLocation(req.params.id, { lat, lng }).map((t) => ({ text: t })) });
  });

  // Doorstep photo: { image: base64 } (JPEG or PNG, at most 3 MB). Saved on disk.
  r.post('/:id/photo', big, (req, res) => {
    const conv = find(req, res);
    if (!conv) return;
    const buf = Buffer.from(String(req.body?.image || ''), 'base64');
    const type = imageType(buf);
    if (!type || buf.length > MAX_PHOTO_BYTES) return res.status(400).json({ error: 'send a JPEG or PNG photo under 3 MB' });
    const dir = path.join(config.uploadDir, conv.id);
    fs.mkdirSync(dir, { recursive: true });
    const file = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${type}`;
    fs.writeFileSync(path.join(dir, file), buf);
    res.json({ file, messages: orchestrator.handlePhoto(conv.id, file).map((t) => ({ text: t })) });
  });

  // Photos of this chat (for the chat page, the console and the courier's link).
  r.get('/:id/photos/:file', (req, res) => {
    if (!/^[\w-]+\.(?:jpg|png)$/.test(req.params.file) || !/^cv_[0-9a-f]+$/.test(req.params.id)) return res.sendStatus(404);
    const file = path.resolve(config.uploadDir, req.params.id, req.params.file);
    if (!fs.existsSync(file)) return res.sendStatus(404);
    res.sendFile(file);
  });

  return r;
}
