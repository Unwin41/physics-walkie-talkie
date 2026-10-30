/**
 * Physics Walkie-Talkie — co-op server entry point (`npm start`).
 *
 * Serves public/ and owns the two-player room protocol. The pieces live in
 * server/:
 *
 *   index.js    builds the Express app, socket.io and the stores
 *   rooms.js    the Guide/Operator room protocol and every verdict
 *   levels.js   public/levels.json and the role-filtered level payloads
 *   teacher.js  the read-only /teacher feed
 *   exam.js     the CLIL pre/post test API
 *   store.js    data/rooms.json + data/exams.json persistence
 *
 * Environment: PORT (default 3000), TEACHER_KEY (optional console secret),
 * DATA_DIR (default ./data), CORS_ORIGINS (optional comma-separated list of
 * other sites allowed to open the co-op socket).
 */

'use strict';

const { createServer } = require('./server/index');

const PORT = process.env.PORT || 3000;

const instance = createServer({
  dataDir: process.env.DATA_DIR,
  teacherKey: process.env.TEACHER_KEY,
  corsOrigins: process.env.CORS_ORIGINS
});

process.on('SIGINT', () => { instance.flushSync(); process.exit(0); });
process.on('SIGTERM', () => { instance.flushSync(); process.exit(0); });
process.on('beforeExit', () => instance.flushSync());

instance.listen(PORT).then((port) => {
  console.log(`Physics Walkie-Talkie co-op server listening on http://localhost:${port}`);
  console.log(`  ${require('./server/levels').TOTAL_LEVELS} missions loaded from public/levels.json`);
});
