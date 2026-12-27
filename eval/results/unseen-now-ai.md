# Eval report

- Conversations: **100** (eval/unseen.json)
- TMS: local mock
- NLU: llm (gemini-3.5-flash-lite) + rules
- **Outcome accuracy: 99%**
- **TMS state consistent with outcome: 100%** (no double re-attempts)
- Rescued shipments: 70
- LLM: 108 calls, 47089 in / 9396 out tokens, ₹0.72
- **₹ cost per rescued shipment: ₹0.2 all-in** (LLM alone ₹0.01)
- TMS writes: 87 succeeded, 0 reconciled after a lost response, 0 failed

## ₹ cost per rescued shipment
All spend divided by rescued shipments (spend on chats that did not rescue is included).

| | Total | Per rescue |
|---|---|---|
| LLM (47089 in + 9396 out tokens, 108 calls) | ₹0.72 | ₹0.01 |
| WhatsApp templates (100 × ₹0.136) | ₹13.6 | ₹0.19 |
| Voice calls (0 × ₹2) | ₹0 | ₹0 |
| **Total** | **₹14.32** | **₹0.2** |

Tokens per rescue: 807. Each ₹1 spent avoids about ₹855 of RTO cost (at ₹175 per RTO).
WhatsApp rate: Meta's India utility template, ₹0.115 + 18% GST; replies inside the 24-hour window are free. Voice is an estimate (VOICE_CALL_INR).

## By language
| Language | n | Accuracy |
|---|---|---|
| en | 54 | 98.1% |
| hinglish | 19 | 100% |
| tanglish | 4 | 100% |
| ta | 5 | 100% |
| hi | 6 | 100% |
| bn | 3 | 100% |
| te | 3 | 100% |
| mr | 3 | 100% |
| kn | 3 | 100% |

## By scenario
| Scenario | n | Accuracy |
|---|---|---|
| typos | 2 | 100% |
| ramble | 1 | 100% |
| emoji_only_then_text | 1 | 100% |
| time_number | 2 | 100% |
| correction | 2 | 100% |
| negation | 2 | 100% |
| weekday | 2 | 100% |
| pick_offer | 2 | 100% |
| ask_slot_after | 1 | 100% |
| note_and_time | 2 | 100% |
| tanglish | 2 | 100% |
| caps_shouting | 1 | 100% |
| long_confirm | 1 | 100% |
| hinglish_slang | 1 | 100% |
| out_of_window | 3 | 100% |
| sunday | 1 | 100% |
| address_messy | 2 | 100% |
| address_typo_pin | 1 | 100% |
| address_two_msgs | 1 | 100% |
| address_pin_word | 1 | 100% |
| address_unserviceable | 1 | 100% |
| address_tamil | 1 | 100% |
| address_hindi | 1 | 100% |
| address_landmark_inline | 1 | 100% |
| address_patna | 1 | 100% |
| cod_prepaid | 3 | 100% |
| cod_later_day | 2 | 100% |
| cod_menu_1 | 1 | 100% |
| cod_back_to_cash | 1 | 100% |
| cod_tanglish | 1 | 100% |
| refuse | 3 | 100% |
| refuse_then_keep | 1 | 100% |
| refuse_tanglish | 1 | 100% |
| refuse_menu_4 | 1 | 100% |
| not_ordered | 1 | 100% |
| not_ordered_family | 1 | 100% |
| not_ordered_hinglish | 1 | 100% |
| not_ordered_then_cancel | 1 | 100% |
| opt_out | 4 | 100% |
| opt_out_hindi | 1 | 100% |
| opt_out_tamil | 1 | 100% |
| human | 3 | 100% |
| human_hindi | 1 | 100% |
| call_me_note | 1 | 100% |
| human_after_tries | 1 | 100% |
| money | 2 | 100% |
| abuse | 1 | 100% |
| abuse_repeat | 1 | 100% |
| injection | 1 | 100% |
| off_topic | 1 | 100% |
| hindi_script | 2 | 100% |
| hindi_refuse | 1 | 100% |
| tamil_script | 2 | 100% |
| tamil_prepaid | 1 | 100% |
| bengali | 2 | 100% |
| bengali_refuse | 1 | 100% |
| telugu | 2 | 100% |
| telugu_stop | 1 | 100% |
| marathi | 2 | 100% |
| marathi_refuse | 1 | 100% |
| kannada | 2 | 100% |
| kannada_human | 1 | 100% |
| code_switch | 2 | 100% |
| silence_then_answer | 1 | 100% |
| question_first | 1 | 100% |
| greeting_first | 1 | 100% |
| only_question | 1 | 0% |
| date_numeric | 1 | 100% |
| date_words | 1 | 100% |
| no_then_fix | 1 | 100% |
| confirm_hinglish_ok | 1 | 100% |

## Misses
- still_talking → escalated: 1
