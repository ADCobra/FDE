# Discovery note: Dellivery NDR Rescue

## 1. Problem
Dellivery ships for ~2,000 D2C brands. About 18% of cash-on-delivery (COD) orders fail on the first attempt (an NDR, "non-delivery report"). Every NDR that turns into a return-to-origin (RTO) costs the brand ₹150–₹200 in reverse logistics, plus the lost sale. Today the ops team calls customers by hand, which is slow, expensive and only reaches a fraction of them before the courier gives up.

## 2. Users
| User | What they need |
|---|---|
| End customer (COD buyer) | A quick, low-effort way to get the parcel: pick a new slot, fix the address, or pay online, in their own language. |
| Dellivery ops agent | One place to see every NDR, what the bot did, and to take over a chat when the bot should not continue. |
| Ops head / brand manager | Numbers: how many NDRs we contacted, how many we saved, how fast, and what it cost. |
| TMS (system user) | Clean, exactly-once write-backs: re-attempt scheduled, address updated, payment mode changed, RTO confirmed. |

## 3. Today's process
1. Courier marks the attempt failed with a reason code in the TMS.
2. NDR shows up in an ops queue the next morning.
3. An ops agent calls the customer (often unreachable), then edits the shipment in the TMS by hand.
4. If nobody acts within the courier's window (usually 2–3 attempts), the parcel goes RTO automatically.

Pain points: calls happen late, in one language, with no record of what was said, and manual TMS edits sometimes double-book re-attempts.

## 4. What we are building (scope)
- **Ingest** NDR events from the TMS (polling with pagination, plus a webhook endpoint).
- **Agent** that opens the right conversation per failure reason on a WhatsApp-style chat, replies in the customer's language (English, Hindi, Hinglish, Tamil, Tanglish), and collects a structured outcome: new date and slot, corrected address with pincode and landmark, switch to prepaid, or a confirmed return. It confirms the outcome back before acting, sends one reminder if there is no reply, and closes politely on refusal or abuse.
- **Write-back** to the TMS with retries, backoff, rate limiting and idempotency (no double reschedules even when the TMS loses the response to a write that succeeded), plus a per-shipment timeline of every event.
- **Ops console**: live list with filters, conversation view, human takeover, and metrics.
- **Safety**: PII masked before any LLM call and in logs, no refund or discount promises, "STOP" opts the customer out.
- **Good to have / bonus**: per-brand config (tone, allowed actions, languages), an eval harness on the sample conversations with ₹ cost per rescued shipment, outbound voice call for non-repliers, pincode serviceability check, replies in Tamil and Hindi script.

## 5. Non-scope (for this 5-day pilot)
- Real WhatsApp Business API onboarding (template approval, opt-in records). The web chat uses the same message interface, so swapping the channel is an adapter change.
- Payments: we change the payment mode in the TMS and share a link placeholder; collecting money is the payment provider's job.
- Courier dispatch and route planning; we only tell the TMS what the customer wants.
- Refunds, cancellations of prepaid orders, and anything that changes the order value.
- Authentication and roles for the ops console (single shared console in the pilot).

## 6. Success metrics
| Metric | Definition | Pilot target |
|---|---|---|
| **RTO rate** (north star) | NDR shipments that end in RTO ÷ all NDR shipments | From today's baseline (assume ~45% of NDRs) down by 10 points |
| **Re-attempt success** | Re-attempts that deliver ÷ re-attempts scheduled by the agent | ≥ 70% |
| Contact rate | NDRs where the customer replied ÷ NDRs contacted | ≥ 50% |
| Rescue rate | NDRs with a rescue outcome written back (new slot, address fix, prepaid) ÷ contacted | ≥ 35% |
| Time to resolve | Median time from first message to outcome written | < 2 hours |
| Write-back correctness | Duplicate or wrong TMS writes found in audit | 0 |
| Cost per rescued shipment | LLM + messaging cost ÷ rescued shipments | < ₹5 (vs ₹150–200 saved) |
| Opt-out and complaint rate | STOP replies and abuse escalations ÷ contacted | < 3% |

Re-attempt success and RTO rate need delivery results from the TMS after the pilot window; the console tracks the leading indicators (contacted, resolved, rescued %, time to resolve) live.

## 7. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Double reschedule when the TMS times out after a successful write | Local write ledger keyed by idempotency key, `Idempotency-Key` header, and a read-back of the shipment before any retry of an ambiguous failure. |
| TMS rate limit (30 req/min) and random 500s | Shared sliding-window limiter per API key, exponential backoff with jitter, honouring `Retry-After`. |
| Wrong outcome from the LLM (for example a misread date) | LLM only extracts intent and fields; a deterministic state machine decides, validates dates and pincodes, and always reads the outcome back to the customer for a "yes" before writing. Rule-based NLU is the fallback when the LLM is unavailable or refuses. |
| Customer PII leaking to a third party | Phone, email, name, pincode and house numbers are masked before the LLM call and in logs; address text is parsed locally. |
| Bot promises a refund or discount | Replies come from reviewed templates; an outbound guard blocks refund/discount wording in every supported language. |
| Annoying customers | One reminder only, one voice call only, STOP honoured instantly and remembered per phone number. |
| Abuse or off-topic chats | Polite close on abuse, gentle steer back on off-topic, human takeover on request. |
| Language coverage gaps | Script and keyword detection for 5 language variants; brands can restrict languages; unknown falls back to English with a number menu. |

## 8. Open questions for Dellivery
- Exact courier cut-off: can a re-attempt be booked for the same day, and how many days ahead?
- Which brands allow the prepaid switch, and who sends the payment link?
- Is there a WhatsApp Business number and approved templates for the first outbound message?
