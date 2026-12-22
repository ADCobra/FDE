// The agent orchestrator: glue between the TMS, the understanding layer
// (rules + optional LLM), the policy state machine, the templates and storage.
//
//   NDR event ──> startConversation() ──> opening message
//   customer msg ──> handleCustomerMessage()
//                      ├─ safety (STOP / abuse / takeover)
//                      ├─ understand (rules, then LLM on masked text)
//                      ├─ pincode check (TMS / local)
//                      ├─ policy.decide()
//                      ├─ execute() -> idempotent TMS write-back   (on YES)
//                      └─ render replies in the customer's language
import crypto from 'node:crypto';
import { config } from '../config.js';
import { hashKey } from '../db.js';
import { brandConfig } from '../brands.js';
import { tmsClientFor } from '../tms/client.js';
import { normalizeShipment } from '../tms/normalize.js';
import { idempotentWrite, makeIdempotencyKey } from '../tms/writeback.js';
import { understandRules } from './nlu.js';
import { understandWithLlm, mergeUnderstanding, costInr } from './llm.js';
import { decide, normalizeReason, OPENINGS, nextDeliveryDate } from './policy.js';
import { render, renderMenu, hasTemplate } from './templates.js';
import { nextLanguage, constrainLanguage, LANGUAGES } from './language.js';
import { maskPii, guardReply } from './safety.js';
import { checkPincode } from './pincode.js';
import { istDate } from '../util/time.js';
import { log } from '../util/log.js';

const RESCUE_TYPES = ['reschedule', 'address', 'prepaid'];
const CLOSED_STATUSES = ['resolved', 'rto_confirmed', 'opted_out', 'closed_abusive', 'closed'];

