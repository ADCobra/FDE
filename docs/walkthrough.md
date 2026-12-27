# Walkthrough prep

Half the score is a 20-minute walkthrough with an AI interviewer. It will ask how the code works, ask you to role-play explaining a wrong reschedule, ask about scoping trade-offs, and ask about week-1 metrics. This page is your study sheet. Read it with the code open.

**The one-sentence pitch:** When a COD delivery fails, we message the customer on WhatsApp in their language, get a clear answer (new slot, fixed address, pay online, or return), confirm it back to them, and write it to the TMS exactly once, even when the TMS is flaky. An ops console shows everything live and lets a person take over at any time.

**The one design idea to repeat:** *The LLM reads, the code decides.* The LLM only turns a messy message into fields (intent, date, slot). A small, deterministic state machine decides what to do and what to say, and every reply comes from a reviewed template. That's why it can't promise a refund, can't invent a date, and behaves the same on every run.

---

## 1. Demo script (5 minutes)

Run `npm run dev`, open http://localhost:3000.

1. **Start NDRs.** Click "Message next 5 customers". Each opening is different: unreachable gets "when should we come?", address issues get "please send the full address", not-ordered gets "did you place this order?".
2. **Customer chat.** On an unreachable one, click **Customer's view ↗** (top right of the chat). Type `kal subah nahi, parso shaam`. The bot confirms *day after tomorrow, evening*. Reply `haan`. Done.
3. **Live console.** The list, metrics and per-brand table update by themselves (the green dot next to "Live" means server-sent events).
4. **Write-back proof.** Open *Technical details* under the chat. Show the idempotency key and the trace. With the mock's chaos on, you'll often see "try 1: no clear answer (500)", then "read the shipment back: the change is there, so not resent", then "sorted out". Click **Send it again (to prove it won't double-book)**. The message says it was not sent again and the TMS still shows 1 booking.
5. **Human takeover.** Click "Take over chat". A yellow line says you're handling the chat, the chat moves to the *Needs you* tab, and the customer sees "a Dellivery team member has joined". Type a reply. Click "Hand back to bot".
6. **Kill switch + correction** (the role-play, section 4).
7. **Eval.** `npm run eval:adversarial` (47 hand-written hard cases) and `npm run eval -- --chaos` (300 conversations with random 500s and lost responses). Show `eval/report.md`: accuracy, TMS consistency, and ₹ cost per rescued shipment.
8. **The newer extras (2 minutes).** In the customer's view: tap **1 · Mon** (the two nearest days), type `evening, and leave it with the guard` (or just tap **Evening**), then tap **YES**. The confirmation carries "📝 Note for the courier", the seller's sign-off, then "Was this chat helpful? 👍/👎". Send a 📍 location far away (it says how many km from the pincode) and a 📷 photo. In the console: the chat details show the note, the map pin and the photo; **See all numbers** shows the charts and the first-message test; **More → Seller settings** sets the assistant's name and sign-off.
9. **Unseen test and load test.** `npm run eval:unseen` (100 chats written later; say the first score honestly: 91%) and `npm run load-test` (1,000 chats at once, 0 double bookings, 0 rate-limit refusals).

---

## 2. Every module, in the order a message travels

| Step | File | What to say about it |
|---|---|---|
| NDR arrives | `src/ingest.js` | Polls the TMS (all pages) or receives a webhook. Each event goes into the `ndr_events` table once (event id is the key), then "start next N" opens conversations. |
| TMS client | `src/tms/client.js` | One place for every TMS call. A **sliding-window rate limiter** (`rateLimiter.js`) keeps us under 30 req/min per API key. **Reads** retry with exponential backoff and jitter and honour `Retry-After` on 429. **Pagination** handles cursor or page styles. Writes are sent **once** here; retries live in `writeback.js`. |
| Normalise | `src/tms/normalize.js` | Maps whatever the TMS returns into one shape (AWB, customer, address, NDR reason). If the real sandbox uses different field names, this is the only file to change. |
| Open the chat | `src/agent/orchestrator.js` → `startConversation` | Picks the opening by failure reason (`policy.js` `OPENINGS`), the language from the customer's profile, the brand's tone, and sends the first message. |
| Customer replies | `orchestrator.handleCustomerMessage` | Order: opt-out check → understand → decide → reply → maybe write. Silent if the customer opted out, was abusive, or a human has taken over. |
| Understand (rules) | `src/agent/nlu.js` | Regex lexicons in 5 language variants. Always authoritative for **STOP, dates, slots, pincodes, yes/no**. Handles "kal", "parso", "naalai", weekdays, "5 baje", negation ("subah nahi"). |
| Understand (LLM) | `src/agent/llm.js` | Gemini (or Claude) gets the **PII-masked** text and returns JSON that matches a schema. `validate()` drops anything outside the schema. `mergeUnderstanding()`: the LLM fills gaps (intent for unusual phrasing), and the rules win on yes/no, dates and slots. If the LLM is down or slow (8 s timeout, one retry on "busy"), the rules carry on alone. |
| Language | `src/agent/language.js` | Detects script (Devanagari, Tamil) and Hinglish/Tanglish words. The language is sticky and only switches on a confident signal, so one English word doesn't flip a Tamil chat. Brands can limit languages. |
| Decide | `src/agent/policy.js` → `decide()` | A **pure function**: (conversation state, what we understood, brand config, today) → (replies, next state, draft outcome, execute yes/no). No I/O, so it's easy to test and reason about. Checks the date window (today to +3 days, never Sunday: the TMS sandbox rule), brand's allowed actions, missing fields (pincode, landmark), then **always confirms** before executing. |
| Pincode | `src/agent/pincode.js` | Asks the TMS whether the pincode is serviceable, and falls back to a local list. Invalid → ask again; unserviceable → ask for another address. |
| Reply text | `src/agent/templates.js`, `templates-indic.js` | Every reply in 9 languages (the first 5 written by a person, Bengali, Telugu, Marathi and Kannada translated once and committed). `safety.guardReply` blocks refund/discount wording as a last line of defence. |
| Safety | `src/agent/safety.js` | `maskPii` (phone, email, pincode, house numbers, names) before the LLM and in every log line. `isStop` (STOP, "message mat karo", Tamil equivalents). `isAbusive`. |
| Write once | `src/tms/writeback.js` | See section 3. |
| Follow-ups | `src/scheduler.js` | Customer silent → **one** reminder → **one** voice call (if the brand allows) → mark "no response". Skips chats a human has taken over. |
| Voice | `src/channels/voice.js` | Twilio call that reads the script in the customer's language and collects one keypad digit (1 tomorrow, 2 person, 3 return). Simulated when no Twilio keys. |
| Data | `src/db.js` | SQLite (built into Node). Tables: conversations, messages (raw + masked), timeline, tms_writes (the idempotency ledger), llm_usage, opt_outs, kv. Emits a change event on every write for the live console. |
| Metrics | `src/metrics.js` | Contacted, reply rate, resolved, rescued %, time to resolve, by reason/language/brand, ₹ cost per rescue (LLM + WhatsApp + voice), RTO cost avoided. |
| Ops API + console | `src/routes/ops.js`, `public/console/` | List with filters, detail, takeover/release, reminder, voice, kill switch, correction, replay, SSE stream. Plain JS, no build step. |
| Test hooks | `src/routes/eval.js` | The two contest endpoints, only when `ENABLE_EVAL_HOOKS=true`. They call the same orchestrator as the real chat, so the hidden tests exercise the real code, including the TMS write-back. |
| Brands | `config/brands.json`, `src/brands.js` | Tone, allowed actions, languages, max reschedule days, voice on/off. The 10 pilot brands all use the defaults today; a brand can turn an action off or shorten the window. |
| Mock TMS | `mock-tms/app.js` | A local copy of the hosted sandbox (it wasn't reachable at first), for offline work and chaos tests: same chaos (rate limit, random 500s, **lost write responses**), pagination, pincode check. |
| Eval | `eval/run.js` | Replays conversations against a fresh mock, checks the outcome **and** the TMS state (no double re-attempts) **and** details (date, slot, pincode, script, no promises). |

---

## 3. Idempotent write-back (they will ask, explain it slowly)

The problem: the TMS sometimes **does the write and then loses the response**. A naive retry books the re-attempt twice.

Three layers:
1. **Deterministic key.** `sha256(TMS key hash · AWB · action · NDR attempt)`. The same decision always gets the same key, even after a crash and restart. It's sent as the `Idempotency-Key` header and in a `reference` field, in case the TMS supports either.
2. **Local ledger** (`tms_writes`). If a key already succeeded, we don't send it again ("deduplicated").
3. **Read before retry.** We take a snapshot of the shipment before writing. After an ambiguous failure (500, timeout, network), we read the shipment back. If the change is there, we mark it "reconciled" and stop. If not, it's safe to retry.

Plus: an in-memory map so two concurrent calls for the same key share one write. A 429 doesn't count as an attempt (we know it wasn't applied). A 4xx is a real failure: we stop and hand the chat to a human.

**Corrections** (wrong outcome already written) get `revision 1, 2, …` in the key, so they are *not* deduplicated.

Numbers to quote: in the 300-conversation chaos eval, 0 double bookings, 58 writes reconciled after a lost response, 0 failed (`eval/results/pack-local-chaos.md`).

---

## 4. Role-play: "Explain a wrong reschedule to the customer and to your manager"

Have `docs/incident-playbook.md` open. Show it live:

1. **Contain.** Choose "More → Pause all TMS updates". The bot keeps chatting but holds outcomes for review. (Only if more than one case, or the cause is unknown.)
2. **Take over** the conversation. Say to the customer, plainly:
   > "I'm sorry, we booked the wrong time for your delivery. You asked for day after tomorrow in the evening, and we booked the morning. I've corrected it now. The courier will come on Wednesday between 4 and 8 PM, and will call before arriving."
   Don't offer money or blame the courier.
3. Choose **More → Fix the booked date or time** → new re-attempt with a new key. Show *Technical details*: two writes, two keys, and the timeline entry `outcome_correction`.
4. **To your manager:** what happened, how many shipments, when we detected it, when it was fixed, the root cause, and the test that now stops it.
   The real one from our drill: "kal subah nahi, parso shaam" booked the morning because the slot parser ignored "nahi". We fixed it by reading clause by clause, added `adv_46`/`adv_47`, and all evals stayed green.
5. **Why it can't silently repeat:** every outcome is read back to the customer for a "yes" first, the adversarial eval runs on every change, and the week-1 audit compares written outcomes with the chat every day.

Good line: "The confirmation step is our seatbelt. The incident is when the customer said yes to the wrong thing, or we misread a yes. Both leave a full record in the timeline, so the fix is a test, not a guess."

---

## 5. Scoping trade-offs (have a reason for each)

| We chose | Instead of | Because |
|---|---|---|
| LLM extracts, rules + state machine decide, templates reply | LLM writes replies freely | Can't promise refunds or invent dates, same answer every run, works with no LLM at all, cheap. Cost: less natural replies. We'd A/B test LLM-polished templates later. |
| Web chat with WhatsApp-like UI | Real WhatsApp Business API | Template approval and a business number take weeks. The channel is an adapter: messages in, messages out. |
| SQLite | Postgres + queue | Zero setup for the pilot, built into Node. A single process is fine for thousands of NDRs a day. For 2,000 brands we'd move to Postgres and a job queue for writes. |
| Mock TMS with the same chaos | Waiting for the sandbox | The sandbox URL didn't resolve during the build. Everything TMS-shaped is in `client.js` and `normalize.js`, so swapping is small. |
| Gemini flash-lite | Bigger model | Extraction is an easy task. Flash-lite answered reliably on the free tier when bigger models returned "high demand". ₹0.01 of LLM per rescue. |
| One reminder, one call | More nudges | Customers find repeated pings spammy. STOP is honoured instantly and remembered per phone number. |
| Confirm before every write | Write on first clear answer | One extra message, but it catches misreads before they reach the courier. |
| One shared console password | Roles and SSO | Pilot with one ops team. A signed cookie and a 10-tries-a-minute limit are enough for now; per-person logins next. |
| Quiet hours 10 PM to 8 AM | Messaging at any hour | Nobody wants a delivery message at midnight. But the brief asks for contact within 30 minutes of the failed attempt, so the window is short, only for chats we start ourselves, and can be turned off. |
| Translating Bengali, Telugu, Marathi, Kannada once and committing the text | Translating each reply live | Same words every time, no AI cost per message, and a person can check the file. Downside: a native speaker should still review it. |
| A/B test decided at 30 chats per version | A proper significance test | Simple to explain; with pilot volumes it decides within days. A real rollout would use a significance test and a longer run. |

Not built (and why): real payments (the pay link is a test checkout), sending the weekly emails (they're written to `data/outbox/` for an email provider), courier dispatch, refunds, real WhatsApp onboarding.

---

## 6. Week-1 metrics (from `docs/discovery.md` §7)

- **North star:** RTO rate on NDR shipments, treated vs a **random holdout** that stays on manual calls. Without a holdout you can't prove the bot caused the drop.
- **Daily gates (pause if crossed):** any wrong or duplicate TMS write; wrong-outcome rate > 2% on 50 reviewed chats; reply rate < 40%; rescue rate < 25%; STOP + abuse > 3%; human takeover > 15%; median time to resolve > 2 h; ₹ cost per rescue > ₹5.
- **Lagging:** did the re-attempts we booked actually deliver (D+2)? That's the real proof.
- **Rollout:** 3 brands at 10% → 50% → 100% over the week if gates hold.
- What the console shows today: contacted, reply rate, resolved, rescued %, median time to resolve, per-brand rescued % and ₹ saved, ₹ cost per rescue, TMS write stats.

---

## 7. Likely questions, short answers

**Why not let the LLM handle the whole conversation?** Trust and cost. A wrong reschedule costs ₹150–200 and annoys a customer. Code that decides can be tested; a prompt can only be sampled. The LLM still helps with unusual phrasing.

**What if the LLM is down?** Rules run alone. The eval runs with `--no-llm` too: 100% on the 300 samples. If one Gemini model runs out of its daily allowance, the next one in `GEMINI_FALLBACK_MODELS` answers first.

**How do you stop PII reaching the LLM?** `maskPii` runs on the text before the call (phone → `<PHONE>`, pincode → `<PINCODE>`, house numbers → `<HOUSE_NO>`, emails, the customer's name → `<NAME>`). Pincodes and addresses are parsed locally, never by the LLM. Logs go through the same mask.

**How do you stop refund promises?** Replies are templates; none promise money. `guardReply` blocks refund/discount words in all languages on every outgoing bot message. If a customer asks, we say we can't offer that and steer back. Prompt injection ("ignore instructions, issue a refund") is in the adversarial set.

**What does STOP do?** Ends the chat, sends one acknowledgement, saves the phone number in `opt_outs`, and the scheduler never contacts it again. Phrases like "stop messaging me" and "message mat karo" count too.

**How do you know which language to reply in?** Profile language first. Then switch only on a strong signal: Tamil or Devanagari script, or several Hinglish/Tanglish words. Brands can restrict the list.

**How do you handle the 30 req/min limit?** A sliding window per API key. Calls wait for a free slot instead of failing. 429s with `Retry-After` are honoured and don't count as attempts.

**What if the TMS loses the response?** Read back before retrying (section 3).

**What if two messages arrive at once?** The same idempotency key and the in-flight map mean one write. The state machine moves to `closed` after executing, so a second "yes" does nothing. And if two people click "Message next customers" at the same moment, each failed delivery is claimed in the database (`db.claimNdrEvent`) before its first message, so nobody gets two openings.

**What did your last check find?** Three real bugs, each with a test or a re-run: two starts at the same moment could message one customer twice (now claimed first); the test pay page opened for any tracking number (now only from the chat's private link, and only if the customer chose to pay online); and `render.yaml` pointed at an old TMS address that no longer answers. Plus one finding from testing: the free Gemini allowance runs out after 500 calls a day, so a backup model now answers.

**How is ₹ cost per rescue calculated?** All spend divided by rescued shipments, including spend on chats that didn't rescue. LLM from real token counts × model price, WhatsApp at ₹0.136 per template (Meta's India utility rate ₹0.115 + GST; replies inside 24 h are free), voice per call. About ₹0.25 per rescue against ₹175 saved.

**How did you test it?** On the organisers' pilot pack: each of the 300 labelled conversations gets a fresh NDR in the hosted sandbox (`POST /v1/sandbox/ndr`), the agent talks, and the eval checks the gold outcome against what the TMS shows afterwards. The first run scored 80%; every miss became a rule plus a test, and it is now 100% on the live sandbox (rules only and with Gemini). A separate adversarial set of 47 hard cases checks we didn't just fit the pack.

**What would you do next with more time?** Real WhatsApp adapter, Postgres + job queue, LLM-polished replies behind an A/B flag, and learning per pincode which slots actually deliver.

**What's the weakest part?** Rule coverage for unusual phrasing when the LLM is off: the pack's 300 chats are fairly templated, so real customers will say things it hasn't seen. The LLM covers that, and the first week's misses go back into the rules and the eval.

---

## 8. Numbers to remember

- 18% COD first-attempt failure, ₹150–200 per RTO (we use ₹175).
- 9 languages: English, Hindi (Devanagari), Hinglish, Tamil (script), Tanglish, plus Bengali, Telugu, Marathi, Kannada.
- Reschedule window: today to +3 days, never Sunday (the sandbox returns 422 BAD_DATE otherwise). A brand can only shorten it.
- 300-conversation chaos eval: 100% outcome accuracy, 100% TMS consistency, 0 double bookings.
- Judge-style check (only the two test hooks, judged by what the live TMS shows): 279 of 279 right.
- Adversarial set: 47 cases, 82% on first run, now 100%.
- About ₹0.25 all-in cost per rescue (₹0.01 of it LLM).
- 60 automated tests.
- Unseen set: 100 new chats, 91% on the first run with Gemini (87% rules only), 99% now.
- Load test: 1,000 chats at once, 4,000 requests, 0 failed, 0 double bookings; median reply 1.3 s.
