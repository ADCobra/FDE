// Ops console API (M5) plus the TMS webhook and voice callbacks.
import express from 'express';
import { computeMetrics } from '../metrics.js';
import { maskPhone } from '../agent/safety.js';
import { listBrands } from '../brands.js';
import { config } from '../config.js';
import { tmsClientFor } from '../tms/client.js';
import { llmEnabled, llmModelName } from '../agent/llm.js';
import { idempotentWrite } from '../tms/writeback.js';
import { validTwilioSignature } from '../channels/voice.js';
import { brandConfig, setBrandOverrides, getBrandOverrides, BRAND_VOICE_FIELDS } from '../brands.js';
import { variantStats } from '../agent/experiments.js';
import { weeklyReport, reportHtml, writeWeeklyEmails } from '../reports.js';

const summary = (c) => ({
  id: c.id, awb: c.awb, brand: c.brand, reason: c.reason, reason_code: c.reason_code, language: c.language,
  status: c.status, mode: c.mode, state: c.state, channel: c.channel, customer: c.shipment?.customer?.name,
  phone: maskPhone(c.customer_phone || ''), city: c.shipment?.address?.city, cod_amount: c.shipment?.codAmount,
  outcome: c.outcome?.type || null,
  // For the list's plain-words status, e.g. "Delivery booked · Fri 25 Dec, evening".
  outcome_info: c.outcome ? { date: c.outcome.date, slot: c.outcome.slot, held: !!c.outcome.held, no_reply: !!c.outcome.no_reply } : null,
  scheduled_for: c.scheduled_for || null, variant: c.variant || null, feedback: c.feedback || null, paid_at: c.paid_at || null,
  courier_note: c.outcome?.courierNote || c.draft?.courierNote || null,
  created_at: c.created_at, updated_at: c.updated_at,
  last_customer_at: c.last_customer_at, reminder_sent_at: c.reminder_sent_at, voice_called_at: c.voice_called_at,
});

