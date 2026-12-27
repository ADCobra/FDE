// Ops metrics (M5): contacted, resolved, rescued %, time to resolve, plus
// breakdowns and the ₹ cost per rescued shipment (G1).
import { config } from './config.js';
import { variantStats } from './agent/experiments.js';

export function computeMetrics(db) {
  const q = (sql, ...args) => db.raw.prepare(sql).all(...args);
  const one = (sql, ...args) => db.raw.prepare(sql).get(...args);

  const contacted = one('SELECT COUNT(*) AS n FROM conversations').n;
  const replied = one('SELECT COUNT(*) AS n FROM conversations WHERE last_customer_at IS NOT NULL').n;
  const byStatus = Object.fromEntries(q('SELECT status, COUNT(*) AS n FROM conversations GROUP BY status').map((r) => [r.status, r.n]));
  const rescued = byStatus.resolved || 0;
  const rto = byStatus.rto_confirmed || 0;
  const resolved = rescued + rto;

  const durations = q(`SELECT (julianday(resolved_at) - julianday(created_at)) * 86400 AS s FROM conversations
    WHERE status IN ('resolved','rto_confirmed') AND resolved_at IS NOT NULL ORDER BY s`).map((r) => r.s);
  const median = durations.length ? durations[Math.floor(durations.length / 2)] : null;
  const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;

  const outcomes = Object.fromEntries(q(`SELECT json_extract(outcome, '$.type') AS t, COUNT(*) AS n FROM conversations
    WHERE status IN ('resolved','rto_confirmed') GROUP BY t`).map((r) => [r.t, r.n]));
  const byReason = q(`SELECT reason, COUNT(*) AS contacted, SUM(status = 'resolved') AS rescued, SUM(status = 'rto_confirmed') AS rto
    FROM conversations GROUP BY reason ORDER BY contacted DESC`);
  const byLanguage = q(`SELECT language, COUNT(*) AS contacted, SUM(status = 'resolved') AS rescued FROM conversations GROUP BY language ORDER BY contacted DESC`);

  // Per brand: rescued %, ₹ RTO cost avoided, LLM spend and the net saving.
  const byBrand = q(`SELECT c.brand, COUNT(*) AS contacted, SUM(c.status = 'resolved') AS rescued, SUM(c.status = 'rto_confirmed') AS rto,
      SUM(c.mode = 'human' AND c.status IN ('active','needs_human')) AS with_human,
      COALESCE((SELECT SUM(u.cost_inr) FROM llm_usage u JOIN conversations c2 ON c2.id = u.conversation_id WHERE c2.brand = c.brand), 0) AS llm_inr
    FROM conversations c GROUP BY c.brand ORDER BY contacted DESC`).map((b) => {
    const saved = b.rescued * config.rtoCostInr;
    return {
      ...b,
      rescued_pct: b.contacted ? Math.round((b.rescued / b.contacted) * 1000) / 10 : 0,
      rto_cost_avoided_inr: saved,
      llm_inr: Math.round(b.llm_inr * 100) / 100,
      net_saved_inr: Math.round((saved - b.llm_inr) * 100) / 100,
    };
  });

  const llm = one('SELECT COALESCE(SUM(cost_inr), 0) AS inr, COALESCE(SUM(input_tokens), 0) AS inTok, COALESCE(SUM(output_tokens), 0) AS outTok, COUNT(*) AS calls FROM llm_usage');
  const writes = one(`SELECT COUNT(*) AS total, SUM(status = 'succeeded') AS ok, SUM(status = 'failed') AS failed, SUM(reconciled) AS reconciled, SUM(attempts) AS attempts FROM tms_writes`);

  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const r2 = (n) => Math.round(n * 100) / 100;

  // ₹ cost per rescued shipment = ALL spend (also on chats that didn't rescue) / rescues.
  // LLM: real token counts × model price. WhatsApp: one paid template to open each
  // chat plus one per reminder. Voice: per call placed.
  const followUps = one('SELECT SUM(reminder_sent_at IS NOT NULL) AS reminders, SUM(voice_called_at IS NOT NULL) AS calls FROM conversations');
  const waInr = (contacted + (followUps.reminders || 0)) * config.channelCost.waTemplateInr;
  const voiceInr = (followUps.calls || 0) * config.channelCost.voiceCallInr;
  const totalInr = llm.inr + waInr + voiceInr;
  const per = (x) => (rescued ? r2(x / rescued) : null);
  const cost = {
    llm_inr: r2(llm.inr), whatsapp_inr: r2(waInr), voice_inr: r2(voiceInr), total_inr: r2(totalInr),
    whatsapp_templates: contacted + (followUps.reminders || 0), voice_calls: followUps.calls || 0,
    per_rescue_inr: { llm: per(llm.inr), whatsapp: per(waInr), voice: per(voiceInr), total: per(totalInr) },
    tokens_per_rescue: rescued ? Math.round((llm.inTok + llm.outTok) / rescued) : null,
    rto_cost_avoided_per_rupee: totalInr ? Math.round((rescued * config.rtoCostInr) / totalInr) : null,
    assumptions: { wa_template_inr: config.channelCost.waTemplateInr, voice_call_inr: config.channelCost.voiceCallInr, rto_cost_inr: config.rtoCostInr },
  };
  // For the console charts (idea 16): chats and rescues per day (IST), last 14 days.
  const daily = q(`SELECT date(created_at, '+330 minutes') AS day, COUNT(*) AS contacted, SUM(status = 'resolved') AS rescued
    FROM conversations WHERE created_at >= datetime('now', '-14 days') GROUP BY day ORDER BY day`)
    .map((d) => ({ ...d, rescued: d.rescued || 0, rescued_pct: pct(d.rescued || 0, d.contacted) }));
  const fb = one("SELECT SUM(feedback = 'up') AS up, SUM(feedback = 'down') AS down, SUM(feedback_asked_at IS NOT NULL) AS asked FROM conversations");
  return {
    contacted,
    daily,
    feedback: { up: fb.up || 0, down: fb.down || 0, asked: fb.asked || 0 },
    ab_test: variantStats(db),
    scheduled: byStatus.scheduled || 0,
    replied,
    reply_rate_pct: pct(replied, contacted),
    resolved,
    rescued,
    rto_confirmed: rto,
    rescued_pct: pct(rescued, contacted),
    needs_human: byStatus.needs_human || 0,
    active: byStatus.active || 0,
    opted_out: byStatus.opted_out || 0,
    no_response: one("SELECT COUNT(*) AS n FROM conversations WHERE json_extract(outcome, '$.no_reply') = 1").n, // handed to ops after one reminder
    closed_abusive: byStatus.closed_abusive || 0,
    time_to_resolve_median_s: median,
    time_to_resolve_avg_s: avg,
    outcomes,
    by_reason: byReason,
    by_language: byLanguage,
    by_brand: byBrand,
    llm: { calls: llm.calls, input_tokens: llm.inTok, output_tokens: llm.outTok, cost_inr: Math.round(llm.inr * 100) / 100 },
    cost_per_rescue_inr: rescued ? Math.round((llm.inr / rescued) * 100) / 100 : null,
    cost,
    rto_cost_avoided_inr: rescued * config.rtoCostInr,
    tms_writes: { total: writes.total || 0, succeeded: writes.ok || 0, failed: writes.failed || 0, reconciled_after_lost_response: writes.reconciled || 0, attempts: writes.attempts || 0 },
    ndr_queue: db.countNdrEvents(config.tms.baseUrl),
  };
}
