/**
 * Physics Walkie-Talkie — co-op server entry point (`npm start`).
 *
 * Serves public/ and owns the two-player room protocol. The pieces live in
 * server/:
 *
 *   index.js       builds the Express app, socket.io and the stores
 *   rooms.js       the Guide/Operator room protocol: seats, joins, reconnects
 *   room-state.js  the room record, seat rules and star rating (pure)
 *   campaign.js    level picks, restarts and star reports
 *   verdicts.js    the server-judged verdict for every mission type
 *   relay.js       telemetry, radio and presence between the seats
 *   levels.js      public/levels.json and the role-filtered level payloads
 *   leaderboard.js the lobby's fastest-teams board
 *   exam.js        the CLIL pre/post test API
 *   limits.js      flood guards and text-field caps
 *   store.js       data/rooms.json + data/exams.json persistence
 *
 * Environment: PORT (default 3000), DATA_DIR (default ./data), CORS_ORIGINS (optional comma-separated list of
 * other sites allowed to open the co-op socket).
 */

'use strict';

const { createServer } = require('./server/index');
const { TOTAL_LEVELS } = require('./server/levels');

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
  console.log(`  ${TOTAL_LEVELS} missions loaded from public/levels.json`);
}, (err) => {
  console.error(`Could not start the server on port ${PORT}: ${err.message}`);
  process.exit(1);
});
