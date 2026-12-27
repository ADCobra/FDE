# Architecture

```
                ┌──────────────┐  poll /v1/ndr?status=open (pages) ┌─────────────────┐
                │   TMS        │ ─────────────────────────────────▶ │ ingest.js       │
                │ (sandbox or  │ ◀── webhook POST /api/webhooks ─── │ NDR queue (DB)  │
                │  mock-tms/)  │                                    └────────┬────────┘
                └──────▲───────┘                                             │ start
                       │ write-back (idempotent)                             ▼
┌──────────────┐  ┌────┴──────────────┐   ┌───────────────────────────────────────────┐
│ customer     │  │ tms/client.js     │   │ agent/orchestrator.js                      │
│ web chat     │◀▶│ tms/writeback.js  │◀──│  safety → understand → policy → templates │
│ /chat/:id    │  └───────────────────┘   │  (nlu.js rules + llm.js on masked text)   │
└──────────────┘                          └───────┬───────────────────────────────────┘
       ▲ eval hooks /api/eval/*                   │ timeline, messages, writes
       │                                          ▼
┌──────┴───────┐                          ┌───────────────┐       ┌──────────────────┐
│ contest tests│                          │ SQLite (db.js)│◀──────│ ops console  /   │
└──────────────┘                          └───────────────┘       │ metrics.js       │
                                                  ▲               └──────────────────┘
                                          scheduler.js (reminder → voice call → no_response)
```

## One message, end to end
1. `POST /api/chat/:id/messages` (or the eval hook) calls `orchestrator.handleCustomerMessage`.
2. The message is stored twice: raw (for ops) and PII-masked (`safety.maskPii`) for logs and the LLM.
3. If the customer opted out, was abusive, or a human took over, the agent stays silent.
4. **Understand**: `nlu.understandRules` always runs (STOP, dates, slots, pincode, address, landmark). If an API key is set, `llm.understandWithLlm` gets the *masked* text and returns structured JSON; `mergeUnderstanding` keeps the rules' deterministic fields. A pincode is checked for serviceability (TMS, then a local list).
5. **Decide**: `policy.decide` is a pure state machine. It returns templates to send, the next state, the draft outcome, and `execute: true` only after the customer said YES to a read-back.
6. **Execute**: `orchestrator.execute` turns the draft into TMS writes (`reattempt`, `address`, `paymentMode`, `rto`) and runs each through `writeback.idempotentWrite`.
7. **Reply**: templates are rendered in the conversation's language (sticky, switches only on a confident signal, limited to the brand's languages). `guardReply` blocks any refund/discount wording.
8. Every step is appended to the per-shipment `timeline` table.

## Why the LLM only extracts
Wrong outcomes are expensive (a wrong reschedule, a parcel sent back). Letting the LLM write replies or call the TMS directly would make that harder to control. Here it only fills a JSON schema; the state machine validates dates against the brand's window, checks pincodes, and always asks for a YES before writing. If the LLM is down, slow or refuses, the rule-based path keeps working.

## Idempotent write-backs (the hard part)
The TMS sometimes applies a write and then loses the response. A blind retry would book a second re-attempt.
- **Deterministic key**: `sha256(tenant | awb | action | ndr_attempt)`. One NDR attempt can get at most one re-attempt booking, however many times the customer says "yes".
- **Local ledger** (`tms_writes`): a succeeded key is never sent again. Concurrent identical calls share one in-flight promise.
- **Header**: the key is sent as `Idempotency-Key` and as `reference`, so a TMS that supports it de-duplicates too.
- **Reconcile before retry**: after a 5xx, timeout or network error, we read the shipment back and compare it with a baseline taken before the first attempt (re-attempt count, address, payment mode, status, or our reference in its history). Only if the change is not there do we retry.
- **Rate limit**: a shared sliding-window limiter per API key keeps us under 30 req/min; 429 `Retry-After` is honoured. Reads retry with exponential backoff and jitter.

## Data model (SQLite)

One file (`DB_PATH`), WAL mode, created by `src/db.js` on start-up.

```
ndr_events ──(conversation_id)──▶ conversations ◀──(conversation_id)── messages
                                     │  awb                              llm_usage
                                     ▼
                       timeline (per AWB)      tms_writes (per idempotency key)
opt_outs (per phone)   kv (small settings and state)
```

