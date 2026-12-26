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
const { createRoomStore, createExamStore, createTimeStore } = require('./store');
const { supabaseFromEnv } = require('./supabase');
const { mountExam } = require('./exam');
const { attachRooms } = require('./rooms');
const { socketRateLimit } = require('./limits');

// Where the Android app's pages live (Capacitor, androidScheme "http").
const APP_ORIGIN = 'http://localhost';

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
  // Comma-separated browser origins allowed to open the co-op socket from
  // another site (a static host such as Vercel or itch.io). Unset keeps the
  // old open setting: the protocol carries no cookies or credentials, so an
  // origin check adds no secrecy — it only stops other sites embedding it.
  const corsOrigins = String(options.corsOrigins || '').split(',').map((o) => o.trim()).filter(Boolean);
  // An allowlist meant for websites must not lock the Android app out.
  if (corsOrigins.length) corsOrigins.push(APP_ORIGIN);

  // Supabase is optional: options.supabase (tests) or the SUPABASE_* env vars.
  const remote = options.supabase !== undefined ? options.supabase : supabaseFromEnv();
  const roomStore = createRoomStore(dataDir, remote);
  const examStore = createExamStore(dataDir, remote);
  const timeStore = createTimeStore(dataDir, remote);
  // Saved campaigns/attempts come back from Supabase before the first player.
  const ready = Promise.all([roomStore.loadRemote(), examStore.loadRemote(), timeStore.loadRemote()]);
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
    res.json({ status: 'ok', rooms: rooms.size, levels: TOTAL_LEVELS, storage: remote ? 'supabase' : 'file' });
  });

  mountExam(app, examStore);
  const protocol = attachRooms(io, { rooms, roomStore, timeStore });

  return {
    app,
    io,
    server,
    rooms,
    roomStore,
    examStore,
    timeStore,
    /** Resolves with the bound port (pass 0 for a free one). */
    async listen(port) {
      await ready;
      return new Promise((resolve) => {
        server.listen(port, () => resolve(server.address().port));
      });
    },
    /** Stop accepting traffic and write everything to disk. */
    async close() {
      protocol.closeAll();
      await new Promise((resolve) => io.close(() => resolve()));
      await ready;
      await roomStore.flush();
      await examStore.idle();
      await timeStore.idle();
    },
    /** Blocking final save for process exit. */
    flushSync() {
      roomStore.flushSync();
      examStore.flushSync();
      timeStore.flushSync();
    }
  };
}

module.exports = { createServer };
