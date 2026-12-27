// SQLite storage using Node's built-in driver (node:sqlite), so there is no
// native module to compile. All SQL lives in this file.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ndr_events (
  event_id     TEXT PRIMARY KEY,
  awb          TEXT NOT NULL,
  reason_code  TEXT,
  attempt      INTEGER,
  raw          TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  conversation_id TEXT
);
CREATE TABLE IF NOT EXISTS conversations (
  id               TEXT PRIMARY KEY,
  awb              TEXT NOT NULL,
  tms_key_hash     TEXT NOT NULL,
  brand            TEXT,
  reason           TEXT NOT NULL,
  reason_code      TEXT,
  ndr_attempt      INTEGER DEFAULT 1,
  language         TEXT NOT NULL DEFAULT 'en',
  state            TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active',
  mode             TEXT NOT NULL DEFAULT 'agent',
  channel          TEXT NOT NULL DEFAULT 'webchat',
  draft            TEXT NOT NULL DEFAULT '{}',
  outcome          TEXT,
  shipment         TEXT NOT NULL,
  customer_phone   TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_customer_at TEXT,
  last_agent_at    TEXT,
  reminder_sent_at TEXT,
  voice_called_at  TEXT,
  resolved_at      TEXT,
  unclear_count    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_conv_awb ON conversations(awb);
CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  sender          TEXT NOT NULL,   -- customer | agent | ops | system
  text            TEXT NOT NULL,
  text_masked     TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);
