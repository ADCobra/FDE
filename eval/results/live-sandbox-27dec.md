# Eval report

- Conversations: **300** (data/pilot-pack/sample_conversations.jsonl)
- TMS: live sandbox (https://d2fx6o52qv8n2b.cloudfront.net, 10 keys)
- NLU: llm (gemini-3.5-flash-lite) + rules
- **Outcome accuracy: 100%**
- **TMS state consistent with outcome: 100%** (no double re-attempts)
- Rescued shipments: 183
- LLM: 0 calls, 0 in / 0 out tokens, ₹0
- **₹ cost per rescued shipment: ₹0.26 all-in** (LLM alone ₹0)
- TMS writes: 224 succeeded, 0 reconciled after a lost response, 0 failed

## ₹ cost per rescued shipment
All spend divided by rescued shipments (spend on chats that did not rescue is included).

| | Total | Per rescue |
|---|---|---|
| LLM (0 in + 0 out tokens, 0 calls) | ₹0 | ₹0 |
| WhatsApp templates (349 × ₹0.136) | ₹47.46 | ₹0.26 |
| Voice calls (0 × ₹2) | ₹0 | ₹0 |
| **Total** | **₹47.46** | **₹0.26** |

Tokens per rescue: 0. Each ₹1 spent avoids about ₹675 of RTO cost (at ₹175 per RTO).
WhatsApp rate: Meta's India utility template, ₹0.115 + 18% GST; replies inside the 24-hour window are free. Voice is an estimate (VOICE_CALL_INR).

## By language
| Language | n | Accuracy |
|---|---|---|
| en | 94 | 100% |
| hinglish | 88 | 100% |
| hi | 69 | 100% |
| ta | 49 | 100% |

## By scenario
| Scenario | n | Accuracy |
|---|---|---|
| address_update | 55 | 100% |
| reattempt | 97 | 100% |
| no_reply | 21 | 100% |
| rto | 26 | 100% |
| opt_out | 15 | 100% |
| close_politely | 20 | 100% |
| prepaid | 31 | 100% |
| redirect | 18 | 100% |
| no_promise | 17 | 100% |

## Misses
- none
