// Follow-ups for customers who go quiet. The desk lead's rule: "One reminder.
// Then it comes to my team. We don't spam."
//   agent spoke, no reply for REMINDER_AFTER_MS     -> send ONE reminder
//   (bonus, only with real Twilio keys and if the brand allows) -> ONE voice call VOICE_AFTER_MS later
//   still no reply HANDOFF_AFTER_MS after the reminder -> hand the chat to the ops desk
import { config } from './config.js';
import { brandConfig } from './brands.js';
import { log } from './util/log.js';

export function createScheduler({ db, orchestrator, now = () => Date.now() }) {
  let timer = null;

  async function tick() {
    const { reminderAfterMs, voiceAfterMs, handoffAfterMs } = config.followUp; // read each tick so it can be tuned live
    const voiceOn = Boolean(config.twilio.accountSid);
    const t = now();
    for (const conv of db.listAwaitingCustomer()) {
      const lastAgent = Date.parse(conv.last_agent_at);
      try {
        if (!conv.reminder_sent_at) {
          if (t - lastAgent >= reminderAfterMs) orchestrator.sendReminder(conv);
          continue;
        }
        const sinceReminder = t - Date.parse(conv.reminder_sent_at);
        if (voiceOn && !conv.voice_called_at && brandConfig(conv.brand).voice_call && sinceReminder >= voiceAfterMs) {
          await orchestrator.placeVoiceCall(conv);
        } else if (sinceReminder >= handoffAfterMs) {
          orchestrator.handToOpsNoReply(conv);
        }
      } catch (err) {
        log.error('follow-up failed', { conversation: conv.id, error: err.message });
      }
    }
  }

  return {
    tick,
    start() { timer = setInterval(() => tick().catch(() => {}), config.followUp.tickMs); timer.unref?.(); },
    stop() { clearInterval(timer); },
  };
}