CREATE TABLE IF NOT EXISTS timeline (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  awb             TEXT NOT NULL,
  conversation_id TEXT,
  type            TEXT NOT NULL,
  detail          TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tl_awb ON timeline(awb);
CREATE TABLE IF NOT EXISTS tms_writes (
  idempotency_key TEXT PRIMARY KEY,
  awb             TEXT NOT NULL,
  action          TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL,   -- pending | succeeded | failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  reconciled      INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS llm_usage (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT,
  model           TEXT,
  input_tokens    INTEGER,
  output_tokens   INTEGER,
  cost_inr        REAL,
  created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS opt_outs (
  phone      TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT
);
`;

// Columns added after the first version. Older databases get them on start-up
// (SQLite has no "ADD COLUMN IF NOT EXISTS", so we check the table first).
const ADDED_COLUMNS = {
  conversations: {
    variant: 'TEXT',              // A/B wording test: which opening this customer got (A or B)
    feedback: 'TEXT',             // 'up' | 'down' from the end-of-chat question
    feedback_asked_at: 'TEXT',
    day_reminder_at: 'TEXT',      // morning reminder on the booked delivery day
    scheduled_for: 'TEXT',        // quiet hours: the first message waits until this time
    paid_at: 'TEXT',              // pay-now link used (test payments only)
    previous_id: 'TEXT',          // a new chat after the second delivery try also failed
  },
  ndr_events: {
    tms: 'TEXT',                  // the TMS address the event came from (hosted sandbox or local copy)
  },
};
function migrate(db) {
  for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, type] of Object.entries(cols)) if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

const nowIso = () => new Date().toISOString();
const json = (v) => JSON.stringify(v ?? null);
const parse = (s, fallback = null) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
export const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 16);

function rowToConversation(r) {
  if (!r) return null;
  return { ...r, draft: parse(r.draft, {}), outcome: parse(r.outcome), shipment: parse(r.shipment, {}) };
}

export function openDb(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);

  // Emits 'change' { conversationId, kind } after every write, so the ops
  // console can update live over server-sent events (routes/ops.js /stream).
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const changed = (conversationId, kind) => events.emit('change', { conversationId, kind });

  const repo = {
    raw: db,
    events,

    // ---------- conversations ----------
    createConversation(c) {
      const t = nowIso();
      db.prepare(`INSERT INTO conversations (id, awb, tms_key_hash, brand, reason, reason_code, ndr_attempt, language, state, status, mode, channel, draft, shipment, customer_phone, created_at, updated_at, variant, scheduled_for, previous_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(c.id, c.awb, c.tmsKeyHash, c.brand, c.reason, c.reasonCode, c.ndrAttempt || 1, c.language, c.state, c.status || 'active', c.channel || 'webchat', json(c.draft || {}), json(c.shipment), c.customerPhone || null, t, t,
          c.variant || null, c.scheduledFor || null, c.previousId || null);
      changed(c.id, 'conversation');
      return repo.getConversation(c.id);
    },
    getConversation(id) {
      return rowToConversation(db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
    },
    findActiveConversation(awb, tmsKeyHash) {
      return rowToConversation(db.prepare(`SELECT * FROM conversations WHERE awb = ? AND tms_key_hash = ? AND status IN ('active','needs_human') ORDER BY created_at DESC LIMIT 1`).get(awb, tmsKeyHash));
    },
    updateConversation(id, fields) {
      const cols = Object.keys(fields);
      if (!cols.length) return;
      const values = cols.map((k) => (['draft', 'outcome', 'shipment'].includes(k) ? json(fields[k]) : fields[k]));
      db.prepare(`UPDATE conversations SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...values, nowIso(), id);
      changed(id, 'conversation');
    },
    listConversations({ status, reason, language, brand, mode, q, limit = 200 } = {}) {
      const where = [];
      const args = [];
      if (status) { where.push('status = ?'); args.push(status); }
      if (reason) { where.push('reason = ?'); args.push(reason); }
      if (language) { where.push('language = ?'); args.push(language); }
      if (brand) { where.push('brand = ?'); args.push(brand); }
      if (mode) { where.push('mode = ?'); args.push(mode); }
      if (q) { where.push('(awb LIKE ? OR id LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
      const sql = `SELECT * FROM conversations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ?`;
      return db.prepare(sql).all(...args, limit).map(rowToConversation);
    },
    // Conversations the scheduler should look at (agent spoke last, customer silent).
    listAwaitingCustomer() {
      return db.prepare(`SELECT * FROM conversations WHERE status = 'active' AND mode = 'agent'
        AND last_agent_at IS NOT NULL AND (last_customer_at IS NULL OR last_customer_at < last_agent_at)`).all().map(rowToConversation);
    },

    /** Chats whose first message waits for the end of quiet hours. */
    listScheduledDue(nowIsoStr) {
      return db.prepare(`SELECT * FROM conversations WHERE status = 'scheduled' AND scheduled_for <= ?`).all(nowIsoStr).map(rowToConversation);
    },
    /** Booked deliveries for `date` that haven't had their morning reminder. */
    listDeliveriesOn(date) {
      return db.prepare(`SELECT * FROM conversations WHERE status = 'resolved' AND day_reminder_at IS NULL AND json_extract(outcome, '$.date') = ?`).all(date).map(rowToConversation);
    },
    /** The latest finished chat for this shipment (to spot a second failed try). */
    findLastConversation(awb, tmsKeyHash) {
      return rowToConversation(db.prepare('SELECT * FROM conversations WHERE awb = ? AND tms_key_hash = ? ORDER BY created_at DESC LIMIT 1').get(awb, tmsKeyHash));
    },

    // ---------- messages ----------
    addMessage(conversationId, sender, text, textMasked) {
      const t = nowIso();
      db.prepare('INSERT INTO messages (conversation_id, sender, text, text_masked, created_at) VALUES (?, ?, ?, ?, ?)').run(conversationId, sender, text, textMasked, t);
      changed(conversationId, 'message');
      return t;
    },
    getMessages(conversationId, { afterId = 0 } = {}) {
      return db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id').all(conversationId, afterId);
    },

    // ---------- timeline ----------
    addTimeline(awb, conversationId, type, detail = {}) {
      db.prepare('INSERT INTO timeline (awb, conversation_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?)').run(awb, conversationId, type, json(detail), nowIso());
      changed(conversationId, 'timeline');
    },
    getTimeline(awb) {
      return db.prepare('SELECT * FROM timeline WHERE awb = ? ORDER BY id').all(awb).map((r) => ({ ...r, detail: parse(r.detail, {}) }));
    },

    // ---------- TMS write ledger (idempotency) ----------
    getWrite(key) {
      const r = db.prepare('SELECT * FROM tms_writes WHERE idempotency_key = ?').get(key);
      return r ? { ...r, payload: parse(r.payload) } : null;
    },
    beginWrite(key, { awb, action, payload }) {
      const t = nowIso();
      db.prepare(`INSERT INTO tms_writes (idempotency_key, awb, action, payload, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)
        ON CONFLICT(idempotency_key) DO UPDATE SET status = CASE WHEN status = 'succeeded' THEN status ELSE 'pending' END, updated_at = excluded.updated_at`)
        .run(key, awb, action, json(payload), t, t);
    },
    recordWriteAttempt(key, error = null) {
      db.prepare('UPDATE tms_writes SET attempts = attempts + 1, last_error = ?, updated_at = ? WHERE idempotency_key = ?').run(error, nowIso(), key);
    },
    finishWrite(key, status, { reconciled = false, error = null } = {}) {
      db.prepare('UPDATE tms_writes SET status = ?, reconciled = ?, last_error = COALESCE(?, last_error), updated_at = ? WHERE idempotency_key = ?').run(status, reconciled ? 1 : 0, error, nowIso(), key);
    },
    listWrites(awb) {
      return db.prepare('SELECT * FROM tms_writes WHERE awb = ? ORDER BY created_at').all(awb).map((r) => ({ ...r, payload: parse(r.payload) }));
    },

    // ---------- NDR events ----------
    /** Stores a new NDR event from the TMS at address `tms`. Returns true only if it is new. */
    insertNdrEvent(e, tms = null) {
      const eventId = e.ndr_id || e.event_id;
      const r = db.prepare('INSERT OR IGNORE INTO ndr_events (event_id, awb, reason_code, attempt, raw, received_at, tms) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(eventId, e.awb, e.reason_code || null, e.attempt_no || e.attempt_number || 1, json(e), nowIso(), tms);
      // Events saved before we noted the TMS address get it the next time that TMS lists them.
      if (r.changes === 0 && tms) db.prepare('UPDATE ndr_events SET tms = ? WHERE event_id = ? AND tms IS NULL').run(tms, eventId);
      return r.changes > 0;
    },
    /** Queued NDR events, oldest first. `tms` keeps only the events from that TMS address. */
    listNdrEvents({ pending = false, limit = 100, tms = null } = {}) {
      const where = [];
      const args = [];
      if (pending) where.push('conversation_id IS NULL');
      if (tms) { where.push('tms = ?'); args.push(tms); }
      const sql = `SELECT * FROM ndr_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY received_at, event_id LIMIT ?`;
      return db.prepare(sql).all(...args, limit).map((r) => ({ ...r, raw: parse(r.raw) }));
    },
    linkNdrEvent(eventId, conversationId) {
      db.prepare('UPDATE ndr_events SET conversation_id = ? WHERE event_id = ?').run(conversationId, eventId);
    },
    /** Takes a queued event for starting. False if it was already taken (two clicks, or a click
     *  while the poller starts it), so one customer never gets two first messages. */
    claimNdrEvent(eventId) {
      return db.prepare("UPDATE ndr_events SET conversation_id = 'starting' WHERE event_id = ? AND conversation_id IS NULL").run(eventId).changes === 1;
    },
    /** After a restart, events that were half-way through starting go back in the queue. */
    releaseStartingNdrEvents() {
      db.prepare("UPDATE ndr_events SET conversation_id = NULL WHERE conversation_id = 'starting'").run();
    },
    countNdrEvents(tms = null) {
      if (tms) return db.prepare('SELECT COUNT(*) AS total, SUM(conversation_id IS NULL) AS pending FROM ndr_events WHERE tms = ?').get(tms);
      return db.prepare('SELECT COUNT(*) AS total, SUM(conversation_id IS NULL) AS pending FROM ndr_events').get();
    },

    // ---------- LLM usage ----------
    addLlmUsage(conversationId, model, inputTokens, outputTokens, costInr) {
      db.prepare('INSERT INTO llm_usage (conversation_id, model, input_tokens, output_tokens, cost_inr, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(conversationId, model, inputTokens, outputTokens, costInr, nowIso());
    },

    // ---------- opt-outs ----------
    isOptedOut(phone) {
      return !!phone && !!db.prepare('SELECT 1 FROM opt_outs WHERE phone = ?').get(phone);
    },
    optOut(phone) {
      if (phone) db.prepare('INSERT OR IGNORE INTO opt_outs (phone, created_at) VALUES (?, ?)').run(phone, nowIso());
    },

    // ---------- key/value ----------
    getKv(k) { return db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v ?? null; },
    setKv(k, v) { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v); },
  };
  return repo;
}
