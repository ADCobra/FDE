// Ops console (M5). Plain JavaScript, no build step.
// Polls the ops API every few seconds so the list, metrics and open chat stay live.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (path, opts = {}) => {
  const res = await fetch(`/api/ops${path}`, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};
const LANG = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil', tanglish: 'Tanglish' };
const SPEECH_LANG = { en: 'en-IN', hi: 'hi-IN', hinglish: 'hi-IN', ta: 'ta-IN', tanglish: 'ta-IN' };
const REASON = { unreachable: 'Unreachable', address: 'Address issue', not_ordered: 'Not ordered', refused: 'Refused', cod: 'Cash not ready', other: 'Other' };
const ago = (iso) => {
  if (!iso) return '';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const dur = (s) => (s == null ? '–' : s < 90 ? `${Math.round(s)}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);
const inr = (n) => (n == null ? '–' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const pill = (status) => `<span class="pill st-${esc(status)}">${esc(status.replace('_', ' '))}</span>`;

function toast(text) {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.append(t); }
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2500);
}

let selectedId = null;
let activeTab = 'timeline';
let lastDetail = null;

// ---------- header + metrics ----------
async function loadConfig() {
  const c = await api('/config');
  $('#badges').innerHTML = [
    `<span class="badge">TMS: ${esc(c.tms_base_url)}</span>`,
    `<span class="badge ${c.llm ? 'on' : 'off'}">LLM: ${c.llm ? esc(c.llm_model) : 'off (rules)'}</span>`,
    `<span class="badge ${c.eval_hooks ? 'on' : 'off'}">Eval hooks: ${c.eval_hooks ? 'on' : 'off'}</span>`,
    `<span class="badge ${c.voice ? 'on' : ''}">Voice: ${c.voice ? 'Twilio' : 'simulated'}</span>`,
  ].join('');
  const brands = await api('/brands');
  $('#fBrand').innerHTML = '<option value="">All brands</option>' + brands.filter((b) => b.id !== 'default').map((b) => `<option value="${esc(b.id)}">${esc(b.display_name)}</option>`).join('');
}

async function loadMetrics() {
  const m = await api('/metrics');
  const tiles = [
    ['Contacted', m.contacted, `${m.reply_rate_pct}% replied`],
    ['Resolved', m.resolved, `${m.rto_confirmed} RTO confirmed`],
    ['Rescued', `${m.rescued_pct}%`, `${m.rescued} shipments`, true],
    ['Needs human', m.needs_human, `${m.active} active`],
    ['Time to resolve', dur(m.time_to_resolve_median_s), `median · avg ${dur(m.time_to_resolve_avg_s)}`],
    ['RTO cost avoided', inr(m.rto_cost_avoided_inr), 'at ₹175 / RTO', true],
    ['LLM ₹ / rescue', inr(m.cost_per_rescue_inr), `${m.llm.calls} calls · ${inr(m.llm.cost_inr)}`],
    ['TMS writes', m.tms_writes.succeeded, `${m.tms_writes.reconciled_after_lost_response} lost responses reconciled`],
    ['Opted out', m.opted_out, `${m.closed_abusive} abusive · ${m.no_response} no reply`],
  ];
  $('#metrics').innerHTML = tiles.map(([k, v, s, hl]) => `<div class="tile ${hl ? 'hl' : ''}"><div class="k">${k}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`).join('');
  const q = m.ndr_queue || {};
  $('#queue').textContent = `NDR queue: ${q.total || 0} events received from TMS · ${q.pending || 0} waiting to be contacted`;
  const max = Math.max(1, ...m.by_reason.map((r) => r.contacted));
  $('#breakdown') && ($('#breakdown').innerHTML = m.by_reason.length ? '<h4>Outcomes by failure reason</h4>' + m.by_reason.map((r) => `
    <div class="bar-row"><span>${esc(REASON[r.reason] || r.reason)}</span>
      <div class="bar" title="rescued / RTO / open"><i style="width:${(r.rescued / max) * 100}%;background:var(--green)"></i><i style="width:${(r.rto / max) * 100}%;background:var(--violet)"></i><i style="width:${((r.contacted - r.rescued - r.rto) / max) * 100}%;background:#cdd3e3"></i></div>
      <span>${r.rescued}/${r.contacted} saved</span></div>`).join('') : '');
}

// ---------- list ----------
async function loadList() {
  const params = new URLSearchParams();
  for (const [id, key] of [['#fQ', 'q'], ['#fStatus', 'status'], ['#fReason', 'reason'], ['#fLang', 'language'], ['#fBrand', 'brand']]) if ($(id).value) params.set(key, $(id).value);
  const rows = await api(`/conversations?${params}`);
  $('#list').innerHTML = rows.length ? rows.map((c) => `
    <div class="row ${c.id === selectedId ? 'sel' : ''}" data-id="${esc(c.id)}">
      <span class="who">${esc(c.customer)} · <span style="font-weight:400">${esc(c.awb)}</span></span>
      ${pill(c.status)}
      <span class="meta"><span>${esc(REASON[c.reason] || c.reason)}</span><span>${esc(LANG[c.language] || c.language)}</span><span>${esc(c.brand)}</span><span>${esc(c.city || '')}</span>
      ${c.outcome ? `<span>→ ${esc(c.outcome)}</span>` : ''}${c.mode === 'human' ? '<span class="human">HUMAN</span>' : ''}<span>${ago(c.updated_at)}</span></span>
    </div>`).join('') : '<p class="empty">No conversations match. Click “Start next 5 NDRs” to contact customers.</p>';
}

// ---------- detail ----------
function timelineClass(type) {
  if (/rescued|succeeded|reconciled|confirmed$/.test(type)) return 'good';
  if (/failed|abusive|blocked/.test(type)) return 'bad';
  if (/human|reminder|voice|opted|no_response|dedup/.test(type)) return 'warn';
  return '';
}

function renderTab(d) {
  const body = $('[data-f=tabBody]');
  if (activeTab === 'timeline') {
    body.innerHTML = `<div class="tl">${d.timeline.map((e) => `<div class="tl-item ${timelineClass(e.type)}"><b>${esc(e.type.replaceAll('_', ' '))}</b><span>${new Date(e.created_at).toLocaleTimeString()} ${e.detail && Object.keys(e.detail).length ? '· ' + esc(JSON.stringify(e.detail).slice(0, 160)) : ''}</span></div>`).join('')}</div>`;
  } else if (activeTab === 'shipment') {
    const s = d.shipment;
    body.innerHTML = `
      <h4>Shipment</h4><dl class="kv"><dt>AWB</dt><dd>${esc(s.awb)}</dd><dt>Order</dt><dd>${esc(s.orderId)}</dd><dt>Brand</dt><dd>${esc(s.brand)}</dd>
      <dt>Payment</dt><dd>${esc(s.paymentMode)} ₹${esc(s.codAmount)}</dd><dt>Customer</dt><dd>${esc(s.customer.name)} · ${esc(s.customer.phone)}</dd>
      <dt>Address</dt><dd>${esc(s.address.line1)}, ${esc(s.address.city)} ${esc(s.address.pincode)}</dd><dt>NDR</dt><dd>${esc(s.ndr.reasonCode)} (attempt ${esc(s.ndr.attempt)})</dd></dl>
      <h4>Agent state</h4><dl class="kv"><dt>State</dt><dd>${esc(d.state)}</dd><dt>Mode</dt><dd>${esc(d.mode)}</dd></dl>
      <h4>Draft outcome</h4><pre>${esc(JSON.stringify(d.draft, null, 2))}</pre>
      <h4>Written outcome</h4><pre>${esc(JSON.stringify(d.outcome, null, 2) || 'none yet')}</pre>
      <button class="ghost" data-a="tmsState">Check live TMS state</button><pre data-f="tmsState" hidden></pre>`;
  } else {
    body.innerHTML = d.writes.length ? d.writes.map((w) => `<div class="write"><b>${esc(w.action)}</b> ${pill(w.status === 'succeeded' ? 'resolved' : w.status === 'failed' ? 'closed_abusive' : 'active').replace(/>[^<]+</, `>${esc(w.status)}<`)}
      <div>attempts: ${w.attempts}${w.reconciled ? ' · <b>reconciled</b> (response was lost, write found on shipment)' : ''}</div>
      <div style="color:var(--muted)">key: ${esc(w.idempotency_key)}</div><pre>${esc(JSON.stringify(w.payload))}</pre></div>`).join('') : '<p class="empty">No TMS writes yet.</p>';
  }
}

function renderDetail(d, { keepScroll = false } = {}) {
  const root = $('#detail');
  if (!root.querySelector('.detail-head') || root.dataset.id !== d.id) {
    root.innerHTML = '';
    root.append($('#detailTpl').content.cloneNode(true));
    root.dataset.id = d.id;
    bindDetail(root);
    keepScroll = false;
  }
  $('[data-f=title]', root).textContent = `${d.customer} · ${d.awb}`;
  $('[data-f=sub]', root).innerHTML = `${pill(d.status)} <span>${esc(REASON[d.reason] || d.reason)}</span><span>${esc(LANG[d.language])}</span><span>${esc(d.brand)}</span><span>${esc(d.phone)}</span><span>channel: ${esc(d.channel)}</span>${d.mode === 'human' ? '<span class="human">HUMAN HANDLING</span>' : '<span>🤖 agent handling</span>'}`;
  $('[data-f=chatLink]', root).href = `/chat/${encodeURIComponent(d.id)}`;
  $('[data-a=takeover]', root).hidden = d.mode === 'human';
  $('[data-a=release]', root).hidden = d.mode !== 'human';
  const chat = $('[data-f=chat]', root);
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
  chat.innerHTML = d.messages.map((m) => `<div class="msg ${esc(m.sender)}">${esc(m.text)}<small>${esc(m.sender)} · ${new Date(m.created_at).toLocaleTimeString()}</small></div>`).join('');
  if (!keepScroll || atBottom) chat.scrollTop = chat.scrollHeight;
  renderTab(d);
}

function bindDetail(root) {
  root.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      activeTab = tab.dataset.tab;
      root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b === tab));
      if (lastDetail) renderTab(lastDetail);
      return;
    }
    const digit = e.target.closest('[data-digit]');
    if (digit) {
      const r = await api(`/conversations/${selectedId}/voice-digit`, { method: 'POST', body: { digit: digit.dataset.digit } });
      toast(r.ok ? `Keypad ${digit.dataset.digit} → ${r.action}` : 'Conversation already closed');
      return refreshDetail();
    }
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    const id = selectedId;
    try {
      switch (btn.dataset.a) {
        case 'takeover': await api(`/conversations/${id}/takeover`, { method: 'POST', body: { by: 'ops' } }); toast('You are handling this chat'); break;
        case 'release': await api(`/conversations/${id}/release`, { method: 'POST' }); toast('Agent is handling this chat again'); break;
        case 'reminder': await api(`/conversations/${id}/reminder`, { method: 'POST' }); toast('Reminder sent'); break;
        case 'close': if (confirm('Close this conversation?')) await api(`/conversations/${id}/close`, { method: 'POST' }); break;
        case 'voice': {
          const r = await api(`/conversations/${id}/voice-call`, { method: 'POST' });
          $('[data-f=voiceBox]', root).hidden = false;
          $('[data-f=voiceScript]', root).textContent = r.script;
          $('[data-f=voiceMode]', root).textContent = r.simulated ? '(simulated: play it, then press the digit the customer chose)' : `(Twilio call ${r.call_sid})`;
          break;
        }
        case 'play': {
          const u = new SpeechSynthesisUtterance($('[data-f=voiceScript]', root).textContent);
          u.lang = SPEECH_LANG[lastDetail?.language] || 'en-IN';
          speechSynthesis.cancel();
          speechSynthesis.speak(u);
          break;
        }
        case 'tmsState': {
          const s = await api(`/tms/shipments/${encodeURIComponent(lastDetail.awb)}`);
          const pre = $('[data-f=tmsState]', root);
          pre.hidden = false;
          pre.textContent = JSON.stringify({ status: s.status, payment_mode: s.payment_mode, address: s.address, reattempts: s.reattempts }, null, 2);
          return;
        }
      }
    } catch (err) { toast(err.message); }
    refreshDetail();
    loadList();
  });
  $('[data-f=composer]', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = e.target.querySelector('input');
    if (!input.value.trim()) return;
    await api(`/conversations/${selectedId}/messages`, { method: 'POST', body: { text: input.value } });
    input.value = '';
    refreshDetail();
  });
}

async function refreshDetail(opts) {
  if (!selectedId) return;
  lastDetail = await api(`/conversations/${selectedId}`);
  renderDetail(lastDetail, opts);
}

// ---------- events ----------
$('#list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  selectedId = row.dataset.id;
  document.querySelectorAll('.row').forEach((r) => r.classList.toggle('sel', r === row));
  refreshDetail();
});
for (const id of ['#fQ', '#fStatus', '#fReason', '#fLang', '#fBrand']) $(id).addEventListener('input', loadList);
$('#btnPoll').onclick = async () => { const r = await api('/ingest/poll', { method: 'POST' }); toast(`Polled TMS: ${r.added} new of ${r.seen} events`); loadMetrics(); };
$('#btnStart').onclick = async () => { const r = await api('/ingest/start', { method: 'POST', body: { count: 5 } }); toast(`Started ${r.started.length} conversations`); loadList(); loadMetrics(); };
$('#btnTick').onclick = async () => { await api('/scheduler/tick', { method: 'POST' }); toast('Follow-ups checked'); loadList(); refreshDetail(); };

loadConfig().catch(console.error);
loadMetrics().catch(console.error);
loadList().catch(console.error);
setInterval(() => { loadMetrics().catch(() => {}); loadList().catch(() => {}); refreshDetail({ keepScroll: true }).catch(() => {}); }, 3000);
