// Delivery rescue desk (the ops console, M5). Plain JavaScript, no build step.
// The server pushes a small event on every change, and we refresh what's on screen.
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (path, opts = {}) => {
  const res = await fetch(`/api/ops${path}`, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) { location.href = '/login.html'; throw new Error('Please sign in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
};

// ---------- plain words ----------
const LANG = { en: 'English', hi: 'Hindi', hinglish: 'Hinglish', ta: 'Tamil', tanglish: 'Tanglish', bn: 'Bengali', te: 'Telugu', mr: 'Marathi', kn: 'Kannada' };
const SPEECH_LANG = { en: 'en-IN', hi: 'hi-IN', hinglish: 'hi-IN', ta: 'ta-IN', tanglish: 'ta-IN', bn: 'bn-IN', te: 'te-IN', mr: 'mr-IN', kn: 'kn-IN' };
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
/** "1 delivery" / "5 deliveries": the number with the right word after it. */
const plural = (n, one, many) => `${Number(n || 0).toLocaleString('en-IN')} ${n === 1 ? one : many}`;

/** One line saying where a chat stands, and a colour class for it. */
function stateOf(c) {
  const o = c.outcome_info || {};
  const type = typeof c.outcome === 'string' ? c.outcome : c.outcome?.type; // the list sends a string, one chat sends the object
  if (c.status === 'scheduled') return [`First message goes out at ${clock(c.scheduled_for)} (quiet hours)`, 'quiet'];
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
const isDone = (c) => !['active', 'needs_human', 'scheduled'].includes(c.status) && c.mode !== 'human';

// What the bot did, in words. Steps not listed here (each message, each HTTP try)
// stay out of this list; they are in "Technical details".
const STEP = {
  ndr_received: ['Failed delivery came in from the TMS'],
  conversation_started: ['Bot sent the first message'],
  outcome_proposed: ['Bot asked the customer to confirm'],
  scheduled_quiet_hours: ['Held back: quiet hours'],
  scheduled_message_sent: ['First message sent after quiet hours'],
  courier_note: ['Customer left a note for the courier'],
  location_shared: ['Customer shared their location'],
  photo_received: ['Customer sent a doorstep photo'],
  voice_note: ['Customer sent a voice note'],
  payment_received_test: ['Customer paid online (test)', 'ok'],
  feedback: ['Customer rated the chat'],
  delivery_day_reminder: ['Delivery-day reminder sent'],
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
  const local = /localhost|127\.0\.0\.1/.test(config.tms_base_url || '');
  // Short words in the bar; the full sentence shows when you point at it.
  $('#statusLine').title = `${live ? 'Live' : 'Reconnecting'}: connected to ${local ? 'the local test TMS' : 'the Dellivery TMS sandbox'}, `
    + `${config.llm ? 'AI reading on' : 'rules only (AI off)'}, voice calls ${config.voice ? 'on' : 'simulated'}`;
  $('#statusLine').innerHTML = `<span class="dot ${live ? '' : 'off'}"></span>${live ? 'Live' : 'Reconnecting…'} · ${local ? 'Local test TMS' : 'TMS sandbox'} · ${config.llm ? 'AI on' : 'Rules only'}`;
}
async function loadConfig() {
  config = await api('/config');
  renderStatusLine();
  setPaused(config.writes_paused);
  const brands = await api('/brands');
  $('#fBrand').innerHTML = '<option value="">Any</option>' + brands.filter((b) => b.id !== 'default').map((b) => `<option value="${esc(b.id)}">${esc(b.display_name)}</option>`).join('');
}

/** One number tile in the green panel. */
const kpi = (label, value, sub, hot = false) => `<div class="kpi${hot ? ' hot' : ''}"><div class="k">${label}</div><div class="v">${value}</div><div class="s">${sub}</div></div>`;

async function loadMetrics() {
  const m = await api('/metrics');
  const waiting = m.ndr_queue?.pending || 0;
  const c = m.cost?.per_rescue_inr || {};

  // The green panel: a sentence for people, then the brief's four numbers
  // (contacted, resolved, rescued %, time to resolve) and what each rescue costs.
  $('#heroEyebrow').textContent = `Today at the desk · ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`;
  if (!m.contacted) {
    $('#headline').innerHTML = 'Nothing on the desk <em>yet</em>.';
    $('#summary').innerHTML = waiting
      ? `<b>${plural(waiting, 'failed delivery is', 'failed deliveries are')}</b> waiting. Click “Message next 5 customers” and the bot starts writing to them.`
      : 'Click “Message next 5 customers” to start, or More → Check the TMS for new failed deliveries.';
  } else {
    $('#headline').innerHTML = m.rescued ? `<em>${plural(m.rescued, 'delivery', 'deliveries')}</em> saved from going back.` : 'The bot is <em>on it</em>.';
    $('#summary').innerHTML = `The bot messaged <b>${plural(m.contacted, 'customer', 'customers')}</b> and sorted out <b>${m.resolved}</b>. `
      + (m.needs_human ? `<b>${plural(m.needs_human, 'chat needs', 'chats need')} you.</b>` : 'Nothing needs you right now.');
  }
  $('#kpis').innerHTML = [
    kpi('Contacted', m.contacted, `${m.replied} replied (${m.reply_rate_pct}%)`),
    kpi('Resolved', m.resolved, `${m.rescued} saved · ${m.rto_confirmed} sent back`),
    kpi('Rescued', `${m.rescued_pct}%`, `${plural(m.rescued, 'delivery', 'deliveries')} saved`, true),
    kpi('Time to resolve', dur(m.time_to_resolve_median_s), 'typical, first message to done'),
    kpi('Cost per rescue', inr(c.total), 'AI + WhatsApp + calls'),
    kpi('Returns avoided', inr(m.rto_cost_avoided_inr), '₹175 for each parcel kept'),
  ].join('');

  const facts = [
    ['Customers messaged', m.contacted], ['Replied', `${m.replied} (${m.reply_rate_pct}%)`],
    ['Deliveries saved', `${m.rescued} (${m.rescued_pct}%)`], ['Sent back to seller', m.rto_confirmed],
    ['Waiting for the team', m.needs_human], ['Still talking', m.active],
    ['Typical time to sort out', dur(m.time_to_resolve_median_s)],
    ['Returns avoided', `${inr(m.rto_cost_avoided_inr)} (₹175 each)`],
    ['Cost per saved delivery', `${inr(c.total)} (AI ${inr(c.llm)}, WhatsApp ${inr(c.whatsapp)}, calls ${inr(c.voice)})`],
    ['Saved in the TMS', `${plural(m.tms_writes.succeeded, 'update', 'updates')}, ${m.tms_writes.reconciled_after_lost_response} checked after a lost reply`],
    ['Opted out / abusive / no reply', `${m.opted_out} / ${m.closed_abusive} / ${m.no_response}`],
  ];
  const fb = m.feedback || {};
  if (fb.up + fb.down) facts.push(['Customers who found it helpful', `${fb.up} of ${plural(fb.up + fb.down, 'answer', 'answers')} (👍)`]);
  const ab = m.ab_test;
  const brands = m.by_brand || [];
  $('#numbers').innerHTML = `
    <div class="panel span-7"><h4>Deliveries saved per day</h4>${lineChart(m.daily || [])}</div>
    <div class="panel span-5"><h4>The numbers</h4><dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
    <div class="panel span-6"><h4>Saved, by why it failed</h4>${barChart(m.by_reason.map((r) => ({ label: REASON[r.reason] || r.reason, value: pctOf(r.rescued, r.contacted), note: `${r.rescued} of ${r.contacted}` })))}</div>
    <div class="panel span-6"><h4>Saved, by brand</h4>${barChart(brands.map((b) => ({ label: b.brand, value: b.rescued_pct, note: `${b.rescued} of ${b.contacted}` })))}</div>
    <div class="panel span-7"><h4>By brand</h4>
      ${brands.length ? `<table><tr><th>Brand</th><th>Messaged</th><th>Saved</th><th>With team</th><th>Returns</th><th>Money saved</th></tr>
        ${brands.map((b) => `<tr><td>${esc(b.brand)}</td><td>${b.contacted}</td><td>${b.rescued} (${b.rescued_pct}%)</td><td>${b.with_human}</td><td>${b.rto}</td><td>${inr(b.net_saved_inr)}</td></tr>`).join('')}</table>`
        : '<p class="empty">Nothing yet.</p>'}</div>
    <div class="panel span-5"><h4>By why the delivery failed</h4>
      ${m.by_reason.length ? `<table><tr><th>Reason</th><th>Messaged</th><th>Saved</th><th>Returns</th></tr>
        ${m.by_reason.map((r) => `<tr><td>${esc(REASON[r.reason] || r.reason)}</td><td>${r.contacted}</td><td>${r.rescued}</td><td>${r.rto}</td></tr>`).join('')}</table>` : '<p class="empty">Nothing yet.</p>'}</div>
    ${ab ? `<div class="panel span-12"><h4>First-message test</h4>
      <table><tr><th>Version</th><th>Sent</th><th>Saved</th></tr>
      ${ab.variants.map((v) => `<tr><td>${v.variant === 'A' ? 'A: plain' : 'B: “please reply soon”'}</td><td>${v.contacted}</td><td>${v.rescued} (${v.rescued_pct}%)</td></tr>`).join('')}</table>
      <p class="small">${ab.decided ? `Version ${ab.winner} saves more parcels, so most new chats now get it.` : `Customers are split 50/50 until each version has ${ab.min_per_variant} chats.`}</p></div>` : ''}`;
  $('#queue').textContent = waiting ? `${plural(waiting, 'more failed delivery', 'more failed deliveries')} waiting to be messaged` : '';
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
      <div class="state"><span class="chip ${cls}">${esc(text)}</span></div>
      <div class="meta">${esc(c.brand)} · ${esc(REASON[c.reason] || c.reason)} · ${esc(LANG[c.language] || c.language)}</div>
    </div>`;
  }).join('') : `<p class="empty">${emptyText[view]}</p>`;
  if (!selectedId) renderWelcome();
}

// ---------- one chat ----------
// ---------- charts (plain SVG, one colour; hover a point or bar for the exact numbers) ----------
const pctOf = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
function barChart(items) {
  if (!items.length) return '<p class="empty">Nothing yet.</p>';
  const rowH = 30;
  const labelW = 170;
  const w = 520;
  const trackW = w - labelW - 120;
  // Highest first; the label also says how many chats, so "100%" of 1 chat isn't misleading.
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const bars = sorted.map((it, i) => {
    const y = i * rowH;
    const bw = Math.max(3, (Math.min(100, it.value) / 100) * trackW);
    return `<g><title>${esc(it.label)}: ${it.value}% saved (${esc(it.note)})</title>
      <text x="0" y="${y + 19}" class="lbl">${esc(it.label.length > 24 ? `${it.label.slice(0, 23)}…` : it.label)}</text>
      <rect x="${labelW}" y="${y + 8}" width="${trackW}" height="14" rx="4" class="bar-bg"/>
      <rect x="${labelW}" y="${y + 8}" width="${bw}" height="14" rx="4" class="bar"/>
      <text x="${labelW + trackW + 10}" y="${y + 19}" class="val">${it.value}%<tspan class="lbl"> · ${esc(it.note)}</tspan></text>
      <rect x="0" y="${y}" width="${w}" height="${rowH}" fill="transparent"/></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${items.length * rowH}" class="chart" style="max-width:${w}px" role="img" aria-label="Bar chart">${bars}</svg>`;
}
function lineChart(days) {
  // One day only: show it as one big number; the line needs a second day.
  if (days.length === 1) return `<div class="today-big"><div class="v">${days[0].rescued_pct}%</div><p class="small">saved today (${days[0].rescued} of ${days[0].contacted}). A line by day appears from the second day.</p></div>`;
  if (!days.length) return '<p class="empty">Nothing yet.</p>';
  const w = 620; const h = 200; const left = 34; const bottom = 24;
  const x = (i) => left + (i / (days.length - 1)) * (w - left - 10);
  const y = (v) => 8 + (1 - v / 100) * (h - bottom - 8);
  const path = days.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.rescued_pct).toFixed(1)}`).join(' ');
  const grid = [0, 50, 100].map((v) => `<line x1="${left}" x2="${w - 10}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${left - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}</text>`).join('');
  const dots = days.map((d, i) => `<g><title>${day(d.day)}: ${d.rescued_pct}% saved (${d.rescued} of ${d.contacted})</title><circle cx="${x(i)}" cy="${y(d.rescued_pct)}" r="4" class="dot"/><circle cx="${x(i)}" cy="${y(d.rescued_pct)}" r="12" fill="transparent"/></g>`).join('');
  const ends = [0, days.length - 1].map((i) => `<text x="${x(i)}" y="${h - 4}" class="axis" text-anchor="${i ? 'end' : 'start'}">${day(days[i].day)}</text>`).join('');
  const area = `${path} L${x(days.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  return `<svg viewBox="0 0 ${w} ${h}" class="chart" style="max-width:${w}px" role="img" aria-label="Line chart of deliveries saved per day">${grid}<path d="${area}" class="area"/><path d="${path}" class="line"/>${dots}${ends}</svg>`;
}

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
        ${extras(d)}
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

/** Extra facts from the new features: courier note, pin, photo, payment, rating, test version. */
function extras(d) {
  const o = { ...(d.draft || {}), ...(d.outcome || {}) };
  const rows = [];
  if (o.courierNote) rows.push(['Note for courier', esc(o.courierNote)]);
  if (o.geo) rows.push(['Map pin', `<a href="https://maps.google.com/?q=${o.geo.lat},${o.geo.lng}" target="_blank">Open in Maps ↗</a>`]);
  if (o.photo) rows.push(['Doorstep photo', `<a href="/api/chat/${encodeURIComponent(d.id)}/photos/${esc(o.photo)}" target="_blank"><img class="thumb" src="/api/chat/${encodeURIComponent(d.id)}/photos/${esc(o.photo)}" alt="Doorstep photo"></a>`]);
  if (d.paid_at) rows.push(['Payment', `Paid online (test), ${clock(d.paid_at)}`]);
  if (d.feedback) rows.push(['Rating', d.feedback === 'up' ? '👍 helpful' : '👎 not helpful']);
  if (d.variant) rows.push(['First message', d.variant === 'A' ? 'Version A (plain)' : 'Version B (“please reply soon”)']);
  return rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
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
/** Message text with links clickable and doorstep photos shown. */
const msgHtml = (text, id) => esc(text)
  .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank">$1</a>')
  .replace(/\[photo:([\w-]+\.(?:jpg|png))\]/g, (_, f) => `<img class="thumb" src="/api/chat/${encodeURIComponent(id)}/photos/${f}" alt="Photo">`);
function renderDetail(d, { keepScroll = false } = {}) {
  const root = $('#detail');
  if (!root.querySelector('.detail-head') || root.dataset.id !== d.id) {
    root.innerHTML = '';
    root.append($('#detailTpl').content.cloneNode(true));
    root.dataset.id = d.id;
    bindDetail(root);
    keepScroll = false;
  }
  const [stateText, tone] = stateOf(d);
  $('[data-f=title]', root).textContent = d.customer;
  $('[data-f=avatar]', root).textContent = Array.from(String(d.customer || '?').trim())[0]?.toUpperCase() || '?';
  $('[data-f=avatar]', root).dataset.tone = tone;
  $('[data-f=sub]', root).innerHTML = `<span class="chip ${tone}">${esc(stateText)}</span> ${esc(d.brand)} · ${esc(LANG[d.language] || d.language)} · ${esc(d.phone)}`;
  $('[data-f=chatLink2]', root).href = `/chat/${encodeURIComponent(d.id)}`;
  const open = ['active', 'needs_human'].includes(d.status);
  $('[data-a=takeover]', root).hidden = d.mode === 'human' || !open;
  $('[data-a=sendNow]', root).hidden = d.status !== 'scheduled';
  $('[data-a=release]', root).hidden = d.mode !== 'human';
  $('[data-f=paused]', root).hidden = d.mode !== 'human';
  $('[data-a=writeHeld]', root).hidden = !d.outcome?.held;
  $('[data-a=correct]', root).hidden = !(d.outcome?.written && ['reschedule', 'address', 'prepaid'].includes(d.outcome.type));
  $('[data-f=composer] input', root).placeholder = 'Write to the customer…';
  $('[data-f=composer] input', root).title = d.mode === 'human' ? '' : 'Sending a message takes the chat over from the bot';
  const chat = $('[data-f=chat]', root);
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
  chat.innerHTML = d.messages.map((m) => `<div class="msg ${esc(m.sender)}">${msgHtml(m.text, d.id)}${m.sender === 'system' ? '' : `<small>${SENDER[m.sender] || m.sender} · ${clock(m.created_at)}</small>`}</div>`).join('');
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
        case 'sendNow': await api(`/conversations/${id}/send-now`, { method: 'POST' }); toast('First message sent'); break;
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
  toast(r.started.length ? `Messaged ${plural(r.started.length, 'customer', 'customers')}. Opening the first one.` : 'No new failed deliveries to message. Try More → Check the TMS.');
  if (r.started.length) { view = 'open'; viewChosen = true; selectedId = r.started[0]; }
  await loadList(); loadMetrics(); refreshDetail();
}, 'Messaging customers…');
$('#btnPoll').onclick = async () => {
  closeMenus();
  toast('Checking the TMS. This can take a minute…');
  const r = await api('/ingest/poll', { method: 'POST' });
  toast(`${plural(r.added, 'new failed delivery', 'new failed deliveries')} found`);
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
$('#btnLogout').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); location.href = '/login.html'; };

// ---------- seller settings (brand voice) and weekly reports, in a dialog ----------
const dlg = $('#dlg');
$('#btnSellers').onclick = async () => {
  closeMenus();
  const brands = (await api('/brands')).filter((b) => b.id !== 'default');
  $('#dlgBody').innerHTML = `<h2>Seller settings</h2>
    <p class="small">How the assistant sounds for each seller's customers. Leave the name empty to keep "the delivery assistant".</p>
    <form id="voiceForm" class="voice-form">
      <label>Seller <select name="brand">${brands.map((b) => `<option value="${esc(b.id)}">${esc(b.display_name)}</option>`).join('')}</select></label>
      <label>Assistant's name <input name="bot_name" maxlength="30" placeholder="e.g. Priya"></label>
      <label>Tone <select name="tone"><option value="friendly">Friendly (Hi Kavya 👋)</option><option value="formal">Formal (Dear Kavya,)</option></select></label>
      <label>Sign-off <input name="sign_off" maxlength="60" placeholder="e.g. Team Plum 💚"></label>
      <p class="small" data-f="preview"></p>
      <button class="primary">Save</button>
    </form>`;
  const f = $('#voiceForm');
  const fill = () => {
    const b = brands.find((x) => x.id === f.brand.value);
    f.bot_name.value = b.bot_name || '';
    f.tone.value = b.tone === 'formal' ? 'formal' : 'friendly';
    f.sign_off.value = b.sign_off || '';
    preview();
  };
  const preview = () => {
    const greet = f.tone.value === 'formal' ? 'Dear Kavya,' : 'Hi Kavya 👋';
    $('[data-f=preview]', f).textContent = `Preview: “${greet}${f.bot_name.value ? ` I'm ${f.bot_name.value}.` : ''} This is ${f.brand.selectedOptions[0].text}'s delivery assistant…${f.sign_off.value ? ` — ${f.sign_off.value}` : ''}”`;
  };
  f.brand.onchange = fill;
  f.oninput = preview;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const saved = await api(`/brands/${encodeURIComponent(f.brand.value)}/voice`, { method: 'PUT', body: { bot_name: f.bot_name.value, tone: f.tone.value, sign_off: f.sign_off.value } });
    Object.assign(brands.find((x) => x.id === f.brand.value), saved);
    toast(`Saved for ${saved.display_name}. New chats use it.`);
  };
  fill();
  dlg.showModal();
};
$('#btnReports').onclick = async () => {
  closeMenus();
  const m = await api('/metrics');
  const brands = (m.by_brand || []).map((b) => b.brand);
  $('#dlgBody').innerHTML = `<h2>Weekly seller reports</h2>
    <p class="small">Every Monday at 9 AM each seller's report is written as an email into <code>data/outbox/</code>. Sending needs an email provider, which isn't set up yet.</p>
    ${brands.length ? `<ul class="report-list">${brands.map((b) => `<li>${esc(b)} <a href="/api/ops/reports/weekly?brand=${encodeURIComponent(b)}" target="_blank">See this week's report ↗</a></li>`).join('')}</ul>` : '<p class="empty">No chats yet, so no reports.</p>'}
    <button id="btnWriteEmails">Write this week's emails now</button>`;
  $('#btnWriteEmails').onclick = async (e) => busy(e.target, async () => {
    const r = await api('/reports/weekly/emails', { method: 'POST' });
    toast(r.files.length ? `Wrote ${r.files.length} emails to data/outbox` : 'Nothing to write yet');
  });
  dlg.showModal();
};
$('#btnResume').onclick = () => togglePause(false);

// "See all numbers" opens the charts and tables under the green panel.
$('#btnNumbers').onclick = () => {
  const panel = $('#numbersPanel');
  panel.hidden = !panel.hidden;
  $('#btnNumbers').setAttribute('aria-expanded', String(!panel.hidden));
  $('#btnNumbers').innerHTML = panel.hidden ? 'See all numbers <span aria-hidden="true">↓</span>' : 'Hide the numbers <span aria-hidden="true">↑</span>';
  if (!panel.hidden) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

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
