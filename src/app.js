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
import { payRoutes } from './routes/pay.js';
import { log } from './util/log.js';
import { createAuth } from './auth.js';
import { config } from './config.js';
import { transcribeAudio } from './agent/llm.js';
import { setBrandOverrides } from './brands.js';

export function createApp({ db, tmsOptions = {}, now, opsPassword = config.ops.password, transcribe = transcribeAudio } = {}) {
  const voice = createVoiceChannel();
  const auth = createAuth(opsPassword);
  // Sellers' brand voice changes made in the console (stored in the database).
  setBrandOverrides(JSON.parse(db.getKv('brand_overrides') || '{}'));
  const orchestrator = createOrchestrator({ db, tmsOptions, now, voice });
  const scheduler = createScheduler({ db, orchestrator });
  const ingestor = createIngestor({ db, orchestrator });

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use('/api/eval', evalRoutes({ orchestrator }));
  app.use('/api/chat', chatRoutes({ db, orchestrator, transcribe }));
  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);
  app.get('/api/session', (req, res) => res.json({ logged_in: auth.loggedIn(req), login_required: auth.enabled }));
  app.use('/api/ops', auth.requireApi, opsRoutes({ db, orchestrator, ingestor, scheduler }));
  app.use('/api/pay', payRoutes({ db, orchestrator }));
  app.use('/api/webhooks', webhookRoutes({ ingestor }));
  app.use('/api/voice', voiceRoutes({ orchestrator, db }));

  // Static pages: ops console at /, customer chat at /chat/:id, mock payment page.
  const pub = path.resolve('public');
  // The console page itself needs a login; its CSS/JS and the login page don't.
  app.get(['/', '/index.html'], auth.requirePage, (req, res) => res.sendFile(path.join(pub, 'index.html')));
  app.use(express.static(pub, { index: false }));
  app.get('/chat/:id', (req, res) => res.sendFile(path.join(pub, 'chat', 'index.html')));
  // Test checkout for the pay-now link (idea 5). No real payment provider is connected.
  app.get('/pay/:awb', (req, res) => res.sendFile(path.join(pub, 'pay', 'index.html')));

  app.use((err, req, res, next) => {
    log.error('request failed', { path: req.path, error: err.message });
    res.status(err.status || 500).json({ error: err.message });
  });

  return { app, orchestrator, scheduler, ingestor, auth };
}
