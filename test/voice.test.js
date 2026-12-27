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

test('Gemini allowance used up: the next model answers, and the tired one rests until Google says', async () => {
  const { transcribeAudio, geminiModels } = await import('../src/agent/llm.js');
  const saved = { ...config.llm };
  const savedDisabled = process.env.LLM_DISABLED;
  delete process.env.LLM_DISABLED;
  Object.assign(config.llm, { provider: 'gemini', geminiApiKey: 'test-key', geminiModel: 'main-model', geminiFallbackModels: ['backup-model'] });
  const asked = [];
  const fakeFetch = async (url) => {
    const model = decodeURIComponent(url.split('/models/')[1].split(':')[0]);
    asked.push(model);
    if (model === 'main-model') {
      return { status: 429, ok: false, json: async () => ({ error: { message: 'quota', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '600s' }] } }) };
    }
    return { status: 200, ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'kal shaam' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } }) };
  };
  try {
    const first = await transcribeAudio({ audio: 'AAAA' }, fakeFetch);
    assert.equal(first.text, 'kal shaam');
    assert.equal(first.model, 'backup-model');
    assert.deepEqual(asked, ['main-model', 'backup-model']);
    assert.deepEqual(geminiModels(), ['backup-model']);                        // main model rests…
    assert.deepEqual(geminiModels(Date.now() + 601_000), ['main-model', 'backup-model']); // …until its allowance is back
    asked.length = 0;
    await transcribeAudio({ audio: 'AAAA' }, fakeFetch);
    assert.deepEqual(asked, ['backup-model']);
  } finally {
    Object.assign(config.llm, saved);
    if (savedDisabled === undefined) delete process.env.LLM_DISABLED; else process.env.LLM_DISABLED = savedDisabled;
  }
});
