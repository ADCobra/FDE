// Voice channel: TwiML, Twilio signature check, and the trial "demo number" redirect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { config } from '../src/config.js';
import { twiml, validTwilioSignature, createVoiceChannel } from '../src/channels/voice.js';

test('TwiML escapes the script and gathers one digit', () => {
  const x = twiml({ script: 'Press 1 <now> & "go"', language: 'ta', gatherUrl: 'https://x.test/g?a=1&b=2' });
  assert.match(x, /numDigits="1"/);
  assert.match(x, /&lt;now&gt; &amp; &quot;go&quot;/);
  assert.match(x, /language="ta-IN"/);
  assert.match(x, /a=1&amp;b=2/);
});

test('Twilio signature: valid passes, tampered fails', () => {
  const token = 'test_token';
  const url = 'https://ndr.example.com/api/voice/gather/cv_1';
  const params = { Digits: '1', CallSid: 'CA123' };
  const sig = crypto.createHmac('sha1', token).update(url + 'CallSidCA123Digits1').digest('base64');
  assert.equal(validTwilioSignature(url, params, sig, token), true);
  assert.equal(validTwilioSignature(url, { ...params, Digits: '3' }, sig, token), false);
  assert.equal(validTwilioSignature(url, params, undefined, token), false);
});

test('with a demo number set, the call goes there, not to the customer', async () => {
  const saved = { ...config.twilio };
  Object.assign(config.twilio, { accountSid: 'AC1', authToken: 't', fromNumber: '+15550001111', demoTo: '+919800000000' });
  let sent;
  const fetchImpl = async (url, opts) => { sent = new URLSearchParams(opts.body); return { ok: true, json: async () => ({ sid: 'CA9' }) }; };
  try {
    const r = await createVoiceChannel({ fetchImpl }).call({ conv: { id: 'cv_1', customer_phone: '+917000000000', language: 'hi' }, script: 'नमस्ते' });
    assert.equal(r.call_sid, 'CA9');
    assert.equal(sent.get('To'), '+919800000000');
    assert.match(sent.get('StatusCallback'), /\/api\/voice\/status\/cv_1$/);
  } finally {
    Object.assign(config.twilio, saved);
  }
});
