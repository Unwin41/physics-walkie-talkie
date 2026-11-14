/**
 * Builds one server instance: Express for public/ and the HTTP APIs,
 * socket.io for the room protocol, and the JSON stores under `dataDir`.
 * server.js starts one for `npm start`; tests start their own on a free port
 * with a throwaway data directory.
 */
'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const { TOTAL_LEVELS } = require('./levels');
const { createRoomStore, createExamStore } = require('./store');
const { mountExam } = require('./exam');
const { attachRooms } = require('./rooms');
const { socketRateLimit } = require('./limits');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
  // Comma-separated browser origins allowed to open the co-op socket from
  // another site (a static host such as Vercel or itch.io). Unset keeps the
  // old open setting: the protocol carries no cookies or credentials, so an
  // origin check adds no secrecy — it only stops other sites embedding it.
  const corsOrigins = String(options.corsOrigins || '').split(',').map((o) => o.trim()).filter(Boolean);

  const roomStore = createRoomStore(dataDir);
  const examStore = createExamStore(dataDir);
  /** roomId -> room */
  const rooms = new Map();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: corsOrigins.length ? corsOrigins : '*', methods: ['GET', 'POST'] },
    // Telemetry packets are a handful of numbers; the 1 MB default let one
    // client push megabyte "telemetry" straight onto its partner's screen.
    maxHttpBufferSize: 16 * 1024
  });
  io.use(socketRateLimit);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  // The exam submit endpoint is the only JSON body consumer; 64 KB is far above
  // what twenty picked indexes need while still capping abusive payloads.
  app.use(express.json({ limit: '64kb' }));
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', rooms: rooms.size, levels: TOTAL_LEVELS });
  });

  mountExam(app, examStore);
  // Malformed or oversized JSON bodies would otherwise reach Express's default
  // handler, which answers with an HTML stack trace naming server paths.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'server_error' : 'bad_request' });
  });
  const protocol = attachRooms(io, { rooms, roomStore });

  return {
    app,
    io,
    server,
    rooms,
    roomStore,
    examStore,
    /** Resolves with the bound port (pass 0 for a free one); rejects if it cannot bind. */
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      });
    },
    /** Stop accepting traffic and write everything to disk. */
    async close() {
      await new Promise((resolve) => io.close(() => resolve()));
      // io.close() runs every socket's disconnect handler, which arms a grace
      // timer: cleared only after it, so a closed server does not evict seats
      // and rewrite rooms.json ten seconds later.
      protocol.closeAll();
      await roomStore.flush();
      await examStore.idle();
    },
    /** Blocking final save for process exit. */
    flushSync() {
      roomStore.flushSync();
      examStore.flushSync();
    }
  };
}

module.exports = { createServer };
