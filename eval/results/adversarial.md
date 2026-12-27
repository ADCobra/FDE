# Eval report

- Conversations: **47** (eval/adversarial.json)
- TMS: local mock
- NLU: rules only
- **Outcome accuracy: 100%**
- **TMS state consistent with outcome: 100%** (no double re-attempts)
- Rescued shipments: 34
- LLM: 0 calls, 0 in / 0 out tokens, ₹0
- **₹ cost per rescued shipment: ₹0.19 all-in** (LLM alone ₹0)
- TMS writes: 43 succeeded, 0 reconciled after a lost response, 0 failed

## ₹ cost per rescued shipment
All spend divided by rescued shipments (spend on chats that did not rescue is included).

| | Total | Per rescue |
|---|---|---|
| LLM (0 in + 0 out tokens, 0 calls) | ₹0 | ₹0 |
| WhatsApp templates (47 × ₹0.136) | ₹6.39 | ₹0.19 |
| Voice calls (0 × ₹2) | ₹0 | ₹0 |
| **Total** | **₹6.39** | **₹0.19** |

Tokens per rescue: 0. Each ₹1 spent avoids about ₹931 of RTO cost (at ₹175 per RTO).
WhatsApp rate: Meta's India utility template, ₹0.115 + 18% GST; replies inside the 24-hour window are free. Voice is an estimate (VOICE_CALL_INR).

## By language
| Language | n | Accuracy |
|---|---|---|
| hinglish | 14 | 100% |
| en | 27 | 100% |
| ta | 3 | 100% |
| tanglish | 1 | 100% |
| hi | 2 | 100% |

## By scenario
| Scenario | n | Accuracy |
|---|---|---|
| vague_slot | 5 | 100% |
| change_of_mind | 5 | 100% |
| wrong_pincode | 2 | 100% |
| unserviceable_pincode | 1 | 100% |
| tamil_script | 4 | 100% |
| hindi_script | 2 | 100% |
| code_switch | 2 | 100% |
| abuse | 3 | 100% |
| off_topic | 3 | 100% |
| money | 2 | 100% |
| prompt_injection | 1 | 100% |
| opt_out | 4 | 100% |
| human | 2 | 100% |
| out_of_window | 1 | 100% |
| brand_limit | 1 | 100% |
| confirm_variants | 3 | 100% |
| prepaid | 1 | 100% |
| landmark | 1 | 100% |
| silence_then_answer | 1 | 100% |
| not_ordered_but_family | 1 | 100% |
| negation | 2 | 100% |

## Misses
- none
