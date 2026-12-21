// Starts the mock TMS and the app together for local development: `npm run dev`.
// Set TMS_BASE_URL in .env to use the hosted sandbox instead of the mock.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const useMock = !process.env.TMS_BASE_URL || process.env.TMS_BASE_URL.includes('localhost:4010');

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

if (!fs.existsSync('data/ndr_events.json')) {
  console.log('Generating synthetic pilot data…');
  await import('./generate-data.js');
}
if (useMock) run('mock-tms', ['mock-tms/server.js']);
setTimeout(() => run('app', ['src/server.js'], useMock ? { TMS_BASE_URL: 'http://localhost:4010' } : {}), useMock ? 800 : 0);
