# Discovery note: Dellivery NDR Rescue

## 1. Problem and today's process
Dellivery ships for about 2,000 D2C brands. Around 18% of cash-on-delivery (COD) orders fail on the first attempt (an NDR, "non-delivery report"). Each NDR that ends in a return to origin (RTO) costs the brand ₹150–200 plus the lost sale.

Today the NDR reaches an ops queue the next morning, an agent calls (often unreachable) and edits the shipment in the TMS by hand; after 2–3 failed attempts the parcel goes back. Pain points: late calls, one language, no record of what was said, and manual edits that sometimes double-book re-attempts.

## 2. Users
- **COD customer**: a low-effort way to get the parcel (new slot, fixed address, pay online), in their own language.
- **Ops agent**: one place to see every NDR and what the bot did, and to take over a chat.
- **Ops head / brand manager**: how many NDRs were contacted and saved, how fast, at what cost.
- **TMS (system user)**: exactly-once write-backs (re-attempt, address, payment mode, RTO).

## 3. Scope
- **Ingest** NDRs from the TMS (paginated polling, plus a webhook).
- **Agent** on a WhatsApp-style chat: an opening per failure reason, replies in 9 languages (English, Hindi, Hinglish, Tamil, Tanglish, Bengali, Telugu, Marathi, Kannada), a structured outcome (new slot, corrected address with pincode and landmark, prepaid, or a confirmed return), a read-back before acting, one reminder, a polite close on refusal or abuse.
- **Write-back** with rate limiting, retries and idempotency, and a per-shipment timeline.
- **Ops console** (live list, filters, takeover, metrics, kill switch) and **safety** (PII masked before the LLM and in logs, no refund promises, STOP honoured).
- **Extras**: brand config, eval harness with ₹ cost per rescue, voice call, pincode serviceability, Hindi and Tamil script.

**Not in this pilot:** WhatsApp Business onboarding (the web chat uses the same message interface, so the channel is an adapter change), collecting money (we switch the payment mode and send a test pay link), courier dispatch, refunds and cancellations, per-person console accounts.

## 4. Success metrics
| Metric | Definition | Pilot target |
|---|---|---|
| **RTO rate** (north star) | NDR shipments ending in RTO ÷ all NDRs | 10 points below baseline (~45%) |
| **Re-attempt success** | Re-attempts delivered ÷ booked by the agent | ≥ 70% |
| Contact rate | Customers who replied ÷ contacted | ≥ 50% |
| Rescue rate | Rescue written back ÷ contacted | ≥ 35% |
| Time to resolve | Median, first message to outcome written | < 2 h |
| Write-back errors | Duplicate or wrong TMS writes | 0 |
| Cost per rescue | LLM + WhatsApp + voice ÷ rescued | < ₹5 (eval: about ₹0.25) |
| Opt-out rate | STOP and abuse ÷ contacted | < 3% |

The first two need delivery results after the pilot; the console shows the rest live.

## 5. Week-1 rollout
Day 1–2: 3 brands, 10% of their NDRs, with a random holdout left on manual calls, so the RTO drop is measured rather than assumed; ops reviews every written outcome. Day 3–5: 50% if every gate holds. Day 6–7: 100% for those brands, then decide on wave 2.

| Watched daily | Pause or roll back if |
|---|---|
| Wrong or duplicate TMS writes (all audited) | any ([incident playbook](incident-playbook.md)) |
| Wrong outcomes (ops reviews 50 chats a day) | > 2% |
| Reply rate / rescue rate / STOP + abuse | < 40% / < 25% / > 3% |
| Human takeovers / median time to resolve / cost per rescue | > 15% / > 2 h / > ₹5 |
| Re-attempts delivered, treated vs holdout (D+2) | not better by day 7 |

## 6. Risks
| Risk | Mitigation |
|---|---|
| TMS loses the reply to a write that worked | Idempotency-key ledger and header, read-back before any retry |
| 30 requests a minute per key, random 500s | Sliding-window limiter per key, backoff with jitter, `Retry-After` honoured |
| Wrong outcome (a misread date) | The LLM only extracts; code decides, checks dates and pincodes, asks for YES. Kill switch and correction |
| PII leaks, refund promises | PII masked before the LLM and in logs; reviewed templates plus an outbound guard in every language |
| Annoying customers | One reminder, one call, STOP remembered per phone number |

## 7. Open questions for Dellivery
- The real courier cut-off: same-day re-attempts, and how many days ahead?
- Which brands allow the prepaid switch, and who sends the payment link?
- Is there a WhatsApp Business number with approved templates for the first message?