export function opsRoutes({ db, orchestrator, ingestor, scheduler }) {
  const r = express.Router();
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
  const mustGet = (id, res) => {
    const c = db.getConversation(id);
    if (!c) res.status(404).json({ error: 'not found' });
    return c;
  };

  r.get('/conversations', (req, res) => {
    const { status, reason, language, brand, mode, q } = req.query;
    res.json(db.listConversations({ status, reason, language, brand, mode, q }).map(summary));
  });

  r.get('/conversations/:id', (req, res) => {
    const c = mustGet(req.params.id, res);
    if (!c) return;
    res.json({
      ...summary(c),
      draft: c.draft,
      outcome: c.outcome,
      shipment: { ...c.shipment, customer: { ...c.shipment.customer, phone: maskPhone(c.shipment.customer?.phone || '') } },
      messages: db.getMessages(c.id),
      timeline: db.getTimeline(c.awb),
      writes: db.listWrites(c.awb),
    });
  });

  r.post('/conversations/:id/takeover', (req, res) => { if (mustGet(req.params.id, res)) { orchestrator.takeover(req.params.id, req.body?.by); res.json({ ok: true }); } });
  r.post('/conversations/:id/release', (req, res) => { if (mustGet(req.params.id, res)) { orchestrator.release(req.params.id); res.json({ ok: true }); } });
  r.post('/conversations/:id/close', (req, res) => { if (mustGet(req.params.id, res)) { orchestrator.closeByOps(req.params.id, req.body?.note); res.json({ ok: true }); } });
  r.post('/conversations/:id/messages', (req, res) => {
    if (!mustGet(req.params.id, res)) return;
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text is required' });
    res.json({ text: orchestrator.opsMessage(req.params.id, text) });
  });
  r.post('/conversations/:id/resolve', wrap(async (req, res) => {
    if (!mustGet(req.params.id, res)) return;
    const c = await orchestrator.opsResolve(req.params.id, req.body);
    res.json(summary(c));
  }));
  r.post('/conversations/:id/send-now', (req, res) => {
    if (!mustGet(req.params.id, res)) return;
    res.json({ text: orchestrator.sendScheduledOpening(req.params.id) });
  });
  r.post('/conversations/:id/reminder', (req, res) => {
    const c = mustGet(req.params.id, res);
    if (c) res.json({ text: orchestrator.sendReminder(c) });
  });
  r.post('/conversations/:id/voice-call', wrap(async (req, res) => {
    const c = mustGet(req.params.id, res);
    if (c) res.json(await orchestrator.placeVoiceCall(c));
  }));
  r.post('/conversations/:id/voice-digit', wrap(async (req, res) => {
    res.json(await orchestrator.handleVoiceDigit(req.params.id, String(req.body?.digit || '')));
  }));

  // Write-back proof for the walkthrough: send an already-done write again with
  // the SAME idempotency key. It must be skipped (deduplicated), and the TMS
  // must still show exactly one re-attempt.
  r.post('/writes/:key/replay', wrap(async (req, res) => {
    const w = db.getWrite(req.params.key);
    if (!w) return res.status(404).json({ error: 'unknown idempotency key' });
    const conv = db.listConversations({ q: w.awb })[0];
    // Use the same TMS key the conversation was started with (kept server-side).
    const apiKey = (conv && db.getKv(`tmskey:${conv.tms_key_hash}`)) || await ingestor.ownApiKey();
    const tms = tmsClientFor(apiKey, { baseUrl: config.tms.baseUrl });
    const result = await idempotentWrite({ tms, db, awb: w.awb, action: w.action, payload: w.payload, key: w.idempotency_key, conversationId: conv?.id || null });
    const shipment = await tms.getShipment(w.awb).catch(() => null);
    res.json({ ...result, tms_reattempts: shipment?.reattempts?.length ?? null });
  }));

  // Live updates for the console (server-sent events): one line per change.
  r.get('/stream', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const onChange = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    db.events.on('change', onChange);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); db.events.off('change', onChange); });
  });

  // Kill switch: pause the bot's TMS write-backs for one brand or all ('*').
  r.post('/kill-switch', (req, res) => {
    const brand = String(req.body?.brand || '*');
    db.setKv(`writes_paused:${brand}`, req.body?.paused ? 'true' : 'false');
    res.json({ brand, paused: Boolean(req.body?.paused) });
  });

  r.get('/timeline/:awb', (req, res) => res.json(db.getTimeline(req.params.awb)));
  r.get('/metrics', (req, res) => res.json(computeMetrics(db)));
  r.get('/brands', (req, res) => res.json(listBrands()));

  // Brand voice (idea 8): each seller's assistant name, tone and sign-off.
  r.put('/brands/:id/voice', (req, res) => {
    const id = req.params.id;
    const all = { ...getBrandOverrides() };
    const v = {};
    const name = String(req.body?.bot_name ?? '').trim().slice(0, 30);
    const signOff = String(req.body?.sign_off ?? '').trim().slice(0, 60);
    if (name) v.bot_name = name;
    if (signOff) v.sign_off = signOff;
    if (['friendly', 'formal'].includes(req.body?.tone)) v.tone = req.body.tone;
    all[id] = v;
    db.setKv('brand_overrides', JSON.stringify(all));
    setBrandOverrides(all);
    const b = brandConfig(id);
    res.json(Object.fromEntries(['id', 'display_name', ...BRAND_VOICE_FIELDS].map((k) => [k, b[k] ?? null])));
  });

  // A/B test of the opening message (idea 7).
  r.get('/ab-test', (req, res) => res.json(variantStats(db)));

  // Weekly seller report (idea 9): as a web page, or written to the outbox as emails.
  r.get('/reports/weekly', (req, res) => {
    const brand = String(req.query.brand || '');
    if (!brand) return res.status(400).json({ error: 'brand is required' });
    const report = weeklyReport(db, brand, { upToNow: true });
    if (req.query.format === 'json') return res.json(report);
    res.type('html').send(reportHtml(report));
  });
  r.post('/reports/weekly/emails', (req, res) => res.json({ files: writeWeeklyEmails(db) }));

  // NDR queue and ingestion
  r.get('/ndr-events', (req, res) => res.json(db.listNdrEvents({ pending: req.query.pending === 'true', limit: Number(req.query.limit || 50), tms: config.tms.baseUrl }).map((e) => ({
    event_id: e.event_id, awb: e.awb, reason_code: e.reason_code, attempt: e.attempt, received_at: e.received_at, conversation_id: e.conversation_id,
  }))));
  r.post('/ingest/poll', wrap(async (req, res) => res.json(await ingestor.poll())));
  r.post('/ingest/start', wrap(async (req, res) => res.json({ started: await ingestor.startNext(Number(req.body?.count || 5)) })));
  r.post('/scheduler/tick', wrap(async (req, res) => { await scheduler.tick(); res.json({ ok: true }); }));

  // Current state of the shipment in the TMS (for checking write-backs).
  r.get('/tms/shipments/:awb', wrap(async (req, res) => {
    const conv = db.listConversations({ q: req.params.awb })[0];
    const apiKey = (conv && db.getKv(`tmskey:${conv.tms_key_hash}`)) || await ingestor.ownApiKey();
    res.json(await tmsClientFor(apiKey, { baseUrl: config.tms.baseUrl }).getShipment(req.params.awb));
  }));

  r.get('/config', (req, res) => res.json({
    tms_base_url: config.tms.baseUrl, eval_hooks: config.evalHooksEnabled, llm: llmEnabled(), llm_model: llmModelName(),
    voice: Boolean(config.twilio.accountSid), follow_up: config.followUp,
    writes_paused: db.getKv('writes_paused:*') === 'true',
  }));

  return r;
}

