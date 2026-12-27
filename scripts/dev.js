// Starts the app for local development: `npm run dev`.
// By default the app talks to the hosted Dellivery TMS sandbox (TMS_BASE_URL in .env).
// `npm run dev:mock` also starts the local copy of the sandbox (mock-tms/, seeded
// from data/pilot-pack/) and points the app at it: handy offline. It uses its own
// database file, data/app-local-tms.db (MOCK_DB_PATH to change it).
import { spawn } from 'node:child_process';
import fs from 'node:fs';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const useMock = process.argv.includes('--mock') || !process.env.TMS_BASE_URL || process.env.TMS_BASE_URL.includes('localhost:4010');

const children = [];
function run(name, args, env = {}) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.on('exit', (code) => { console.log(`[${name}] exited with ${code}`); shutdown(); });
  children.push(child);
}
function shutdown() { for (const c of children) c.kill(); process.exit(); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(useMock ? 'TMS: local mock on http://localhost:4010' : `TMS: ${process.env.TMS_BASE_URL}`);
if (useMock) run('mock-tms', ['mock-tms/server.js']);
// The local copy gets its own database file, so its chats never mix with the hosted sandbox's
// (their shipments only exist in their own TMS).
const mockEnv = { TMS_BASE_URL: 'http://localhost:4010', DB_PATH: process.env.MOCK_DB_PATH || 'data/app-local-tms.db' };
setTimeout(() => run('app', ['src/server.js'], useMock ? mockEnv : {}), useMock ? 800 : 0);
