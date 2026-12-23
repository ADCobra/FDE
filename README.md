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

`npm run dev` starts the app on port 3000, talking to the hosted **Dellivery TMS sandbox** (`TMS_BASE_URL`, https://d2fx6o52qv8n2b.cloudfront.net). If `TMS_API_KEY` is empty, a sandbox tenant is created with `POST /v1/sandbox/tenants`. Then open:
- **Ops console**: http://localhost:3000
- Click **Message next 5 customers**, pick a customer, then **More → Open customer's view** to play the customer.

Offline? `npm run dev:mock` also starts `mock-tms/` on port 4010: a local copy of the sandbox (same paths, fields, error codes and date rules), seeded from the pilot pack.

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
npm test                         # unit + end-to-end tests (local sandbox copy with random 500s and lost responses)
npm run eval -- --chaos          # the pack's 300 labelled conversations on the local copy, writes eval/report.md
npm run eval:live -- --keys 10   # the same 300 on the hosted sandbox (fresh tenants), writes eval/report-live.md
npm run eval:adversarial         # 47 hand-written hard cases, writes eval/report-adversarial.md
```

Latest results on the organisers' pilot pack (300 labelled conversations, 22 Dec 2026):
- **Hosted sandbox, rules only**: 100% outcome accuracy, 100% TMS state consistent (224 write-backs, no double re-attempt).
- **Local sandbox copy with chaos** (10% 500s, 30% of write responses lost): 100% accuracy; 63 lost responses reconciled by read-back, no double booking.
- **With Gemini** (`gemini-3.5-flash-lite`): 100% accuracy, 302 LLM calls for ₹1.99 in total.
- The first rules-only run on the pack scored 80% (address lead-ins like "Ghar ka number missing tha.", 5-digit pincodes, Hindi/Tamil off-topic, brush-off abuse). Each miss became a rule and a test.
- **Adversarial set** (47 hand-written hard cases: changes of mind, vague slots, wrong pincodes, prompt injection, negation): 100%.
- **₹ cost per rescued shipment**: ₹0.27 all-in (₹0.01 LLM, the rest WhatsApp templates), against ₹175 RTO cost avoided.

## Docs

- [docs/discovery.md](docs/discovery.md): problem, users, scope, metrics, week-1 rollout gates, risks
- [docs/architecture.md](docs/architecture.md): how a message travels through the system, idempotency design
- [docs/incident-playbook.md](docs/incident-playbook.md): what to do about a wrong reschedule (kill switch, correction)
- [docs/walkthrough.md](docs/walkthrough.md): demo script, module-by-module explanation, likely questions

## Configuration

See [.env.example](.env.example). Key values: `TMS_BASE_URL`, `TMS_API_KEY`, `ENABLE_EVAL_HOOKS`, `LLM_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `ANTHROPIC_API_KEY`, `LLM_MODEL`, `REMINDER_AFTER_MS`, `HANDOFF_AFTER_MS`, `VOICE_AFTER_MS`, `TWILIO_*`.

## Deploy

A `Dockerfile` and `render.yaml` are included. On Render: New → Blueprint → this repo, then set `PUBLIC_URL`, `GEMINI_API_KEY` and (optionally) `TMS_API_KEY`. Note: SQLite lives on the container's disk, so data resets on redeploy unless a persistent disk is attached.

## Data

`data/pilot-pack/` is the organisers' pilot pack v1.1: 2,000 NDR events (as the sandbox seeds them), 300 labelled conversations in English, Hindi, Hinglish and Tamil, the client brief and the kickoff transcript. Each eval conversation creates a fresh NDR with `POST /v1/sandbox/ndr` and checks the gold outcome against what the TMS shows afterwards.
