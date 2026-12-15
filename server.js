/**
 * Physics Walkie-Talkie — co-op server entry point (`npm start`).
 *
 * Serves public/ and owns the two-player room protocol. The pieces live in
 * server/:
 *
 *   index.js    builds the Express app, socket.io and the stores
 *   rooms.js    the Guide/Operator room protocol and every verdict
 *   levels.js   public/levels.json and the role-filtered level payloads
 *   exam.js     the CLIL pre/post test API
 *   store.js    data/rooms.json + data/exams.json persistence
 *   supabase.js optional Supabase mirror of both stores
 *
 * Environment: PORT (default 3000), DATA_DIR (default ./data), CORS_ORIGINS (optional comma-separated list of
 * other sites allowed to open the co-op socket), SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (optional: keep
 * campaigns and test results in Supabase so a redeploy cannot lose them).
 */

'use strict';

const { createServer } = require('./server/index');

const PORT = process.env.PORT || 3000;

const instance = createServer({
  dataDir: process.env.DATA_DIR,
  corsOrigins: process.env.CORS_ORIGINS
});

process.on('SIGINT', () => { instance.flushSync(); process.exit(0); });
process.on('SIGTERM', () => { instance.flushSync(); process.exit(0); });
process.on('beforeExit', () => instance.flushSync());

instance.listen(PORT).then((port) => {
  console.log(`Physics Walkie-Talkie co-op server listening on http://localhost:${port}`);
  console.log(`  ${require('./server/levels').TOTAL_LEVELS} missions loaded from public/levels.json`);
});
