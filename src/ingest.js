// NDR ingestion from the TMS (architecture step 1).
// - Polling: walks the paginated /v1/ndr?status=open feed (50 per page) and stores new events.
//   The TMS team says the webhook sometimes drops events, so we poll even with a webhook.
// - Webhook: POST /api/webhooks/tms/ndr pushes one event (see routes/ops.js).
// Stored events wait in a queue; conversations start automatically for new
// events when AUTO_START is on, or from the ops console ("Start next N").
import { config } from './config.js';
import { TmsClient, tmsClientFor } from './tms/client.js';
import { log } from './util/log.js';

export function createIngestor({ db, orchestrator }) {
  let timer = null;

  async function ownApiKey() {
    if (config.tms.apiKey) return config.tms.apiKey;
    let key = db.getKv('own_tms_api_key');
    if (!key) {
      const tenant = await TmsClient.createTenant(config.tms.baseUrl, 'ndr-rescue-ops');
      key = tenant.api_key;
      db.setKv('own_tms_api_key', key);
      log.info('created TMS sandbox tenant for polling');
    }
    return key;
  }

  const client = async () => tmsClientFor(await ownApiKey(), { baseUrl: config.tms.baseUrl, maxRetries: config.tms.maxRetries, timeoutMs: config.tms.timeoutMs });

  /** Pulls every NDR event and stores the ones we haven't seen. Returns counts. */
  async function poll({ maxPages = 50 } = {}) {
    const tms = await client();
    let seen = 0;
    let added = 0;
    for await (const event of tms.paginate('/v1/ndr', { query: { status: 'open' }, maxPages, background: true })) {
      seen++;
      if (db.insertNdrEvent(event)) added++;
    }
    db.setKv('last_poll_at', new Date().toISOString());
    log.info('ndr poll done', { seen, added });
    return { seen, added };
  }

  function receive(event) {
    return db.insertNdrEvent(event);
  }

  /** Starts conversations for the next `count` queued NDR events. */
  async function startNext(count = 10) {
    const apiKey = await ownApiKey();
    const tms = await client();
    const started = [];
    for (const row of db.listNdrEvents({ pending: true, limit: count })) {
      try {
        const shipmentRaw = row.raw.shipment || (await tms.getShipment(row.awb));
        db.addTimeline(row.awb, null, 'ndr_received', { event_id: row.event_id, reason_code: row.reason_code });
        const { conversation, skipped } = orchestrator.startConversation({ shipmentRaw, ndrEvent: row.raw, apiKey });
        db.linkNdrEvent(row.event_id, conversation?.id || skipped || 'skipped');
        if (conversation) started.push(conversation.id);
      } catch (err) {
        log.error('could not start conversation', { awb: row.awb, error: err.message });
      }
    }
    return started;
  }

  return {
    poll, receive, startNext, ownApiKey,
    start() {
      // One poll at a time: with 2,000 open NDRs a full pass takes longer than the
      // interval, and overlapping passes would eat the whole rate limit.
      let running = false;
      const run = async () => {
        if (running) return;
        running = true;
        try { await poll(); } catch (err) { log.warn('poll failed', { error: err.message }); } finally { running = false; }
      };
      run();
      timer = setInterval(run, config.tms.pollIntervalMs);
      timer.unref?.();
    },
    stop() { clearInterval(timer); },
  };
}
