# Dellivery NDR Rescue

An AI agent that saves failed cash-on-delivery shipments. When a delivery fails (an NDR), it messages the customer on a WhatsApp-style chat in their language, works out what they want (a new slot, a corrected address, paying online, or returning the parcel), confirms it, and writes the result back to the transport management system (TMS) exactly once. Ops watch everything live and can take over any chat.

- Discovery note: [docs/discovery.md](docs/discovery.md)
- Architecture: [docs/architecture.md](docs/architecture.md)

## Quick start (local)

Requires Node.js 22.13 or newer (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env
npm run dev
```

`npm run dev` starts a local mock TMS on port 4010 and the app on port 3000. Then open:
- **Ops console**: http://localhost:3000
- Click **Start next 5 NDRs**, pick a conversation, and click **💬 Customer chat** to play the customer.

To use the hosted sandbox instead of the mock, set `TMS_BASE_URL` in `.env` (and optionally `TMS_API_KEY`; otherwise a tenant is created with `POST /v1/sandbox/tenants`), then run `npm start`.

To turn on the LLM, set `GEMINI_API_KEY` (from https://aistudio.google.com/apikey) or `ANTHROPIC_API_KEY` in `.env`. With both set, Gemini is used unless `LLM_PROVIDER=anthropic`. Without a key, the rule-based understanding is used and everything still works. The default Gemini model is `gemini-3.5-flash-lite`; change it with `GEMINI_MODEL`.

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

## Tests and eval

```bash
npm test                    # unit + end-to-end tests (mock TMS with random 500s and lost responses)
npm run eval -- --chaos     # replay the 300 sample conversations, writes eval/report.md
npm run eval:adversarial    # 47 hand-written hard cases, writes eval/report-adversarial.md
```

Latest local results:
- **Sample set** (synthetic, TMS chaos on): 99.7% outcome accuracy, 100% TMS consistency, 102 lost write responses reconciled with no double booking. These conversations were written alongside the rules, so this number is optimistic.
- **Adversarial set** (written separately from the rules: changes of mind, vague slots, wrong pincodes, Tamil and Hindi script, abuse, off-topic, prompt injection, negation): 82% on the first run; every miss became a fix and a test; now 100% with rules only and with Gemini.
- **₹ cost per rescued shipment**: about ₹0.19 all-in (₹0.01 LLM, the rest WhatsApp templates), against ₹175 RTO cost avoided.

## Docs

- [docs/discovery.md](docs/discovery.md): problem, users, scope, metrics, week-1 rollout gates, risks
- [docs/architecture.md](docs/architecture.md): how a message travels through the system, idempotency design
- [docs/incident-playbook.md](docs/incident-playbook.md): what to do about a wrong reschedule (kill switch, correction)
- [docs/walkthrough.md](docs/walkthrough.md): demo script, module-by-module explanation, likely questions

## Configuration

See [.env.example](.env.example). Key values: `TMS_BASE_URL`, `TMS_API_KEY`, `ENABLE_EVAL_HOOKS`, `LLM_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `ANTHROPIC_API_KEY`, `LLM_MODEL`, `REMINDER_AFTER_MS`, `VOICE_AFTER_MS`, `TWILIO_*`.

## Deploy

A `Dockerfile` and `render.yaml` are included. On Render: New → Blueprint → this repo, then set `PUBLIC_URL`, `GEMINI_API_KEY` and (optionally) `TMS_API_KEY`. Note: SQLite lives on the container's disk, so data resets on redeploy unless a persistent disk is attached.

## Data

`data/` holds a **synthetic** pilot pack (`npm run generate-data`) used until the official pack is available: 2,000 NDR events and 300 labelled conversations in English, Hindi, Hinglish, Tamil and Tanglish, including abusive and off-topic ones. The official files can replace them; `eval/run.js` and `mock-tms/` accept the common field names.
