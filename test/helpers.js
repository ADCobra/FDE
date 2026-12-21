// Shared test helpers: an in-process mock TMS on a random port.
import { createMockTms } from '../mock-tms/app.js';
import fs from 'node:fs';

process.env.NODE_ENV = 'test';

let seedCache;
export function seedEvents(n = 60) {
  seedCache ||= JSON.parse(fs.readFileSync('data/ndr_events.json', 'utf8'));
  return seedCache.slice(0, n);
}

export async function startMockTms(options = {}) {
  const mock = createMockTms({ seedEvents: seedEvents(options.n ?? 60), ...options });
  const server = await new Promise((resolve) => { const s = mock.app.listen(0, () => resolve(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tenant = mock.createTenant('test');
  return { ...mock, server, baseUrl, apiKey: tenant.apiKey, tenant, close: () => new Promise((r) => server.close(r)) };
}

export const fastSleep = () => Promise.resolve();

// Finds a shipment in the seed data with a given reason code.
// `index` picks the 1st, 2nd, ... match so tests don't share a shipment.
export function awbWithReason(code, n = 60, index = 0) {
  return seedEvents(n).filter((e) => e.reason_code === code)[index]?.awb;
}
