# Saved results

Each `npm run eval…` writes its report to `eval/report-*.md` (not kept in git, because every run
overwrites it). These are copies of the runs quoted in the main README, kept as evidence.

| File | What ran | Result |
|---|---|---|
| `contest-check-live.md` | `npm run contest-check`: 279 pack chats played only through the test hooks, judged only by the hosted sandbox TMS | 279 of 279 right |
| `contest-check-live-final.md` | the same check on the final code (40 chats, 4 fresh keys), after the last changes on 27 Dec | 40 of 40 right |
| `live-sandbox-27dec.md` | `npm run eval:live`: the 300 pack chats on the hosted sandbox, 27 Dec (AI switched on, but the key's free daily allowance was used up, so the rules answered alone) | 100%, no double re-attempts |
| `live-sandbox-rules.md` | the same, rules only (22 Dec) | 100% |
| `pack-local-chaos.md` | `npm run eval -- --chaos`: local copy with random 500s and lost write replies | 100%, lost replies sorted out by reading back |
| `adversarial.md` | `npm run eval:adversarial`: 47 hand-written hard cases | 100% |
| `unseen-first-run-rules.md`, `unseen-first-run-ai.json` | `npm run eval:unseen`: 100 messy chats written later, first run before any change | 87% rules, 91% with AI |
| `unseen-now-rules.md`, `unseen-now-ai.md` | the same after the fixes | 99% |
| `load-test.txt` | `npm run load-test`: 1,000 chats at once | 0 failed, 0 double bookings |
