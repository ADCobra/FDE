// Entry point: `npm start`.
import crypto from 'node:crypto';
import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { llmEnabled, llmModelName } from './agent/llm.js';
import { log } from './util/log.js';

const db = openDb(config.dbPath);

// The ops console needs a password (idea 14). If OPS_PASSWORD isn't set in .env, we
// make one up once, keep it in the database, and print it, so the console is never
// open to anyone who finds the URL.
let opsPassword = config.ops.password;
if (!opsPassword) {
  opsPassword = db.getKv('ops_password') || crypto.randomBytes(6).toString('base64url');
  db.setKv('ops_password', opsPassword);
}
const { app, scheduler, ingestor } = createApp({ db, opsPassword });

// backlog: how many new connections may wait to be accepted during a burst (the OS may cap it).
app.listen({ port: config.port, backlog: 1024 }, () => {
  log.info('NDR Rescue running', {
    url: config.publicUrl,
    tms: config.tms.baseUrl,
    eval_hooks: config.evalHooksEnabled,
    llm: llmEnabled() ? llmModelName() : 'off (rule-based NLU)',
    quiet_hours: config.quietHours ? `${config.quietHours.start}:00-${config.quietHours.end}:00 IST` : 'off',
  });
  if (!config.ops.password) console.log(`\n  Console password: ${opsPassword}   (set OPS_PASSWORD in .env to choose your own)\n`);
  scheduler.start();
  if (process.env.DISABLE_POLLING !== 'true') ingestor.start();
});
