// Outbound voice call for customers who don't reply (bonus).
//
// With Twilio credentials set, it places a real call that reads the script in
// the customer's language and collects one keypad digit (1 deliver tomorrow,
// 2 talk to a person, 3 return). The digit comes back to /api/voice/gather.
// Without credentials the call is simulated: the script is logged on the
// timeline and the ops console can play it (browser speech) and send a digit.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { log } from '../util/log.js';

// Text-to-speech voices per language (Twilio <Say> voice + language attributes).
const VOICES = {
  en: { voice: 'Polly.Raveena', language: 'en-IN' },
  hinglish: { voice: 'Polly.Aditi', language: 'hi-IN' },
  hi: { voice: 'Polly.Aditi', language: 'hi-IN' },
  ta: { voice: 'Google.ta-IN-Standard-A', language: 'ta-IN' },
  tanglish: { voice: 'Google.ta-IN-Standard-A', language: 'ta-IN' },
  bn: { voice: 'Google.bn-IN-Standard-A', language: 'bn-IN' },
  te: { voice: 'Google.te-IN-Standard-A', language: 'te-IN' },
  mr: { voice: 'Google.mr-IN-Standard-A', language: 'mr-IN' },
  kn: { voice: 'Google.kn-IN-Standard-A', language: 'kn-IN' },
};

const escapeXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

export function twiml({ script, language, gatherUrl }) {
  const v = VOICES[language] || VOICES.en;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather numDigits="1" timeout="8" action="${escapeXml(gatherUrl)}" method="POST"><Say voice="${v.voice}" language="${v.language}">${escapeXml(script)}</Say></Gather><Say voice="${v.voice}" language="${v.language}">${escapeXml(script)}</Say></Response>`;
}

export function createVoiceChannel({ fetchImpl = globalThis.fetch } = {}) {
  const { accountSid, authToken, fromNumber } = config.twilio;
  const live = Boolean(accountSid && authToken && fromNumber);

  async function call({ conv, script }) {
    const to = config.twilio.demoTo || conv.customer_phone;
    if (!live || !to) return { simulated: true, provider: 'simulated' };
    const gatherUrl = `${config.publicUrl}/api/voice/gather/${conv.id}`;
    const body = new URLSearchParams({
      To: to, From: fromNumber,
      Twiml: twiml({ script, language: conv.language, gatherUrl }),
      StatusCallback: `${config.publicUrl}/api/voice/status/${conv.id}`,
      StatusCallbackEvent: 'completed',
    });
    try {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `twilio ${res.status}`);
      return { simulated: false, provider: 'twilio', call_sid: data.sid, demo_redirect: Boolean(config.twilio.demoTo) };
    } catch (err) {
      log.warn('voice call failed, falling back to simulated', { error: err.message });
      return { simulated: true, provider: 'simulated', error: err.message };
    }
  }

  return { call, live };
}

/**
 * Checks Twilio's X-Twilio-Signature on a callback, so nobody else can press
 * keys for a customer: HMAC-SHA1 over the full URL plus the sorted POST params,
 * keyed with the auth token, base64-encoded.
 */
export function validTwilioSignature(url, params, signature, authToken = config.twilio.authToken) {
  if (!authToken || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
