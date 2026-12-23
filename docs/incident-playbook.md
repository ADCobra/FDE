# Incident playbook: a wrong reschedule

**Example (a real one).** A customer writes "kal subah nahi, parso shaam" ("not tomorrow morning, day after tomorrow evening"). When we ran this drill on our own build, the bot got the day right (day after tomorrow) but took the slot from the *negated* part and booked the **morning**. In production the courier would arrive in the morning, nobody would be home, and it would be the second failed attempt. Section 5 shows how we fixed it.

The goal is to fix it for this customer within the hour, stop it from happening to anyone else, and make sure it can't come back.

## 1. Detect (minutes)
How we find out:
- **The customer tells us**, in the chat or on a call. The ops console shows the chat with the full conversation.
- **The daily write audit.** Ops compares each written outcome with the last customer message in 50 random chats. The chat and the *Technical details* section (draft and written outcome) show both side by side.
- **Metric spike.** A second NDR on a shipment we "rescued" in the last 48 hours, or a jump in the human takeover rate.

## 2. Contain (first 15 minutes)
- If it looks like more than one case, or we can't explain it yet: choose **More → Pause all TMS updates** in the console header (the kill switch, `POST /api/ops/kill-switch`). The bot keeps talking and confirming, but every outcome is **held for ops review** instead of being written to the TMS. The customer is told "our team will check and confirm shortly". Ops writes held outcomes with **Approve and save to TMS**.
- Nothing else stops. Reminders, STOP handling and human takeover keep working.

## 3. Correct the shipment (same hour)
1. Open the conversation and click **Take over chat**. The bot pauses and the customer sees "a Dellivery team member has joined".
2. Apologise in plain words. Don't promise anything about money: the bot's refund/discount guard checks bot replies, not what ops types, so this is on us.
3. Choose **More → Fix the booked date or time**, enter the right date and slot. This writes a **new re-attempt with a new idempotency key** (`revision 1`). The old key would have been deduplicated, which is correct for retries but wrong for a correction. The timeline shows `outcome_correction` with the previous and new values.
4. Check **TMS writes** → the new write and its trace, and **Check live TMS state** → the latest re-attempt has the right date and slot.
5. The customer gets the confirmation of the new slot.

## 4. Find the cause (same day)
The timeline has everything needed: the masked customer text, what we understood (rules vs LLM), the draft, the confirmation the customer said "yes" to, and the write.

Ask, in this order:
1. **Did we read it back right?** If the confirmation said "tomorrow morning" and the customer said "yes", the bot did its job: the customer confirmed the wrong thing. Fix the wording of the confirmation so it's harder to miss (for example, the weekday and date in bold).
2. **Did we understand it wrong?** For example, a negation ("nahi") or two dates in one message. Find whether the rules or the LLM produced the wrong date. In the merge, rules win on dates, so this is almost always a rules gap.
3. **Did the write go wrong?** Payload vs draft mismatch, or a retry that landed twice. The write trace shows every attempt and read-back. This would be a bug in `writeback.js`.

## 5. Fix and prevent (within 2 days)
- Add the exact message as a case in `eval/adversarial.json` with a `checks` block (`date_offset`, `slot`). It must fail before the fix and pass after.
- Fix the rule or template. Run `npm test`, `npm run eval:adversarial` and `npm run eval -- --chaos`. All must stay green.
- Resume write-backs (**▶ Resume write-backs**). Watch the next 50 written outcomes by hand.
- Note in the weekly report: count of affected shipments, time to detect, time to correct, root cause, and the new test.

## The drill's own fix
- Cause (step 4, question 2): `parseSlot` returned the first slot word it found, even when the clause said "nahi".
- Fix: split the message into clauses and take the slot from the last clause that isn't negated. If the only slot is negated ("subah nahi"), ask again instead of guessing.
- Tests: `adv_46` and `adv_47` in `eval/adversarial.json`, and a unit test in `test/nlu.test.js`. The full eval stayed at the same accuracy.

## What we never do
- Edit the TMS by hand outside the console. That bypasses the ledger and the timeline, and it's how double bookings happen.
- Delete the wrong write from the ledger. It's the audit trail. Corrections are new writes with a new key.
- Offer money to make up for it. The bot can't, and ops escalates to the brand if compensation is needed.
