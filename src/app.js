// Builds the Express app. Kept separate from server.js so tests can create an
// app with an in-memory database and a test TMS.
import express from 'express';
import path from 'node:path';
import { createOrchestrator } from './agent/orchestrator.js';
import { createScheduler } from './scheduler.js';
import { createIngestor } from './ingest.js';
import { createVoiceChannel } from './channels/voice.js';
import { evalRoutes } from './routes/eval.js';
import { chatRoutes } from './routes/chat.js';
import { opsRoutes, webhookRoutes, voiceRoutes } from './routes/ops.js';
import { log } from './util/log.js';

export function createApp({ db, tmsOptions = {}, now } = {}) {
  const voice = createVoiceChannel();
  const orchestrator = createOrchestrator({ db, tmsOptions, now, voice });
  const scheduler = createScheduler({ db, orchestrator });
  const ingestor = createIngestor({ db, orchestrator });

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use('/api/eval', evalRoutes({ orchestrator }));
  app.use('/api/chat', chatRoutes({ db, orchestrator }));
  app.use('/api/ops', opsRoutes({ db, orchestrator, ingestor, scheduler }));
  app.use('/api/webhooks', webhookRoutes({ ingestor }));
  app.use('/api/voice', voiceRoutes({ orchestrator, db }));

  // Static pages: ops console at /, customer chat at /chat/:id, mock payment page.
  const pub = path.resolve('public');
  app.use(express.static(pub));
  app.get('/chat/:id', (req, res) => res.sendFile(path.join(pub, 'chat', 'index.html')));
  app.get('/pay/:awb', (req, res) => res.type('html').send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Pay</title>
    <body style="font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px"><h2>Payment link (demo)</h2>
    <p>AWB <b>${String(req.params.awb).replace(/[^\w-]/g, '')}</b></p><p>In production this opens the brand's payment page. The TMS payment mode is already set to PREPAID.</p></body>`));

  app.use((err, req, res, next) => {
    log.error('request failed', { path: req.path, error: err.message });
    res.status(err.status || 500).json({ error: err.message });
  });

  return { app, orchestrator, scheduler, ingestor };
}
