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
The courier marks the attempt failed with a reason code. The NDR reaches an ops queue the next morning, an agent calls (often unreachable), then edits the shipment in the TMS by hand. If nobody acts within 2–3 attempts, the parcel goes RTO. Pain points: late calls, one language, no record of what was said, and manual edits that sometimes double-book re-attempts.

## 4. What we are building (scope)
- **Ingest** NDR events from the TMS (paginated polling plus a webhook).
- **Agent** on a WhatsApp-style chat: the right opening per failure reason, replies in the customer's language (English, Hindi, Hinglish, Tamil, Tanglish), a structured outcome (new slot, corrected address with pincode check and landmark, switch to prepaid, or a confirmed return), confirmation before acting, one reminder, polite close on refusal or abuse.
- **Write-back** with retries, backoff, rate limiting and idempotency, plus a per-shipment timeline.
- **Ops console**: live list, filters, conversation view, human takeover, metrics, kill switch.
- **Safety**: PII masked before the LLM and in logs, no refund or discount promises, STOP opts out.
- **Extras**: per-brand config, eval harness with ₹ cost per rescue, outbound voice call, pincode serviceability, Tamil and Hindi script.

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
| Cost per rescued shipment | LLM + WhatsApp + voice cost ÷ rescued shipments | < ₹5 (eval: ₹0.19) |
| Opt-out and complaint rate | STOP replies and abuse escalations ÷ contacted | < 3% |

Re-attempt success and RTO rate need delivery results from the TMS after the pilot window; the console tracks the leading indicators (contacted, resolved, rescued %, time to resolve) live.

## 7. Week-1 rollout and metrics
**Plan.** Day 1–2: 3 brands, 10% of their NDRs, with a random holdout that stays on manual calls (so the RTO drop is measured, not assumed); ops reviews every written outcome. Day 3–5: 50% if all gates hold. Day 6–7: 100% for those brands; decide on wave 2.

| Watched daily | Gate: pause or roll back if |
|---|---|
| Wrong or duplicate TMS writes (audit of all writes vs chat) | any (kill switch, see [incident playbook](incident-playbook.md)) |
| Wrong-outcome rate (ops reviews 50 chats a day) | > 2% |
| Reply rate / rescue rate | < 40% / < 25% |
| STOP + abuse rate | > 3% |
| Human takeover rate | > 15% (bot not understanding) |
| Median time to resolve | > 2 h |
| ₹ cost per rescue | > ₹5 |
| Re-attempt delivered, treated vs holdout (lagging, D+2) | not better than holdout by day 7 |

## 8. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Double reschedule when the TMS times out after a successful write | Local write ledger keyed by idempotency key, `Idempotency-Key` header, and a read-back of the shipment before any retry of an ambiguous failure. |
| TMS rate limit (30 req/min) and random 500s | Shared sliding-window limiter per API key, exponential backoff with jitter, honouring `Retry-After`. |
| Wrong outcome (for example a misread date) | LLM only extracts; a deterministic state machine decides, validates dates and pincodes, and reads the outcome back for a "yes" before writing. If one slips through: [incident playbook](incident-playbook.md) (kill switch, correction with a new idempotency key). |
| Customer PII leaking to a third party | Phone, email, name, pincode and house numbers are masked before the LLM call and in logs; address text is parsed locally. |
| Bot promises a refund or discount | Replies come from reviewed templates; an outbound guard blocks refund/discount wording in every supported language. |
| Annoying customers | One reminder only, one voice call only, STOP honoured instantly and remembered per phone number. |

## 9. Open questions for Dellivery
- Exact courier cut-off: can a re-attempt be booked for the same day, and how many days ahead?
- Which brands allow the prepaid switch, and who sends the payment link?
- Is there a WhatsApp Business number and approved templates for the first outbound message?
