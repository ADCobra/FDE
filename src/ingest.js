// NDR ingestion from the TMS (architecture step 1).
// - Polling: walks the paginated /v1/ndr?status=open feed (50 per page) and stores new events.
//   The TMS team says the webhook sometimes drops events, so we poll even with a webhook.
// - Webhook: POST /api/webhooks/tms/ndr pushes one event (see routes/ops.js).
// Stored events wait in a queue; conversations start automatically for new
// events when AUTO_START is on, or from the ops console ("Start next N").
import { config } from './config.js';
import { TmsClient, tmsClientFor } from './tms/client.js';
import { log } from './util/log.js';

/** The database name for our own TMS key at this TMS address. */
export const ownKeyName = (baseUrl) => `own_tms_api_key:${baseUrl}`;

export function createIngestor({ db, orchestrator }) {
  let timer = null;
  db.releaseStartingNdrEvents();

  async function ownApiKey() {
    if (config.tms.apiKey) return config.tms.apiKey;
    // One key per TMS address, so switching between the hosted sandbox (npm run dev) and
    // the local copy (npm run dev:mock) doesn't send one's key to the other (a 401).
    const name = ownKeyName(config.tms.baseUrl);
    let key = db.getKv(name);
    // Keys saved before this change were for the hosted sandbox.
    if (!key && !/localhost|127\.0\.0\.1/.test(config.tms.baseUrl)) key = db.getKv('own_tms_api_key');
    if (!key) {
      const tenant = await TmsClient.createTenant(config.tms.baseUrl, 'ndr-rescue-ops');
      key = tenant.api_key;
      db.setKv(name, key);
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
    const repeats = [];
    for await (const event of tms.paginate('/v1/ndr', { query: { status: 'open' }, maxPages, background: true })) {
      seen++;
      if (db.insertNdrEvent(event, config.tms.baseUrl)) {
        added++;
        if (isRepeatFailure(event)) repeats.push(event);
      }
    }
    // The second try failed too (idea 12): don't wait for someone to click, start the new chat now.
    for (const event of repeats) await startOne(db.listNdrEvents({ pending: true, limit: 100000 }).find((r) => r.event_id === (event.ndr_id || event.event_id)));
    db.setKv('last_poll_at', new Date().toISOString());
    log.info('ndr poll done', { seen, added });
    return { seen, added };
  }

  function receive(event) {
    const added = db.insertNdrEvent(event, config.tms.baseUrl);
    if (added && isRepeatFailure(event)) {
      const row = db.listNdrEvents({ pending: true, limit: 100000 }).find((r) => r.event_id === (event.ndr_id || event.event_id));
      startOne(row).catch((err) => log.error('could not start repeat chat', { awb: event.awb, error: err.message }));
    }
    return added;
  }

  /** True when we already rescued this shipment once and this NDR is a later attempt. */
  function isRepeatFailure(event) {
    const last = db.listConversations({ q: event.awb, limit: 1 })[0];
    return Boolean(last && last.awb === event.awb && last.status === 'resolved' && (event.attempt_no || 1) > (last.ndr_attempt || 1));
  }

  /** Starts conversations for the next `count` queued NDR events from the TMS we're talking to.
   *  (Events from the other TMS stay queued: its shipments don't exist here.) */
  async function startNext(count = 10) {
    const apiKey = await ownApiKey();
    const tms = await client();
    const started = [];
    for (const row of db.listNdrEvents({ pending: true, limit: count, tms: config.tms.baseUrl })) {
      const id = await startOne(row, { apiKey, tms });
      if (id) started.push(id);
    }
    return started;
  }

  /** Starts the chat for one stored NDR event. Chats we start ourselves respect quiet hours. */
  async function startOne(row, { apiKey, tms } = {}) {
    if (!row) return null;
    // Take the event first (before any waiting), so a second click can't start it again.
    if (!db.claimNdrEvent(row.event_id)) return null;
    try {
      apiKey ||= await ownApiKey();
      tms ||= await client();
      const shipmentRaw = row.raw.shipment || (await tms.getShipment(row.awb));
      db.addTimeline(row.awb, null, 'ndr_received', { event_id: row.event_id, reason_code: row.reason_code });
      const { conversation, skipped } = orchestrator.startConversation({ shipmentRaw, ndrEvent: row.raw, apiKey, respectQuietHours: true });
      db.linkNdrEvent(row.event_id, conversation?.id || skipped || 'skipped');
      return conversation?.id || null;
    } catch (err) {
      log.error('could not start conversation', { awb: row.awb, error: err.message });
      // The TMS says this shipment doesn't exist: take it out of the queue so it can't block the rest.
      // Any other error (TMS down for a moment): put it back in the queue for the next try.
      db.linkNdrEvent(row.event_id, err.status === 404 ? 'shipment_not_found' : null);
      return null;
    }
  }

  return {
    poll, receive, startNext, startOne, ownApiKey,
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
