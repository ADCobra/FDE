# Contest-style check (only the HTTP test hooks and the TMS)

- App: http://localhost:3200
- TMS: https://d2fx6o52qv8n2b.cloudfront.net (8 fresh sandbox keys)
- Chats: **279** from the pilot pack (every conversation with customer replies, spread evenly)
- **TMS shows the right result: 100%** (279 of 279)
- Hindi and Tamil customers answered in their script: 100% (106 chats)
- Time for one test-hook call (includes any TMS write-back): median 1.8 s, 95th percentile 12.3 s, slowest 43.8 s
- Date: 2026-12-27T11:13:08.925Z (IST day 2026-12-27)

## By language
| Language | Chats | Right in TMS |
|---|---|---|
| en | 89 | 100% |
| hinglish | 84 | 100% |
| hi | 59 | 100% |
| ta | 47 | 100% |

## By expected action
| Action | Chats | Right in TMS |
|---|---|---|
| address_update | 55 | 100% |
| reattempt | 97 | 100% |
| rto | 26 | 100% |
| opt_out | 15 | 100% |
| close_politely | 20 | 100% |
| prepaid | 31 | 100% |
| redirect | 18 | 100% |
| no_promise | 17 | 100% |

## Misses
None.
