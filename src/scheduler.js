// Follow-ups for customers who go quiet (M3 "one reminder" + bonus voice call):
//   agent spoke, no reply for REMINDER_AFTER_MS  -> send ONE reminder
//   still no reply VOICE_AFTER_MS after that     -> ONE outbound voice call (if the brand allows)
//   still nothing GIVE_UP_AFTER_MS after the start -> mark "no_response"
import { config } from './config.js';
import { brandConfig } from './brands.js';
import { log } from './util/log.js';

export function createScheduler({ db, orchestrator, now = () => Date.now() }) {
  let timer = null;

  async function tick() {
    const { reminderAfterMs, voiceAfterMs, giveUpAfterMs } = config.followUp; // read each tick so it can be tuned live
    const t = now();
    for (const conv of db.listAwaitingCustomer()) {
      const lastAgent = Date.parse(conv.last_agent_at);
      const started = Date.parse(conv.created_at);
      try {
        if (!conv.reminder_sent_at) {
          if (t - lastAgent >= reminderAfterMs) orchestrator.sendReminder(conv);
        } else if (!conv.voice_called_at && brandConfig(conv.brand).voice_call) {
          if (t - Date.parse(conv.reminder_sent_at) >= voiceAfterMs) await orchestrator.placeVoiceCall(conv);
        } else if (t - started >= giveUpAfterMs) {
          orchestrator.markNoResponse(conv);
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
