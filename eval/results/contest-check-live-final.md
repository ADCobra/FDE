# Contest-style check (only the HTTP test hooks and the TMS)

- App: http://localhost:3200
- TMS: https://d2fx6o52qv8n2b.cloudfront.net (4 fresh sandbox keys)
- Chats: **40** from the pilot pack (every conversation with customer replies, spread evenly)
- **TMS shows the right result: 100%** (40 of 40)
- Hindi and Tamil customers answered in their script: 100% (18 chats)
- Time for one test-hook call (includes any TMS write-back): median 0.1 s, 95th percentile 15.4 s, slowest 29.7 s
- Date: 2026-12-27T11:58:10.153Z (IST day 2026-12-27)

## By language
| Language | Chats | Right in TMS |
|---|---|---|
| en | 12 | 100% |
| hinglish | 10 | 100% |
| ta | 7 | 100% |
| hi | 11 | 100% |

## By expected action
| Action | Chats | Right in TMS |
|---|---|---|
| address_update | 7 | 100% |
| opt_out | 2 | 100% |
| reattempt | 13 | 100% |
| no_promise | 4 | 100% |
| prepaid | 8 | 100% |
| close_politely | 2 | 100% |
| redirect | 2 | 100% |
| rto | 2 | 100% |

## Misses
None.
