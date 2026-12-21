// Runs the mock TMS on its own port: `npm run mock-tms`.
import { createMockTms } from './app.js';

const port = Number(process.env.MOCK_TMS_PORT || 4010);
const { app } = createMockTms({
  errorRate: Number(process.env.MOCK_TMS_ERROR_RATE ?? 0.08),
  lostWriteRate: Number(process.env.MOCK_TMS_LOST_WRITE_RATE ?? 0.15),
});
app.listen(port, () => console.log(`Mock TMS listening on http://localhost:${port}`));
