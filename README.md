# Dellivery NDR Rescue

An AI agent that saves failed cash-on-delivery shipments. When a delivery fails (an NDR), it messages the customer on a WhatsApp-style chat in their language, works out what they want (a new slot, a corrected address, paying online, or returning the parcel), confirms it, and writes the result back to the transport management system (TMS) exactly once. Ops watch everything live and can take over any chat.

- Discovery note: [docs/discovery.md](docs/discovery.md)
- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md)

## Live demo and test logins

- **Live app:** https://dellivery-ndr-rescue-8juf.onrender.com (Render, talking to the hosted Dellivery TMS sandbox, test hooks on, Gemini on)
- **Ops console:** open the link above. Password: `Dellivery-Judge-2026`. It is a test-only password for judging; the app holds only sandbox test data.
- **Customer chat:** no login. In the console, click **Message next 5 customers**, open a chat, then **Customer's view ↗**.
- **Test hooks:** no login: `POST /api/eval/conversations` and `POST /api/eval/conversations/{id}/messages` (see [Test hooks](#test-hooks-for-the-automated-contest-tests)).
- **TMS key:** none needed from you. The app makes its own sandbox tenant; the hooks take the `tms_api_key` you send.
- First visit after a quiet spell can take up to a minute while the free server wakes up (a monitor pings `/health` every 5 minutes to keep it awake).

## Feature status

| Feature | Status |
|---|---|
| Test hooks, exactly as specified | ✅ Done, live |
| Reads NDRs from the TMS (polling + webhook), rate limit, retries, pagination | ✅ Done |
| Customer chat in English, Hindi, Hinglish, Tamil, Tanglish (+ Bengali, Telugu, Marathi, Kannada) | ✅ Done |
| New slot, address + pincode + landmark, switch to prepaid, return (RTO), read-back and YES | ✅ Done |
| Write-back to the TMS exactly once, even when a response is lost | ✅ Done (100% on the chaos eval, 0 double bookings) |
| Per-shipment timeline, ops console, human takeover, metrics, kill switch, outcome correction | ✅ Done |
| PII masking, STOP opt-out, no refund/discount promises | ✅ Done |
| Eval harness (300 pack chats, 47 adversarial, 100 unseen), brand config | ✅ Done |
| One-tap answers, voice notes, map pin, photo of the door, seller settings, weekly seller report, A/B test of the first message | ✅ Done |
| Outbound voice call | 🟡 Simulated in the console unless Twilio keys are set |
| Pay online | 🟡 Test pay page only; no real payment gateway |
| Real WhatsApp | 🟡 A WhatsApp-style web chat; going live needs the WhatsApp Business API and approved templates |
| Data kept across restarts on the live demo | 🟡 Free plan forgets the database on restart; a paid disk (lines ready in `render.yaml`) fixes it |

## What it looks like

| | |
|---|---|
| ![Ops console: today's numbers, the desk of chats and one chat open](docs/screenshots/1-console-desk.jpg) | ![A finished chat with the delivery details and every step on the timeline](docs/screenshots/2-console-chat-details.jpg) |
| **Ops console.** Today's numbers on top, then the desk: who needs a person, who is talking to the bot, who is done. | **One chat.** What the customer said, what the bot did, the delivery, and every step saved in the TMS. |
| ![All the numbers: saved per day, by failure reason, by seller](docs/screenshots/3-console-numbers.jpg) | ![The customer's chat in Hindi with one-tap buttons for the time of day](docs/screenshots/4-customer-chat-one-tap.jpg) |
| **All the numbers.** Rescued %, cost per rescue, writes checked after a lost reply, by reason and by seller. | **What the customer sees.** Here in Hindi: one tap for the day, one for the time, one for YES. |
| ![The customer's chat on a phone](docs/screenshots/5-customer-chat-phone.jpg) | ![Seller settings: assistant's name, tone and sign-off](docs/screenshots/6-seller-settings.jpg) |
| **On a phone.** The same chat fills the screen. | **Seller settings.** Each seller picks the assistant's name, tone and sign-off. |
| ![Test pay page](docs/screenshots/7-test-pay-page.png) | ![Console sign-in](docs/screenshots/8-console-login.jpg) |
| **Pay online (test).** Opens only from the private link in a chat where the customer chose to pay online. | **Sign-in.** The console needs the team password; customers never see it. |

The look (cream paper, deep green, a lilac main button, serif headlines) lives in one file, [public/assets/theme.css](public/assets/theme.css), shared by all four screens.

## Quick start (local)

Requires Node.js 22.13 or newer (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env
npm run dev
```

`npm run dev` starts the app on port 3000, talking to the hosted **Dellivery TMS sandbox** (`TMS_BASE_URL`, https://d2fx6o52qv8n2b.cloudfront.net). If `TMS_API_KEY` is empty, a sandbox tenant is created with `POST /v1/sandbox/tenants`. Then open:
- **Ops console**: http://localhost:3000. It asks for a password: set `OPS_PASSWORD` in `.env` (for judging: `Dellivery-Judge-2026`), or leave it empty and the app makes one up and prints `Console password: …` when it starts.
- Click **Message next 5 customers**, pick a customer, then **Customer's view** to play the customer (type, tap a day, send a 🎤 voice note, a 📍 location or a 📷 photo).

Offline? `npm run dev:mock` also starts `mock-tms/` on port 4010: a local copy of the sandbox (same paths, fields, error codes and date rules), seeded from the pilot pack. It keeps its own database file (`data/app-local-tms.db`), so its test chats never mix with the sandbox's.

To turn on the LLM, set `GEMINI_API_KEY` (from https://aistudio.google.com/apikey) or `ANTHROPIC_API_KEY` in `.env`. With both set, Gemini is used unless `LLM_PROVIDER=anthropic`. Without a key, the rule-based understanding is used and everything still works. The default Gemini model is `gemini-3.5-flash-lite`; change it with `GEMINI_MODEL`. If its free daily allowance runs out, the next model in `GEMINI_FALLBACK_MODELS` answers (default `gemini-3.1-flash-lite`), and if all of them are out, the rules carry on alone.

## Test hooks (for the automated contest tests)

Enabled with `ENABLE_EVAL_HOOKS=true`.

```bash
curl -s -X POST localhost:3000/api/eval/conversations \
  -H 'Content-Type: application/json' \
  -d '{"awb":"DLV1000005","tms_api_key":"<key>"}'
# -> {"conversation_id":"cv_…","messages":[{"text":"Hi Priya 👋 …"}]}

curl -s -X POST localhost:3000/api/eval/conversations/cv_…/messages \
  -H 'Content-Type: application/json' -d '{"text":"kal shaam ko bhej do"}'
# -> {"messages":[{"text":"Confirm karein: hum Tue, 22 Dec, shaam (4–8 baje) deliver karenge…"}]}
```

The second call returns only after the agent has finished acting, including the TMS write-back.

## How each requirement is met

| Req | Where | How |
|---|---|---|
| M1 Discovery | `docs/discovery.md` | Users, today's process, metrics (RTO rate, re-attempt success), scope, risks |
| M2 TMS integration | `src/tms/` | Sliding-window limiter (30/min per key), retries with backoff + jitter, `Retry-After`, multi-style pagination, idempotent writes that survive lost responses |
| M3 Agent | `src/agent/` | Opening per failure reason; replies in English, Hindi, Hinglish, Tamil, Tanglish; collects slot / address + pincode + landmark / prepaid / return; reads it back for YES; one reminder; polite close on refusal or abuse |
| M4 Write-back + timeline | `orchestrator.execute`, `timeline` table | Re-attempt scheduled, address updated, payment mode changed, RTO confirmed; every event on a per-shipment timeline, including each write attempt, read-back and idempotency key |
| M5 Ops console | `public/`, `src/routes/ops.js`, `src/metrics.js` | Live updates (server-sent events), filters, conversation view, human takeover that visibly pauses the bot, metrics (contacted, resolved, rescued %, time to resolve), per-brand rescued % and ₹ saved, write traces with "replay with same key", kill switch, outcome correction |
| M6 Safety | `src/agent/safety.js` | PII masked before the LLM and in every log line; reply guard blocks refund/discount promises; STOP opts out per phone number |
| G1 Eval harness | `eval/run.js`, `eval/adversarial.json` | 300 sample conversations plus 47 hand-written adversarial ones; outcome accuracy, TMS consistency, detail checks, all-in ₹ cost per rescued shipment (LLM tokens + WhatsApp + voice) |
| G2 Brand config | `config/brands.json` | Tone, allowed actions, languages, reschedule window, voice on/off per brand |
| Bonus: voice | `src/channels/voice.js`, `src/scheduler.js` | One outbound call after the reminder, in the customer's language, keypad 1/2/3; real via Twilio or simulated in the console |
| Bonus: pincode | `src/agent/pincode.js` | Format, zone, serviceability via TMS with a local fallback |
| Bonus: scripts | `src/agent/templates.js` | Hindi in Devanagari and Tamil in Tamil script |

### Added after the first version (17 improvements)

| What | Where | How |
|---|---|---|
| Voice notes | `public/chat/`, `src/routes/chat.js`, `llm.transcribeAudio` | The chat page records, turns it into 16 kHz WAV, Gemini writes down the words, the bot treats them like a typed message |
| Location pin | `src/agent/geo.js` | The pin is checked against the pincode's area (35 km); far pins ask for the new address; the map link goes to the courier |
| Doorstep photo | `src/routes/chat.js` | JPEG/PNG only (checked by their first bytes), up to 3 MB, link sent to the courier |
| Courier notes | `nlu.extractCourierNote` | "call before coming", "guard ko de dena", "watchman kitta kudunga" are kept and sent with the re-attempt |
| Pay-now link | `public/pay/`, `src/routes/pay.js` | A test checkout (no money moves) that marks the chat paid. The link carries the chat's random id, not the tracking number, and opens only for a customer who chose to pay online |
| Quiet hours | `config.quietHours`, `scheduler.js` | Chats we start ourselves wait from 10 PM to 8 AM IST (`QUIET_HOURS=off` to turn off). Trade-off: the brief wants contact within 30 minutes, so the window is kept short |
| A/B test | `src/agent/experiments.js` | Plain opening vs "please reply soon"; 50/50 until each has 30 chats, then the better one gets 90%. Contest test chats always get the plain one |
| Brand voice | Console → More → Seller settings | Assistant's name, friendly or formal tone, sign-off, per seller |
| Weekly report | `src/reports.js` | Per-seller page, and `.eml` files in `data/outbox/` every Monday 9 AM (sending needs an email provider) |
| Feedback | `orchestrator.execute` | "Was this chat helpful? 👍/👎" after a rescue; the score shows in the console |
| Offered days | `orchestrator.offerDays`, `src/routes/chat.js` | The two nearest days the TMS accepts, as "Reply 1 or 2" and as buttons; then buttons for the time of day (in the customer's language) and for YES |
| Delivery-day follow-up | `scheduler.js`, `ingest.isRepeatFailure` | A reminder on the morning of the delivery; if that try fails too, a new chat starts by itself |
| More languages | `src/agent/templates-indic.js`, `language.js` | Bengali, Telugu, Marathi, Kannada (wording translated once with Gemini by `scripts/translate-templates.js` and committed; Marathi is told from Hindi by common Marathi words) |
| Console login | `src/auth.js`, `public/login.html` | Signed cookie, 12 hours; 10 wrong tries a minute per address; customer chat and contest hooks stay open |
| Charts | `public/console/console.js` | Saved per day, by failure reason, by seller (plain SVG, hover for numbers) |
| Unseen test set | `eval/unseen.json` | 100 new messy chats; first run kept as it was |
| Load test | `scripts/load-test.js` | 1,000 chats at once |

### Found and fixed in the final check (27 Dec)

| What | Where | How |
|---|---|---|
| A customer messaged twice | `db.claimNdrEvent`, `src/ingest.js` | Two "Message next customers" clicks at the same moment could both pick the same failed delivery. Each one is now claimed before its first message; a test clicks twice at once |
| Pay page open to anyone | `src/routes/pay.js` | It used to open for any tracking number. Now it needs the chat's private link (see Pay-now link) |
| Backup AI model | `src/agent/llm.js` | Found when the free Gemini allowance ran out during testing: the next model now answers within the same reply |
| Fewer TMS calls | `src/agent/pincode.js`, `orchestrator.startFromTms` | Pincode answers are kept for 6 hours, and the shipment and its failed attempt are fetched together, which leaves more of each key's 30 calls a minute for the work that matters |
| One-tap answers | `src/routes/chat.js` | Buttons for the day, the time of day and YES, in all nine languages |
| New look | `public/assets/theme.css` and the four pages | Console, customer chat, sign-in and pay page redesigned and checked on a computer and a phone |
| Deploy file | `render.yaml` | It pointed at an old TMS address that no longer answers; now the live sandbox |

## Tests and eval

```bash
npm test                         # unit + end-to-end tests (local sandbox copy with random 500s and lost responses)
npm run eval -- --chaos          # the pack's 300 labelled conversations on the local copy, writes eval/report.md
npm run eval:live -- --keys 10   # the same 300 on the hosted sandbox (fresh tenants), writes eval/report-live.md
npm run eval:adversarial         # 47 hand-written hard cases, writes eval/report-adversarial.md
npm run eval:unseen              # 100 fresh messy chats written later, writes eval/report-unseen.md
npm run load-test                # 1,000 chats at once + the rate limit on one key
npm run contest-check -- --app http://localhost:3000   # the judges' way: only the test hooks, then read the TMS
```

Results (copies of each report are in [eval/results/](eval/results/)):
- **Judge-style check on the hosted sandbox** (27 Dec): 279 pack chats (every one with customer replies) played only through the two test hooks with fresh sandbox keys, and judged only by the shipment the TMS shows afterwards: **279 of 279 right**. The same check on the local copy: 90 of 90, and 20 of 20 on a clean copy of the repo started the way the Docker image starts it. Hindi and Tamil customers got every reply in their own script (106 chats). A call usually answers in about 2 s; the slowest waited up to 44 s because the checker's own TMS calls share the 30-a-minute limit of each key, and we wait when the TMS asks rather than answer before the write lands.
- **Hosted sandbox, rules only** (22 Dec, and again on 27 Dec): 100% outcome accuracy, 100% TMS state consistent (224 write-backs, no double re-attempt).
- **Local sandbox copy with chaos** (10% 500s, 30% of write responses lost): 100% accuracy; 63 lost responses reconciled by read-back, no double booking.
- **With Gemini** (`gemini-3.5-flash-lite`): 100% accuracy, 302 LLM calls for ₹1.99 in total.
- The first rules-only run on the pack scored 80% (address lead-ins like "Ghar ka number missing tha.", 5-digit pincodes, Hindi/Tamil off-topic, brush-off abuse). Each miss became a rule and a test.
- **Adversarial set** (47 hand-written hard cases: changes of mind, vague slots, wrong pincodes, prompt injection, negation): 100%.
- **Unseen set** (100 new messy chats, 27 Dec 2026, written after everything above and run before any change): **91% first run with Gemini, 87% rules only**. The misses were real (a time correction lost, typos, "yes cancel it", "keep the old address") and three of my own labels contradicted the brief. After the fixes: 99% both ways. One miss left on purpose: a "why didn't the courier call?" question goes to a person. First reports: `eval/results/unseen-first-run-ai.json`, `eval/results/unseen-first-run-rules.md`.
- **Load test** (`eval/results/load-test.txt`): 1,000 customers at once, each double-tapping "yes", with the TMS failing 8% of calls and losing 15% of write replies: 4,000 requests, 0 failed, 1,000 deliveries booked, 0 booked twice, median reply 1.3 s, 95th percentile 2.8 s (rules only; the TMS limit was lifted for this part). On one key with the real 30-call limit (window shrunk to 3 s): 0 refusals from the TMS. The first run found 9 refusals (fixed in the limiter) and 265 connection timeouts from the test opening 1,000 new connections at once (now a pool of 200, like a webhook sender).
- **₹ cost per rescued shipment**: ₹0.27 all-in (₹0.01 LLM, the rest WhatsApp templates), against ₹175 RTO cost avoided.

## AI usage log

**AI inside the product**
- **Understanding messages:** Gemini (`gemini-3.5-flash-lite`, backups in `GEMINI_FALLBACK_MODELS`) or Claude, only when a key is set. It gets PII-masked text and only fills a JSON form (date, slot, address, intent). It never writes replies and never calls the TMS. Rules run every time and work alone.
- **Voice notes:** the same model turns a voice note into text.
- **Translations:** `scripts/translate-templates.js` used Gemini once to translate the reply templates into Bengali, Telugu, Marathi and Kannada. The result was reviewed and committed; nothing is translated at run time.
- **Cost:** every call's tokens and ₹ are saved in `llm_usage` and shown in the console (about ₹0.01 of AI per rescue).

**AI used to build it**
- **Claude (Anthropic), through Claude Code**, was the coding assistant for the whole project: planning, writing and refactoring code, tests and docs, running the evals, finding and fixing bugs, the redesign, and the Render deploy.
- How it was used: I described each feature and the brief's rules; Claude proposed and wrote code in small commits; every commit had to pass `npm test` before the next step; eval misses were turned into rules and tests. The commit history shows each step.
- What was checked by hand: the brief's rules (read-back before any write, STOP, no promises), the eval labels, the screens, and the deploy settings. Secrets were never given to the AI to commit: keys live only in `.env` (ignored by git) and in Render's settings.

## Docs

- [docs/discovery.md](docs/discovery.md): problem, users, scope, metrics, week-1 rollout gates, risks
- [ARCHITECTURE.md](ARCHITECTURE.md): how a message travels through the system, idempotency design
- [docs/incident-playbook.md](docs/incident-playbook.md): what to do about a wrong reschedule (kill switch, correction)
- [docs/walkthrough.md](docs/walkthrough.md): demo script, module-by-module explanation, likely questions

## Configuration

See [.env.example](.env.example). Key values: `PUBLIC_URL`, `TMS_BASE_URL`, `TMS_API_KEY`, `ENABLE_EVAL_HOOKS`, `LLM_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`, `ANTHROPIC_API_KEY`, `LLM_MODEL`, `REMINDER_AFTER_MS`, `HANDOFF_AFTER_MS`, `VOICE_AFTER_MS`, `TWILIO_*`, `OPS_PASSWORD`, `QUIET_HOURS`, `AB_TEST`, `DAY_REMINDER_HOUR`, `UPLOAD_DIR`, `OUTBOX_DIR`.

## Deploy

A `Dockerfile` and `render.yaml` are included. On Render: New → Blueprint → this repo. Render then asks for `PUBLIC_URL` (the service's own address), `OPS_PASSWORD` (the console password), `GEMINI_API_KEY` and, optionally, `TMS_API_KEY`; the test hooks are already on (`ENABLE_EVAL_HOOKS=true`). Check it with `GET /health`.

The live demo runs this way on Render's free plan. The free plan sleeps after 15 minutes without visitors and forgets the SQLite database when it sleeps or restarts, so a free UptimeRobot monitor calls `/health` every 5 minutes to keep it awake (one always-on service fits in the free 750 hours a month). Every push to `main` redeploys and starts with an empty database. For real use, pick a paid plan with a disk: `render.yaml` has the lines ready to uncomment.

## Data

`data/pilot-pack/` is the organisers' pilot pack v1.1: 2,000 NDR events (as the sandbox seeds them), 300 labelled conversations in English, Hindi, Hinglish and Tamil, the client brief and the kickoff transcript. Each eval conversation creates a fresh NDR with `POST /v1/sandbox/ndr` and checks the gold outcome against what the TMS shows afterwards.
