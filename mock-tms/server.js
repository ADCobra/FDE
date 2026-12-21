// Runs the mock TMS on its own port: `npm run mock-tms`.
//
// API keys are saved to data/mock-tms-tenants.json and re-created on start, so a
// key the app already holds keeps working after a restart. (Shipments start
// fresh each time; the mock keeps them in memory only.)
import fs from 'node:fs';
import { createMockTms } from './app.js';

const port = Number(process.env.MOCK_TMS_PORT || 4010);
const KEYS_FILE = process.env.MOCK_TMS_KEYS_FILE || 'data/mock-tms-tenants.json';
const saved = fs.existsSync(KEYS_FILE) ? JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) : [];

const { app, createTenant } = createMockTms({
  errorRate: Number(process.env.MOCK_TMS_ERROR_RATE ?? 0.08),
  lostWriteRate: Number(process.env.MOCK_TMS_LOST_WRITE_RATE ?? 0.15),
  onTenantCreated: (t) => {
    saved.push({ name: t.name, api_key: t.apiKey });
    fs.writeFileSync(KEYS_FILE, JSON.stringify(saved, null, 2));
  },
});
for (const t of saved) createTenant(t.name, t.api_key);
app.listen(port, () => console.log(`Mock TMS listening on http://localhost:${port} (${saved.length} saved API keys restored)`));
