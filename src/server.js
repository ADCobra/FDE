// Entry point: `npm start`.
import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { llmEnabled, llmModelName } from './agent/llm.js';
import { log } from './util/log.js';

const db = openDb(config.dbPath);
const { app, scheduler, ingestor } = createApp({ db });

app.listen(config.port, () => {
  log.info('NDR Rescue running', {
    url: config.publicUrl,
    tms: config.tms.baseUrl,
    eval_hooks: config.evalHooksEnabled,
    llm: llmEnabled() ? llmModelName() : 'off (rule-based NLU)',
  });
  scheduler.start();
  if (process.env.DISABLE_POLLING !== 'true') ingestor.start();
});