export function webhookRoutes({ ingestor }) {
  const r = express.Router();
  // TMS pushes NDR events here (POST /v1/webhooks registers the URL). The sandbox
  // sends { type: 'ndr.created', data: event }; a bare event or a list also works.
  // Polling still runs, because the TMS team says the webhook sometimes drops events.
  r.post('/tms/ndr', (req, res) => {
    const body = Array.isArray(req.body) ? req.body : [req.body];
    const events = body.map((x) => (x?.data && x?.type ? x.data : x));
    const added = events.filter((e) => (e?.ndr_id || e?.event_id) && e?.awb).map((e) => ingestor.receive(e)).filter(Boolean).length;
    res.status(202).json({ received: events.length, added });
  });
  return r;
}

export function voiceRoutes({ orchestrator, db }) {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false }));
  // With real Twilio keys, only accept callbacks signed by Twilio.
  r.use((req, res, next) => {
    if (!config.twilio.authToken) return next();
    const url = `${config.publicUrl}${req.originalUrl}`;
    if (validTwilioSignature(url, req.body || {}, req.get('x-twilio-signature'))) return next();
    res.status(403).send('bad signature');
  });
  // Twilio <Gather> callback with the pressed digit.
  r.post('/gather/:id', async (req, res) => {
    const result = await orchestrator.handleVoiceDigit(req.params.id, String(req.body?.Digits || '')).catch(() => null);
    const said = { reschedule: 'Your delivery is booked for tomorrow.', human: 'Our team will call you back shortly.', rto: 'We will return the parcel to the seller.' }[result?.action] || 'Thank you.';
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${said} Goodbye.</Say></Response>`);
  });
  // Twilio call status (completed, no-answer, busy, failed) goes on the timeline.
  r.post('/status/:id', (req, res) => {
    const conv = db?.getConversation(req.params.id);
    if (conv) db.addTimeline(conv.awb, conv.id, 'voice_call_status', { status: req.body?.CallStatus, duration_s: Number(req.body?.CallDuration || 0) });
    res.sendStatus(204);
  });
  return r;
}
