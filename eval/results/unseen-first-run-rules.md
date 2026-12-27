# Eval report

- Conversations: **100** (eval/unseen.json)
- TMS: local mock
- NLU: rules only
- **Outcome accuracy: 87%**
- **TMS state consistent with outcome: 100%** (no double re-attempts)
- Rescued shipments: 64
- LLM: 0 calls, 0 in / 0 out tokens, ₹0
- **₹ cost per rescued shipment: ₹0.21 all-in** (LLM alone ₹0)
- TMS writes: 79 succeeded, 0 reconciled after a lost response, 0 failed

## ₹ cost per rescued shipment
All spend divided by rescued shipments (spend on chats that did not rescue is included).

| | Total | Per rescue |
|---|---|---|
| LLM (0 in + 0 out tokens, 0 calls) | ₹0 | ₹0 |
| WhatsApp templates (100 × ₹0.136) | ₹13.6 | ₹0.21 |
| Voice calls (0 × ₹2) | ₹0 | ₹0 |
| **Total** | **₹13.6** | **₹0.21** |

Tokens per rescue: 0. Each ₹1 spent avoids about ₹824 of RTO cost (at ₹175 per RTO).
WhatsApp rate: Meta's India utility template, ₹0.115 + 18% GST; replies inside the 24-hour window are free. Voice is an estimate (VOICE_CALL_INR).

## By language
| Language | n | Accuracy |
|---|---|---|
| en | 54 | 79.6% |
| hinglish | 19 | 89.5% |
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
| typos | 2 | 0% |
| ramble | 1 | 100% |
| emoji_only_then_text | 1 | 100% |
| time_number | 2 | 100% |
| correction | 2 | 0% |
| negation | 2 | 100% |
| weekday | 2 | 100% |
| pick_offer | 2 | 50% |
| ask_slot_after | 1 | 0% |
| note_and_time | 2 | 100% |
| tanglish | 2 | 100% |
| caps_shouting | 1 | 100% |
| long_confirm | 1 | 0% |
| hinglish_slang | 1 | 100% |
| out_of_window | 3 | 100% |
| sunday | 1 | 100% |
| address_messy | 2 | 100% |
| address_typo_pin | 1 | 100% |
| address_two_msgs | 1 | 100% |
| address_pin_word | 1 | 100% |
| address_unserviceable | 1 | 0% |
| address_tamil | 1 | 100% |
| address_hindi | 1 | 100% |
| address_landmark_inline | 1 | 100% |
| address_patna | 1 | 100% |
| cod_prepaid | 3 | 100% |
| cod_later_day | 2 | 100% |
| cod_menu_1 | 1 | 100% |
| cod_back_to_cash | 1 | 100% |
| cod_tanglish | 1 | 100% |
| refuse | 3 | 66.7% |
| refuse_then_keep | 1 | 100% |
| refuse_tanglish | 1 | 100% |
| refuse_menu_4 | 1 | 100% |
| not_ordered | 1 | 0% |
| not_ordered_family | 1 | 100% |
| not_ordered_hinglish | 1 | 0% |
| not_ordered_then_cancel | 1 | 100% |
| opt_out | 4 | 100% |
| opt_out_hindi | 1 | 100% |
| opt_out_tamil | 1 | 100% |
| human | 3 | 100% |
| human_hindi | 1 | 100% |
| call_me_note | 1 | 100% |
| human_after_tries | 1 | 100% |
| money | 2 | 100% |
| abuse | 1 | 0% |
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
- reattempt_scheduled → still_talking: 6
- reattempt_scheduled, but slot MORNING ≠ EVENING: 2
- rto_confirmed → still_talking: 1
- escalated → still_talking: 2
- still_talking → closed_abusive: 1
- still_talking → escalated: 1