| Table | Key | What it holds |
|---|---|---|
| `ndr_events` | `event_id` | The queue of failed deliveries from the TMS: AWB, reason, attempt, raw JSON, and the chat it started (claimed once, so no customer is messaged twice) |
| `conversations` | `id` (`cv_…`) | One chat: AWB, brand, reason, NDR attempt, language, state-machine `state`, `status`, `mode` (agent or human), `draft` (what the customer chose so far, JSON), final `outcome`; later columns add the A/B variant, feedback, quiet-hours start time, delivery-day reminder, paid time and the previous chat for a second failed try |
| `messages` | autoincrement | Every message, `text` (raw, for ops only) and `text_masked` (PII removed, for logs and the LLM), sender: customer, agent, ops or system |
| `timeline` | autoincrement, indexed by `awb` | Everything that happened to a shipment: messages, decisions, each TMS write attempt, read-back and idempotency key |
| `tms_writes` | `idempotency_key` = sha256(tenant, AWB, action, attempt) | The write ledger: payload, `pending / succeeded / failed`, attempts, whether a lost response was reconciled by reading the shipment back |
| `llm_usage` | autoincrement | Model, tokens and ₹ cost per call, for the cost-per-rescue metric |
| `opt_outs` | `phone` | Numbers that said STOP; never messaged again |
| `kv` | `k` | Small settings and state: per-brand kill switch (`writes_paused:<brand>`), brand overrides from the settings screen, the app's own sandbox key, the TMS keys it was given (looked up by hash), last poll time, weekly report sent |

## Trade-offs

| Choice | What we gain | What we give up |
|---|---|---|
| The LLM only extracts fields; a fixed state machine decides and fixed templates reply | No invented promises, every outcome is checkable, works with no LLM at all | Replies sound less free-flowing; new kinds of request need a new rule or template |
| Rules always run; the LLM is optional and only sees masked text | Free, fast, private by default; the AI is a booster, not a dependency | Rules miss some messy phrasings the LLM would catch (unseen set: 87% rules first run vs 91% with Gemini) |
| SQLite in one file instead of Postgres | Zero setup, one process, easy to read and back up | One server only; on Render's free plan the file is lost on restart (a paid disk fixes it) |
| Idempotency key per NDR attempt, plus read-back before any retry | A lost TMS response can never book a second re-attempt | Extra TMS reads after errors, which spend the 30-a-minute limit |
| Wait for the TMS write before answering a hook call | The judge sees the TMS already updated when the reply arrives | Slow replies (up to ~45 s) when the TMS rate limit is busy |
| Always ask for a YES on a read-back before writing | Wrong reschedules and wrong addresses are rare | One extra message per chat |
| Plain HTML and JS screens, no build step | Nothing to compile; easy for a beginner to read | No component library; some repeated markup |
| Web chat that looks like WhatsApp instead of the real WhatsApp API | Runs today with no Meta approval | Going live needs the WhatsApp Business API and approved templates |

## Files
| Path | What it does |
|---|---|
| `src/tms/client.js` | HTTP client: limiter, retries, pagination, single-attempt writes |
| `src/tms/writeback.js` | Idempotent writes with reconciliation |
| `src/tms/normalize.js` | Maps TMS JSON to the agent's shipment shape |
| `src/agent/nlu.js` | Rule-based understanding in 9 languages, including courier notes |
| `src/agent/language.js` | Detects the language from the script and common words |
| `src/agent/templates-indic.js` | Bengali, Telugu, Marathi and Kannada wording (made by `scripts/translate-templates.js`) |
| `src/agent/geo.js` | Map pin vs pincode area (distance check) |
| `src/agent/experiments.js` | A/B test of the first message |
| `src/agent/llm.js` | Structured extraction on masked text with Gemini (backup models when one runs out of allowance) or Claude, also voice notes to text; cost in ₹ |
| `src/agent/policy.js` | Deterministic conversation state machine |
| `src/agent/templates.js` | Every reply in en / hi / hinglish / ta / tanglish |
| `src/agent/safety.js` | PII masking, STOP, abuse, no-promise guard |
| `src/agent/pincode.js` | Pincode validity and serviceability (the TMS answer is kept for 6 hours) |
| `src/agent/orchestrator.js` | Glue: start, handle message, execute, follow-ups, ops actions |
| `src/scheduler.js` | One reminder, one voice call, then no_response; first messages held by quiet hours; delivery-day reminders; Monday seller emails |
| `src/reports.js` | Weekly seller report (page and .eml) |
| `src/auth.js` | Console password, signed cookie, login rate limit |
| `src/channels/voice.js` | Twilio call with keypad, or simulated |
| `src/ingest.js` | NDR polling and queue; each event is claimed before its first message, so two starts at once never message a customer twice |
| `src/metrics.js` | Ops metrics and ₹ per rescue |
| `src/routes/*.js` | Eval hooks, chat (text, voice, location, photo, one-tap answers), ops API, test pay page (opened by the chat's private id, only for a prepaid choice), webhook, voice callback |
| `public/` | The four screens (console, customer chat, sign-in, pay), plain HTML and JS with no build step; one shared style sheet, `public/assets/theme.css` |
| `scripts/load-test.js` | 1,000 chats at once; the rate limit on one key |
| `mock-tms/` | Local TMS with rate limit, 500s, lost responses |
| `eval/run.js` | Replays sample conversations, checks outcome and TMS state |