export function createOrchestrator({ db, tmsOptions = {}, now = () => new Date(), voice = null }) {
  // Raw TMS keys are kept so write-backs after a restart still work.
  const rememberKey = (apiKey) => { const h = hashKey(apiKey); db.setKv(`tmskey:${h}`, apiKey); return h; };
  const tmsForConv = (conv) => {
    const apiKey = db.getKv(`tmskey:${conv.tms_key_hash}`);
    return tmsClientFor(apiKey, { baseUrl: config.tms.baseUrl, maxRetries: config.tms.maxRetries, timeoutMs: config.tms.timeoutMs, ...tmsOptions });
  };
  const today = () => istDate(now());
  const writesPaused = (brand) => db.getKv('writes_paused:*') === 'true' || db.getKv(`writes_paused:${brand}`) === 'true';

  // ---------- message helpers ----------
  function namesOf(conv) {
    return [conv.shipment?.customer?.name];
  }

  function varsFor(conv, extra = {}) {
    const s = conv.shipment;
    const brand = brandConfig(conv.brand);
    const name = String(s.customer?.name || '').split(' ')[0] || '';
    return {
      name,
      brand: brand.display_name,
      awb: s.awb,
      amount: s.codAmount,
      // The TMS creates the real payment link when we switch to prepaid; ours is a demo fallback.
      payLink: s.paymentLink || `${config.publicUrl}/pay/${encodeURIComponent(s.awb)}`,
      menu: renderMenu(conv.language, brand.allowed_actions),
      ...extra,
    };
  }

  function renderReply(conv, { key, vars }) {
    const brand = brandConfig(conv.brand);
    const v = varsFor(conv, vars);
    if (key.startsWith('opening_')) v.greet = render(brand.tone === 'formal' ? 'greet_formal' : 'greet_friendly', conv.language, v);
    const text = render(key, conv.language, v);
    const { blocked } = guardReply(text, { allowed: key === 'no_promise' });
    if (blocked) {
      log.warn('reply blocked by safety guard', { key });
      db.addTimeline(conv.awb, conv.id, 'safety_reply_blocked', { key });
      return render('no_promise', conv.language, v);
    }
    return text;
  }

  function sendAgent(conv, text, sender = 'agent') {
    const t = db.addMessage(conv.id, sender, text, maskPii(text, { names: namesOf(conv) }));
    db.updateConversation(conv.id, { last_agent_at: t });
    db.addTimeline(conv.awb, conv.id, 'message_out', { sender, preview: maskPii(text, { names: namesOf(conv) }).slice(0, 120) });
    return text;
  }

  // ---------- starting a conversation ----------
  /**
   * Starts the right conversation for an NDR. `shipmentRaw` comes from the TMS,
   * `ndrEvent` is optional (the shipment's own ndr block is used otherwise).
   */
  function startConversation({ shipmentRaw, ndrEvent = null, apiKey, channel = 'webchat' }) {
    const shipment = normalizeShipment(shipmentRaw, ndrEvent);
    const tmsKeyHash = rememberKey(apiKey);
    const brand = brandConfig(shipment.brand);
    const reason = normalizeReason(shipment.ndr.reasonCode, shipment.ndr.reasonText);

    // Opt-out has two levels:
    // 1. The TMS flag on this shipment (set by the /opt-out endpoint): always respected.
    // 2. Our own list of phones that said STOP: respected for messages WE start
    //    (the NDR poller/webhook), so one STOP silences every order for that number.
    //    An eval or ops start names one AWB on purpose, so only the TMS flag counts
    //    there. (In the sandbox every NDR of a tenant shares one phone number, so a
    //    phone-level block would wrongly silence every later test chat.)
    if (shipment.optedOut) db.optOut(shipment.customer.phone); // remember it for outreach too
    const phoneBlocked = channel !== 'eval' && db.isOptedOut(shipment.customer.phone);
    if (shipment.optedOut || phoneBlocked) {
      db.addTimeline(shipment.awb, null, 'skipped_opted_out', {});
      return { conversation: null, messages: [], skipped: 'opted_out' };
    }
    // A newer NDR for the same shipment replaces any open conversation.
    const open = db.findActiveConversation(shipment.awb, tmsKeyHash);
    if (open) {
      db.updateConversation(open.id, { status: 'closed', state: 'closed' });
      db.addTimeline(open.awb, open.id, 'conversation_superseded', {});
    }

    const opening = OPENINGS[reason];
    const language = constrainLanguage(LANGUAGES.includes(shipment.customer.language) ? shipment.customer.language : 'en', brand.languages);
    const conv = db.createConversation({
      id: `cv_${crypto.randomBytes(6).toString('hex')}`,
      awb: shipment.awb,
      tmsKeyHash,
      brand: shipment.brand,
      reason,
      reasonCode: shipment.ndr.reasonCode,
      ndrAttempt: shipment.ndr.attempt,
      language,
      state: opening.state,
      draft: opening.draft,
      shipment,
      customerPhone: shipment.customer.phone,
      channel,
    });
    db.addTimeline(conv.awb, conv.id, 'conversation_started', { reason, reason_code: shipment.ndr.reasonCode, language, brand: brand.id });
    const text = sendAgent(conv, renderReply(conv, { key: opening.template, vars: {} }));
    return { conversation: db.getConversation(conv.id), messages: [text] };
  }

  /** Eval hook / manual start: reads the NDR for `awb` from the TMS using `apiKey`. */
  async function startFromTms({ awb, apiKey, channel = 'webchat' }) {
    const tms = tmsClientFor(apiKey, { baseUrl: config.tms.baseUrl, maxRetries: config.tms.maxRetries, timeoutMs: config.tms.timeoutMs, ...tmsOptions });
    // The shipment has the current address and status; the NDR event has the
    // reason and the customer (name, phone, language). We need both.
    const shipmentRaw = await tms.getShipment(awb);
    const ndrEvent = await tms.getNdrForAwb(awb).catch((err) => { log.warn('could not read NDR event', { awb, error: err.message }); return null; });
    db.addTimeline(awb, null, 'ndr_received', { source: 'tms_read', ndr_id: ndrEvent?.ndr_id, reason_code: ndrEvent?.reason_code });
    return startConversation({ shipmentRaw, ndrEvent, apiKey, channel });
  }

  // ---------- understanding ----------
  async function understand(conv, text) {
    const ctx = { today: today(), state: conv.state };
    const rules = { ...understandRules(text, ctx), rawText: text };
    if (rules.stop) return rules;
    const masked = maskPii(text, { names: namesOf(conv) });
    const last = db.getMessages(conv.id).filter((m) => m.sender !== 'customer').at(-1);
    const llm = await understandWithLlm(masked, { today: ctx.today, reason: conv.reason, lastQuestion: last?.text_masked });
    if (llm?.usage) db.addLlmUsage(conv.id, llm.model, llm.usage.input_tokens, llm.usage.output_tokens, costInr(llm.model, llm.usage));
    const u = mergeUnderstanding(rules, llm?.result, ctx.today);
    if (u.pincode) u.pincodeStatus = await checkPincode(u.pincode, tmsForConv(conv));
    return u;
  }

  // ---------- the main entry point ----------
  /** Handles one customer message and returns the agent's reply texts. */
  async function handleCustomerMessage(convId, text) {
    let conv = db.getConversation(convId);
    if (!conv) throw Object.assign(new Error('conversation not found'), { status: 404 });
    const masked = maskPii(text, { names: namesOf(conv) });
    const t = db.addMessage(conv.id, 'customer', text, masked);
    db.updateConversation(conv.id, { last_customer_at: t });
    db.addTimeline(conv.awb, conv.id, 'message_in', { preview: masked.slice(0, 120) });
    log.info('customer message', { conversation: conv.id, text: masked });

    // Silence cases: opted out, closed for abuse, or a human has taken over.
    if (['opted_out', 'closed_abusive'].includes(conv.status)) return [];
    if (conv.mode === 'human') return [];
    if (conv.status === 'no_response') {
      db.updateConversation(conv.id, { status: 'active' });
      db.addTimeline(conv.awb, conv.id, 'conversation_reopened', {});
      conv = db.getConversation(conv.id);
    }

    const brand = brandConfig(conv.brand);
    const language = nextLanguage(conv.language, text, brand.languages);
    if (language !== conv.language) {
      db.updateConversation(conv.id, { language });
      db.addTimeline(conv.awb, conv.id, 'language_changed', { from: conv.language, to: language });
      conv = db.getConversation(conv.id);
    }

    if (CLOSED_STATUSES.includes(conv.status)) {
      const u = understandRules(text, { today: today() });
      if (u.stop) {
        db.optOut(conv.customer_phone);
        await optOutInTms(conv);
        db.updateConversation(conv.id, { status: conv.status === 'resolved' || conv.status === 'rto_confirmed' ? conv.status : 'opted_out' });
        db.addTimeline(conv.awb, conv.id, 'opted_out', {});
        return [sendAgent(conv, renderReply(conv, { key: 'optout_ack', vars: {} }))];
      }
      return [sendAgent(conv, renderReply(conv, { key: 'closed', vars: {} }))];
    }

    const u = await understand(conv, text);
    const result = decide({ conv, u, brand, today: today() });
    const replies = [];
    const updates = { state: result.state, draft: result.draft };

    // Too many messages in a row we couldn't understand -> hand to a human.
    const unclearCount = result.unclear ? conv.unclear_count + 1 : 0;
    updates.unclear_count = unclearCount;
    if (unclearCount >= 3) {
      db.updateConversation(conv.id, { ...updates, status: 'needs_human', mode: 'human' });
      db.addTimeline(conv.awb, conv.id, 'escalated_to_human', { reason: 'not understood 3 times' });
      return [sendAgent(conv, renderReply(conv, { key: 'human_handoff', vars: {} }))];
    }

    if (result.optOut) {
      db.optOut(conv.customer_phone);
      db.addTimeline(conv.awb, conv.id, 'opted_out', {});
      await optOutInTms(conv);
    }
    if (result.status) {
      updates.status = result.status;
      if (result.status === 'closed_abusive') db.addTimeline(conv.awb, conv.id, 'closed_abusive', {});
      if (result.status === 'needs_human') db.addTimeline(conv.awb, conv.id, 'escalated_to_human', { reason: 'customer asked' });
    }
    if (result.mode) updates.mode = result.mode;
    if (result.state === 'await_confirm' && conv.state !== 'await_confirm') {
      db.addTimeline(conv.awb, conv.id, 'outcome_proposed', { draft: result.draft });
    }
    db.updateConversation(conv.id, updates);
    conv = db.getConversation(conv.id);

    for (const r of result.replies) replies.push(sendAgent(conv, renderReply(conv, r)));

    if (result.execute) {
      const executed = await execute(conv);
      for (const r of executed) replies.push(sendAgent(conv, renderReply(db.getConversation(conv.id), r)));
    }
    return replies;
  }

  // ---------- write-back ----------
  // Our slots are MORNING/AFTERNOON/EVENING; the TMS wants lower case.
  const tmsSlot = (slot) => ({ MORNING: 'morning', AFTERNOON: 'afternoon', EVENING: 'evening' }[slot] || 'morning');

  /** The TMS calls for a confirmed outcome, in order: [action, payload]. */
  function writePlan(conv) {
    const d = conv.draft;
    const reattempt = ['reattempt', { date: d.date, slot: tmsSlot(d.slot), note: `NDR rescue (${d.type})` }];
    const withReattempt = (first) => (d.date && d.slot ? [first, reattempt] : [first]);
    switch (d.type) {
      case 'reschedule': return [reattempt];
      case 'address': return withReattempt(['address', { line1: d.line1, landmark: d.landmark || '', city: conv.shipment?.address?.city || '', pincode: d.pincode }]);
      case 'prepaid': return withReattempt(['paymentMode', { mode: 'prepaid' }]);
      case 'rto': return [['rto', { reason: conv.reason === 'not_ordered' ? 'Customer says not ordered' : 'Customer does not want the order' }]];
      default: return [];
    }
  }

  /** STOP: tell the TMS too (POST /opt-out), so no one messages this customer again. */
  async function optOutInTms(conv) {
    try {
      const key = makeIdempotencyKey({ tmsKeyHash: conv.tms_key_hash, awb: conv.awb, action: 'optOut', ndrAttempt: conv.ndr_attempt });
      await idempotentWrite({ tms: tmsForConv(conv), db, awb: conv.awb, action: 'optOut', payload: {}, key, conversationId: conv.id });
    } catch (err) {
      // We still never message them (our own opt-out list); ops can see the failed write and replay it.
      log.error('TMS opt-out failed', { conversation: conv.id, error: err.message });
    }
  }

  /** Writes the confirmed outcome to the TMS. Returns the reply templates to send. */
  async function execute(conv, { source = 'chat' } = {}) {
    const d = conv.draft;
    db.addTimeline(conv.awb, conv.id, 'outcome_confirmed', { type: d.type, source, revision: d.revision || 0 });
    // Kill switch (incident playbook): while write-backs are paused for this brand,
    // the bot's outcomes are held for an ops person to check. Ops writes still go through.
    if (source !== 'ops' && writesPaused(conv.brand)) {
      db.updateConversation(conv.id, { status: 'needs_human', mode: 'human', outcome: { ...d, written: false, held: true } });
      db.addTimeline(conv.awb, conv.id, 'write_held_kill_switch', { type: d.type, note: 'write-backs paused; outcome waits for ops' });
      return [{ key: 'held_for_review', vars: {} }];
    }
    const tms = tmsForConv(conv);
    const writes = [];
    try {
      for (const [action, payload] of writePlan(conv)) {
        const key = makeIdempotencyKey({ tmsKeyHash: conv.tms_key_hash, awb: conv.awb, action, ndrAttempt: conv.ndr_attempt, revision: d.revision || 0 });
        const r = await idempotentWrite({ tms, db, awb: conv.awb, action, payload, key, conversationId: conv.id });
        writes.push({ action, payload, key, ok: r.ok, deduped: r.deduped, reconciled: r.reconciled, attempts: r.attempts });
        if (action === 'paymentMode' && r.shipment?.payment_link) {
          db.updateConversation(conv.id, { shipment: { ...conv.shipment, paymentLink: r.shipment.payment_link } });
        }
      }
    } catch (err) {
      log.error('write-back failed', { conversation: conv.id, error: err.message });
      db.updateConversation(conv.id, { status: 'needs_human', mode: 'human', outcome: { ...d, written: false, error: err.message } });
      db.addTimeline(conv.awb, conv.id, 'escalated_to_human', { reason: 'tms write failed' });
      return [{ key: 'write_failed', vars: {} }];
    }
    const status = RESCUE_TYPES.includes(d.type) ? 'resolved' : 'rto_confirmed';
    db.updateConversation(conv.id, { status, state: 'closed', resolved_at: new Date().toISOString(), outcome: { ...d, written: true, writes, source } });
    db.addTimeline(conv.awb, conv.id, status === 'resolved' ? 'shipment_rescued' : 'rto_confirmed', { type: d.type });
    return [{ key: `done_${d.type}`, vars: { date: d.date, slot: d.slot } }];
  }

  // ---------- follow-ups (scheduler) ----------
  function sendReminder(conv) {
    db.updateConversation(conv.id, { reminder_sent_at: new Date().toISOString() });
    db.addTimeline(conv.awb, conv.id, 'reminder_sent', {});
    return sendAgent(conv, renderReply(conv, { key: 'reminder', vars: {} }));
  }

  async function placeVoiceCall(conv) {
    db.updateConversation(conv.id, { voice_called_at: new Date().toISOString() });
    const script = renderReply(conv, { key: 'voice_script', vars: {} });
    const result = voice ? await voice.call({ conv, script }) : { simulated: true };
    db.addTimeline(conv.awb, conv.id, 'voice_call_placed', { language: conv.language, ...result });
    sendAgent(conv, `📞 ${script}`, 'system');
    return { script, ...result };
  }

  /** Keypad answer from the voice call: 1 = deliver tomorrow, 2 = human, 3 = return. */
  async function handleVoiceDigit(convId, digit) {
    const conv = db.getConversation(convId);
    if (!conv || CLOSED_STATUSES.includes(conv.status)) return { ok: false };
    db.addTimeline(conv.awb, conv.id, 'voice_response', { digit });
    db.addMessage(conv.id, 'customer', `📞 pressed ${digit}`, `📞 pressed ${digit}`);
    if (digit === '2') {
      db.updateConversation(conv.id, { status: 'needs_human', mode: 'human' });
      db.addTimeline(conv.awb, conv.id, 'escalated_to_human', { reason: 'voice keypad' });
      return { ok: true, action: 'human' };
    }
    const draft = digit === '1' ? { type: 'reschedule', date: nextDeliveryDate(today(), brandConfig(conv.brand)), slot: 'MORNING' } : digit === '3' ? { type: 'rto' } : null;
    if (!draft) return { ok: false };
    db.updateConversation(conv.id, { draft });
    const replies = await execute(db.getConversation(conv.id), { source: 'voice' });
    for (const r of replies) sendAgent(conv, renderReply(db.getConversation(conv.id), r));
    return { ok: true, action: draft.type };
  }

  // ---------- ops console actions ----------
  function takeover(convId, by = 'ops') {
    const conv = db.getConversation(convId);
    if (conv.mode === 'human') return;
    db.updateConversation(convId, { mode: 'human', status: conv.status === 'active' ? 'needs_human' : conv.status });
    db.addTimeline(conv.awb, convId, 'human_takeover', { by, note: 'bot paused: no automatic replies, reminders or calls' });
    // Tell the customer a person is here now (shown as a system line in the chat).
    sendAgent(conv, render('ops_joined', conv.language), 'system');
  }
  function release(convId) {
    const conv = db.getConversation(convId);
    if (conv.mode !== 'human') return;
    db.updateConversation(convId, { mode: 'agent', status: conv.status === 'needs_human' ? 'active' : conv.status, unclear_count: 0 });
    db.addTimeline(conv.awb, convId, 'returned_to_agent', { note: 'bot resumed' });
    sendAgent(conv, render('agent_back', conv.language), 'system');
  }
  function opsMessage(convId, text) {
    const conv = db.getConversation(convId);
    if (conv.mode !== 'human') takeover(convId);
    return sendAgent(db.getConversation(convId), text, 'ops');
  }
  function closeByOps(convId, note = '') {
    const conv = db.getConversation(convId);
    db.updateConversation(convId, { status: 'closed', state: 'closed', resolved_at: new Date().toISOString() });
    db.addTimeline(conv.awb, convId, 'closed_by_ops', { note });
  }
  /** Ops can confirm an outcome on the customer's behalf (e.g. after a phone call). */
  /**
   * Ops writes an outcome themselves: a held one, one agreed on a phone call, or a
   * correction of a wrong one (correction: true gives it a new idempotency key).
   */
  async function opsResolve(convId, { correction = false, ...draft } = {}) {
    const before = db.getConversation(convId);
    if (correction) {
      draft.revision = (before.outcome?.revision || 0) + 1;
      db.addTimeline(before.awb, convId, 'outcome_correction', { previous: before.outcome ? { type: before.outcome.type, date: before.outcome.date, slot: before.outcome.slot } : null, revision: draft.revision });
    }
    db.updateConversation(convId, { draft });
    const conv = db.getConversation(convId);
    const replies = await execute(conv, { source: 'ops' });
    for (const r of replies) sendAgent(conv, renderReply(db.getConversation(convId), r), 'ops');
    return db.getConversation(convId);
  }

  /** No reply after the one reminder: the chat goes to the ops desk (the bot stops). */
  function handToOpsNoReply(conv) {
    db.updateConversation(conv.id, { status: 'needs_human', mode: 'human', outcome: { no_reply: true } });
    db.addTimeline(conv.awb, conv.id, 'handed_to_ops', { reason: 'no reply after one reminder' });
  }

  return {
    startConversation, startFromTms, handleCustomerMessage, execute, sendReminder, placeVoiceCall,
    handleVoiceDigit, takeover, release, opsMessage, closeByOps, opsResolve, handToOpsNoReply, renderReply, hasTemplate,
  };
}
