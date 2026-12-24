// Delivery rescue desk (the ops console, M5). Plain JavaScript, no build step.
// The server pushes a small event on every change, and we refresh what's on screen.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (path, opts = {}) => {
  const res = await fetch(`/api/ops${path}`, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};

// ---------- plain words ----------
const LANG = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil', tanglish: 'Tanglish' };
const SPEECH_LANG = { en: 'en-IN', hi: 'hi-IN', hinglish: 'hi-IN', ta: 'ta-IN', tanglish: 'ta-IN' };
const REASON = { unreachable: "Couldn't reach customer", address: 'Address problem', cod: 'Cash not ready', later: 'Asked for a later day', refused: 'Refused at the door', not_ordered: 'Says they didn\'t order', other: 'Other' };
const SLOT = { MORNING: 'morning', AFTERNOON: 'afternoon', EVENING: 'evening', ANY: 'any time' };

const ago = (iso) => {
  if (!iso) return '';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (ymd) => (ymd ? new Date(`${ymd}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
const dur = (s) => (s == null ? '–' : s < 90 ? `${Math.round(s)} sec` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const inr = (n) => (n == null ? '–' : `${n < 0 ? '−' : ''}₹${Math.abs(Number(n)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** One line saying where a chat stands, and a colour class for it. */
function stateOf(c) {
  const o = c.outcome_info || {};
  const type = typeof c.outcome === 'string' ? c.outcome : c.outcome?.type; // the list sends a string, one chat sends the object
  if (c.mode === 'human') return ['You\'re handling this', 'you'];
  if (o.held) return ['Customer agreed: waiting for your approval', 'you'];
  if (c.status === 'needs_human') return [o.no_reply ? 'No reply after a reminder' : 'Asked for a person', 'you'];
  if (c.status === 'resolved') {
    if (type === 'reschedule') return [`Delivery booked · ${day(o.date)}, ${SLOT[o.slot] || ''}`, 'ok'];
    if (type === 'address') return ['Address corrected', 'ok'];
    if (type === 'prepaid') return ['Paying online instead', 'ok'];
    return ['Sorted', 'ok'];
  }
  if (c.status === 'rto_confirmed') return ['Going back to the seller', 'quiet'];
  if (c.status === 'opted_out') return ['Asked us to stop messaging', 'quiet'];
  if (c.status === 'closed_abusive') return ['Closed: customer was abusive', 'bad'];
  if (c.status === 'no_response') return ['Never replied', 'quiet'];
  if (c.status === 'closed') return ['Closed', 'quiet'];
  if (c.reminder_sent_at) return ['Reminder sent, waiting for a reply', ''];
  if (c.last_customer_at) return ['Talking with the bot', ''];
  return ['Waiting for a reply', ''];
}
const needsYou = (c) => stateOf(c)[1] === 'you';
const isDone = (c) => !['active', 'needs_human'].includes(c.status) && c.mode !== 'human';

// What the bot did, in words. Steps not listed here (each message, each HTTP try)
// stay out of this list; they are in "Technical details".
const STEP = {
  ndr_received: ['Failed delivery came in from the TMS'],
  conversation_started: ['Bot sent the first message'],
  outcome_proposed: ['Bot asked the customer to confirm'],
  outcome_confirmed: ['Customer confirmed', 'ok'],
  tms_write_succeeded: ['Saved in the TMS', 'ok'],
  tms_write_reconciled: ['Saved in the TMS (checked after a lost reply)', 'ok'],
  tms_write_deduplicated: ['Already saved, so not sent again'],
  tms_write_failed: ['Could not save in the TMS', 'bad'],
  shipment_rescued: ['Delivery saved', 'ok'],
  rto_confirmed: ['Return to seller confirmed'],
  reminder_sent: ['Reminder sent'],
  voice_call_placed: ['Voice call placed'],
  voice_response: ['Customer answered on the call'],
  handed_to_ops: ['No reply, so passed to the team', 'you'],
  escalated_to_human: ['Customer asked for a person', 'you'],
  human_takeover: ['Team member took over', 'you'],
  returned_to_agent: ['Handed back to the bot'],
  write_held_kill_switch: ['Held for approval (updates paused)', 'you'],
  outcome_correction: ['Booking corrected by the team'],
  opted_out: ['Customer asked us to stop'],
  closed_abusive: ['Chat closed after abuse', 'bad'],
  closed_by_ops: ['Closed by the team'],
  language_changed: ['Switched language'],
  safety_reply_blocked: ['Safety check blocked a reply', 'bad'],
  conversation_superseded: ['Replaced by a newer chat'],
  skipped_opted_out: ['Not contacted: customer had opted out'],
  conversation_reopened: ['Chat reopened'],
};

function toast(text) {
  let t = $('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.append(t); }
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2600);
}
const closeMenus = () => document.querySelectorAll('details.menu[open], details.filters[open]').forEach((d) => d.removeAttribute('open'));
document.addEventListener('click', (e) => { if (!e.target.closest('details')) closeMenus(); });

let selectedId = null;
let lastDetail = null;
let view = 'needs';
let viewChosen = false; // until someone clicks a tab, open the first tab that has chats in it
let rows = [];

// ---------- top: status line and summary ----------
let config = {};
let live = false;
function renderStatusLine() {
  const tms = /localhost|127\.0\.0\.1/.test(config.tms_base_url || '') ? 'the local test TMS' : 'the Dellivery TMS sandbox';
  $('#statusLine').innerHTML = `<span class="dot ${live ? '' : 'off'}"></span>${live ? 'Live' : 'Reconnecting'} · connected to ${tms} · `
    + `${config.llm ? 'AI reading on' : 'rules only (AI off)'} · voice calls ${config.voice ? 'on' : 'simulated'}`;
}
async function loadConfig() {
  config = await api('/config');
  renderStatusLine();
  setPaused(config.writes_paused);
  const brands = await api('/brands');
  $('#fBrand').innerHTML = '<option value="">Any</option>' + brands.filter((b) => b.id !== 'default').map((b) => `<option value="${esc(b.id)}">${esc(b.display_name)}</option>`).join('');
}

async function loadMetrics() {
  const m = await api('/metrics');
  const waiting = m.ndr_queue?.pending || 0;
  $('#summary').innerHTML = m.contacted
    ? `So far: <b>${m.contacted}</b> customers messaged, <b>${m.rescued}</b> deliveries saved (${m.rescued_pct}%), `
      + `<b>${m.needs_human}</b> waiting for you. That's about <b>${inr(m.rto_cost_avoided_inr)}</b> in returns avoided.`
    : `No customers messaged yet. ${waiting ? `${waiting} failed deliveries are waiting.` : ''} Click “Message next 5 customers” to start.`;
  const c = m.cost?.per_rescue_inr || {};
  const facts = [
    ['Customers messaged', m.contacted], ['Replied', `${m.replied} (${m.reply_rate_pct}%)`],
    ['Deliveries saved', `${m.rescued} (${m.rescued_pct}%)`], ['Sent back to seller', m.rto_confirmed],
    ['Waiting for the team', m.needs_human], ['Still talking', m.active],
    ['Typical time to sort out', dur(m.time_to_resolve_median_s)],
    ['Returns avoided', `${inr(m.rto_cost_avoided_inr)} (₹175 each)`],
    ['Cost per saved delivery', `${inr(c.total)} (AI ${inr(c.llm)}, WhatsApp ${inr(c.whatsapp)}, calls ${inr(c.voice)})`],
    ['Saved in the TMS', `${m.tms_writes.succeeded} updates, ${m.tms_writes.reconciled_after_lost_response} checked after a lost reply`],
    ['Opted out / abusive / no reply', `${m.opted_out} / ${m.closed_abusive} / ${m.no_response}`],
  ];
  const brands = m.by_brand || [];
  $('#numbers').innerHTML = `
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div>
      <h4>By brand</h4>
      ${brands.length ? `<table><tr><th>Brand</th><th>Messaged</th><th>Saved</th><th>With team</th><th>Returns</th><th>Money saved</th></tr>
        ${brands.map((b) => `<tr><td>${esc(b.brand)}</td><td>${b.contacted}</td><td>${b.rescued} (${b.rescued_pct}%)</td><td>${b.with_human}</td><td>${b.rto}</td><td>${inr(b.net_saved_inr)}</td></tr>`).join('')}</table>`
        : '<p class="empty">Nothing yet.</p>'}
      <h4 style="margin-top:16px">By why the delivery failed</h4>
      ${m.by_reason.length ? `<table><tr><th>Reason</th><th>Messaged</th><th>Saved</th><th>Returns</th></tr>
        ${m.by_reason.map((r) => `<tr><td>${esc(REASON[r.reason] || r.reason)}</td><td>${r.contacted}</td><td>${r.rescued}</td><td>${r.rto}</td></tr>`).join('')}</table>` : ''}
    </div>`;
  $('#queue').textContent = waiting ? `${waiting} more failed deliveries waiting to be messaged` : '';
}

let writesPaused = false;
function setPaused(paused) {
  writesPaused = paused;
  $('#pausedAll').hidden = !paused;
  $('#btnKill').textContent = paused ? 'Resume TMS updates' : 'Pause all TMS updates';
}

// ---------- inbox ----------
async function loadList() {
  const params = new URLSearchParams();
  for (const [id, key] of [['#fQ', 'q'], ['#fReason', 'reason'], ['#fLang', 'language'], ['#fBrand', 'brand']]) if ($(id).value) params.set(key, $(id).value);
  rows = await api(`/conversations?${params}`);
  renderList();
}
const TAB_HINT = {
  needs: 'Chats where the bot asked for a person, or the customer agreed to something you need to approve.',
  open: 'The bot is talking to these customers. Nothing for you to do unless you want to step in.',
  done: 'Sorted out: delivery booked, address fixed, paying online, sent back, or closed.',
  all: 'Every chat, newest first.',
};
function renderList() {
  const groups = { needs: rows.filter(needsYou), open: rows.filter((c) => !isDone(c) && !needsYou(c)), done: rows.filter(isDone), all: rows };
  if (!viewChosen && !groups[view].length) view = ['needs', 'open', 'done'].find((v) => groups[v].length) || 'all';
  $('#tabHint').textContent = TAB_HINT[view];
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === view);
    b.querySelector('span').textContent = groups[b.dataset.view].length || '';
  });
  const shown = groups[view];
  const emptyText = { needs: 'Nothing needs you right now.', open: 'No chats in progress.', done: 'Nothing finished yet.', all: 'No chats yet. Click “Message next 5 customers”.' };
  $('#list').innerHTML = shown.length ? shown.map((c) => {
    const [text, cls] = stateOf(c);
    return `<div class="row ${c.id === selectedId ? 'sel' : ''}" data-id="${esc(c.id)}">
      <div class="line1"><span class="name">${esc(c.customer)}</span><span class="when">${ago(c.updated_at)}</span></div>
      <div class="state ${cls}">${esc(text)}</div>
      <div class="meta">${esc(c.brand)} · ${esc(REASON[c.reason] || c.reason)} · ${esc(LANG[c.language] || c.language)}</div>
    </div>`;
  }).join('') : `<p class="empty">${emptyText[view]}</p>`;
  if (!selectedId) renderWelcome();
}

// ---------- one chat ----------
function renderSide(d) {
  const s = d.shipment;
  const items = (s.items || []).map((i) => `${i.qty > 1 ? `${i.qty} × ` : ''}${i.name}`).join(', ');
  const steps = d.timeline.filter((e) => STEP[e.type] && (!e.conversation_id || e.conversation_id === d.id || /^ndr_/.test(e.type)));
  const addr = [s.address.line1, s.address.landmark && `near ${s.address.landmark}`, s.address.city, s.address.pincode].filter(Boolean).join(', ');
  $('[data-f=side]').innerHTML = `
    <section><h3>The delivery</h3>
      <dl class="facts">
        <dt>Order</dt><dd>${esc(items || '–')} from ${esc(s.brand)}</dd>
        <dt>Payment</dt><dd>${s.paymentMode === 'COD' ? `Cash on delivery, ${inr(s.codAmount)}` : esc(s.paymentMode.toLowerCase().replace('_', ' '))}</dd>
        <dt>Address</dt><dd>${esc(addr)}</dd>
        <dt>What happened</dt><dd>${esc(s.ndr.reasonText || REASON[d.reason])}${s.ndr.attempt > 1 ? ` (attempt ${s.ndr.attempt})` : ''}</dd>
        <dt>Tracking no.</dt><dd>${esc(d.awb)}</dd>
      </dl>
    </section>
    <section><h3>What happened so far</h3>
      <ol class="steps">${steps.map((e) => `<li class="${STEP[e.type][1] || ''}">${STEP[e.type][0]}<time>${clock(e.created_at)}</time></li>`).join('')}</ol>
    </section>
    <section><details class="tech"><summary>Technical details</summary>
      ${d.writes.length ? d.writes.map((w) => writeCard(w, d.timeline)).join('') : '<p class="empty" style="padding:6px 0">No TMS updates yet.</p>'}
      <p style="margin:10px 0 4px">Bot state: <code>${esc(d.state)}</code></p>
      <pre>${esc(JSON.stringify({ draft: d.draft, outcome: d.outcome }, null, 2))}</pre>
      <button data-a="tmsState">Show the shipment as the TMS has it</button><pre data-f="tmsState" hidden></pre>
    </details></section>`;
}

// One TMS update with every try behind it, tied together by its idempotency key.
const TRACE = {
  tms_write_attempt: (e) => `try ${e.attempt}: sent`,
  tms_write_error: (e) => `try ${e.attempt}: ${e.kind === 'ambiguous' ? `no clear answer (${e.status || 'timeout'}), did it land?` : `${e.kind} ${e.status ?? ''}`}`,
  tms_write_readback: (e) => (e.applied ? 'read the shipment back: the change is there, so not resent' : 'read the shipment back: not there yet, safe to retry'),
  tms_write_succeeded: (e) => `try ${e.attempt}: TMS confirmed (${e.ms} ms)`,
  tms_write_reconciled: (e) => `sorted out: ${e.note}`,
  tms_write_deduplicated: () => 'asked again: already done under this key, not sent',
  tms_write_failed: (e) => `failed: ${e.error}`,
};
const ACTION = { reattempt: 'Book a new delivery', address: 'Update the address', paymentMode: 'Switch to online payment', rto: 'Return to seller', optOut: 'Opt out of messages' };
function writeCard(w, timeline) {
  const steps = timeline.filter((e) => e.detail?.key === w.idempotency_key && TRACE[e.type]);
  return `<div class="write">
    <b>${esc(ACTION[w.action] || w.action)}</b>: ${esc(w.status)}${w.reconciled ? ' (after a lost reply)' : ''}, ${w.attempts} ${w.attempts === 1 ? 'try' : 'tries'}
    <ol>${steps.map((e) => `<li>${clock(e.created_at)} ${esc(TRACE[e.type](e.detail))}</li>`).join('')}</ol>
    <div class="key">key ${esc(w.idempotency_key)}</div>
    <pre>${esc(JSON.stringify(w.payload))}</pre>
    ${w.status === 'succeeded' ? `<button data-replay="${esc(w.idempotency_key)}">Send it again (to prove it won't double-book)</button>` : ''}
  </div>`;
}

const SENDER = { agent: 'Bot', customer: 'Customer', ops: 'You', system: '' };
function renderDetail(d, { keepScroll = false } = {}) {
  const root = $('#detail');
  if (!root.querySelector('.detail-head') || root.dataset.id !== d.id) {
    root.innerHTML = '';
    root.append($('#detailTpl').content.cloneNode(true));
    root.dataset.id = d.id;
    bindDetail(root);
    keepScroll = false;
  }
  const [stateText] = stateOf(d);
  $('[data-f=title]', root).textContent = d.customer;
  $('[data-f=sub]', root).textContent = `${stateText} · ${d.brand} · ${LANG[d.language] || d.language} · ${d.phone}`;
  $('[data-f=chatLink2]', root).href = `/chat/${encodeURIComponent(d.id)}`;
  const open = ['active', 'needs_human'].includes(d.status);
  $('[data-a=takeover]', root).hidden = d.mode === 'human' || !open;
  $('[data-a=release]', root).hidden = d.mode !== 'human';
  $('[data-f=paused]', root).hidden = d.mode !== 'human';
  $('[data-a=writeHeld]', root).hidden = !d.outcome?.held;
  $('[data-a=correct]', root).hidden = !(d.outcome?.written && ['reschedule', 'address', 'prepaid'].includes(d.outcome.type));
  $('[data-f=composer] input', root).placeholder = 'Write to the customer…';
  $('[data-f=composer] input', root).title = d.mode === 'human' ? '' : 'Sending a message takes the chat over from the bot';
  const chat = $('[data-f=chat]', root);
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
  chat.innerHTML = d.messages.map((m) => `<div class="msg ${esc(m.sender)}">${esc(m.text)}${m.sender === 'system' ? '' : `<small>${SENDER[m.sender] || m.sender} · ${clock(m.created_at)}</small>`}</div>`).join('');
  if (!keepScroll || atBottom) chat.scrollTop = chat.scrollHeight;
  const tech = root.querySelector('.tech');
  const techOpen = tech?.open;
  renderSide(d);
  if (techOpen) root.querySelector('.tech').open = true;
}

function bindDetail(root) {
  root.addEventListener('click', async (e) => {
    const replay = e.target.closest('[data-replay]');
    if (replay) {
      const r = await api(`/writes/${encodeURIComponent(replay.dataset.replay)}/replay`, { method: 'POST' });
      toast(r.deduped ? `Not sent again: it was already done. The TMS still shows ${r.tms_reattempts} booking(s).` : 'Sent.');
      return refreshDetail({ keepScroll: true });
    }
    const digit = e.target.closest('[data-digit]');
    if (digit) {
      const r = await api(`/conversations/${selectedId}/voice-digit`, { method: 'POST', body: { digit: digit.dataset.digit } });
      toast(r.ok ? `Customer pressed ${digit.dataset.digit}` : 'This chat is already closed');
      return refreshDetail();
    }
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    closeMenus();
    const id = selectedId;
    try {
      switch (btn.dataset.a) {
        case 'takeover': await api(`/conversations/${id}/takeover`, { method: 'POST', body: { by: 'ops' } }); toast('You have the chat. The bot is paused.'); break;
        case 'release': await api(`/conversations/${id}/release`, { method: 'POST' }); toast('The bot has the chat again'); break;
        case 'writeHeld': {
          const { type, date, slot, line1, landmark, pincode } = lastDetail.outcome;
          await api(`/conversations/${id}/resolve`, { method: 'POST', body: { type, date, slot, line1, landmark, pincode } });
          toast('Approved and saved in the TMS');
          break;
        }
        case 'correct': {
          // A small form instead of pop-ups: the days the TMS accepts (today to +3, no Sunday).
          const form = $('[data-f=fixForm]', root);
          const days = [];
          for (let i = 0; i <= 3; i++) {
            const dt = new Date(); dt.setDate(dt.getDate() + i);
            if (dt.getDay() === 0) continue;
            const ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
            days.push(`<option value="${ymd}" ${ymd === lastDetail.outcome.date ? 'selected' : ''}>${i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : day(ymd)} (${day(ymd)})</option>`);
          }
          form.elements.date.innerHTML = days.join('');
          if (lastDetail.outcome.slot) form.elements.slot.value = lastDetail.outcome.slot;
          form.hidden = false;
          return;
        }
        case 'fixCancel': $('[data-f=fixForm]', root).hidden = true; return;
        case 'reminder': await api(`/conversations/${id}/reminder`, { method: 'POST' }); toast('Reminder sent'); break;
        case 'close': if (confirm('Close this chat? The bot will stop messaging this customer.')) await api(`/conversations/${id}/close`, { method: 'POST' }); break;
        case 'voice': {
          const r = await api(`/conversations/${id}/voice-call`, { method: 'POST' });
          $('[data-f=voiceBox]', root).hidden = false;
          $('[data-f=voiceScript]', root).textContent = r.script;
          $('[data-f=voiceMode]', root).textContent = r.simulated ? '(practice mode: play it, then press what the customer would press)' : '(calling through Twilio)';
          break;
        }
        case 'play': {
          const u = new SpeechSynthesisUtterance($('[data-f=voiceScript]', root).textContent);
          u.lang = SPEECH_LANG[lastDetail?.language] || 'en-IN';
          speechSynthesis.cancel();
          speechSynthesis.speak(u);
          return;
        }
        case 'tmsState': {
          const s = await api(`/tms/shipments/${encodeURIComponent(lastDetail.awb)}`);
          const pre = $('[data-f=tmsState]', root);
          pre.hidden = false;
          pre.textContent = JSON.stringify({ status: s.status, next_attempt: s.next_attempt, payment_mode: s.payment_mode, address: s.address, opted_out: s.opted_out }, null, 2);
          return;
        }
      }
    } catch (err) { toast(err.message); }
    refreshDetail();
    loadList();
  });
  $('[data-f=fixForm]', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    await busy(f.querySelector('button.primary'), async () => {
      await api(`/conversations/${selectedId}/resolve`, { method: 'POST', body: { type: 'reschedule', date: f.elements.date.value, slot: f.elements.slot.value, correction: true } });
      f.hidden = true;
      toast('New booking saved in the TMS and sent to the customer');
    });
    refreshDetail();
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

// ---------- welcome (no chat open) ----------
function renderWelcome() {
  const root = $('#detail');
  if (!root.querySelector('.welcome')) {
    root.innerHTML = '<div class="placeholder welcome"></div>';
    root.dataset.id = '';
    $('.welcome', root).append($('#welcomeTpl').content.cloneNode(true));
  }
  const first = rows.find(needsYou) || rows.find((c) => !isDone(c)) || rows[0];
  $('[data-f=try]', root).innerHTML = first
    ? `<p>Try it: open <a href="#" data-open="${esc(first.id)}">${esc(first.customer)}'s chat</a>, then click <i>Customer's view</i> to reply as the customer and watch the bot answer.</p>`
    : '<button class="primary big" data-start>Message 5 customers to start</button>';
}
function openChat(id) {
  selectedId = id;
  document.querySelectorAll('.row').forEach((r) => r.classList.toggle('sel', r.dataset.id === id));
  refreshDetail();
}
$('#detail').addEventListener('click', (e) => {
  const open = e.target.closest('[data-open]');
  if (open) { e.preventDefault(); openChat(open.dataset.open); }
  const start = e.target.closest('[data-start]');
  if (start) busy(start, () => new Promise((done) => { $('#btnStart').click(); const t = setInterval(() => { if (!$('#btnStart').disabled) { clearInterval(t); done(); } }, 200); }), 'Messaging customers…');
});
$('#btnHelp').onclick = () => { selectedId = null; lastDetail = null; document.querySelectorAll('.row.sel').forEach((r) => r.classList.remove('sel')); renderWelcome(); };

/** Runs an action with its button disabled, so a double click doesn't do it twice. */
async function busy(btn, fn, label = 'Working…') {
  if (btn.disabled) return;
  const text = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { await fn(); } catch (err) { toast(err.message); } finally { btn.disabled = false; btn.textContent = text; }
}

// ---------- events ----------
$('#list').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  openChat(row.dataset.id);
});
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) { view = b.dataset.view; viewChosen = true; renderList(); }
});
for (const id of ['#fQ', '#fReason', '#fLang', '#fBrand']) $(id).addEventListener('input', loadList);
$('#btnStart').onclick = () => busy($('#btnStart'), async () => {
  const r = await api('/ingest/start', { method: 'POST', body: { count: 5 } });
  toast(r.started.length ? `Messaged ${r.started.length} customers. Opening the first one.` : 'No new failed deliveries to message. Try More → Check the TMS.');
  if (r.started.length) { view = 'open'; viewChosen = true; selectedId = r.started[0]; }
  await loadList(); loadMetrics(); refreshDetail();
}, 'Messaging customers…');
$('#btnPoll').onclick = async () => {
  closeMenus();
  toast('Checking the TMS. This can take a minute…');
  const r = await api('/ingest/poll', { method: 'POST' });
  toast(`${r.added} new failed deliveries found`);
  loadMetrics();
};
$('#btnTick').onclick = async () => { closeMenus(); await api('/scheduler/tick', { method: 'POST' }); toast('Reminders sent where due'); loadList(); refreshDetail(); };
async function togglePause(next) {
  if (next && !confirm('Pause all TMS updates? The bot keeps talking, but what customers agree to will wait for your approval.')) return;
  const r = await api('/kill-switch', { method: 'POST', body: { brand: '*', paused: next } });
  setPaused(r.paused);
  toast(r.paused ? 'TMS updates paused' : 'TMS updates resumed');
}
$('#btnKill').onclick = () => { closeMenus(); togglePause(!writesPaused); };
$('#btnResume').onclick = () => togglePause(false);

loadConfig().catch(console.error);
loadMetrics().catch(console.error);
loadList().catch(console.error);

// Live updates: refresh at most every 300 ms after a change; a slow refresh
// every 15 s is the fallback if the stream drops.
const refreshAll = () => { loadMetrics().catch(() => {}); loadList().catch(() => {}); refreshDetail({ keepScroll: true }).catch(() => {}); };
let pending = null;
function scheduleRefresh() { if (!pending) pending = setTimeout(() => { pending = null; refreshAll(); }, 300); }
function connectStream() {
  const es = new EventSource('/api/ops/stream');
  es.onopen = () => { live = true; renderStatusLine(); };
  es.onmessage = () => scheduleRefresh();
  es.onerror = () => { live = false; renderStatusLine(); };
}
connectStream();
setInterval(refreshAll, 15000);
