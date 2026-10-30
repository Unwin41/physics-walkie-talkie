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
const { mountTeacher } = require('./teacher');
const { attachRooms } = require('./rooms');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
  const teacherKey = options.teacherKey || '';

  const roomStore = createRoomStore(dataDir);
  const examStore = createExamStore(dataDir);
  /** roomId -> room */
  const rooms = new Map();

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
  });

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

  mountTeacher(app, { rooms, roomStore, examStore, teacherKey });
  mountExam(app, examStore);
  const protocol = attachRooms(io, { rooms, roomStore });

  return {
    app,
    io,
    server,
    rooms,
    roomStore,
    examStore,
    /** Resolves with the bound port (pass 0 for a free one). */
    listen(port) {
      return new Promise((resolve) => {
        server.listen(port, () => resolve(server.address().port));
      });
    },
    /** Stop accepting traffic and write everything to disk. */
    async close() {
      protocol.closeAll();
      await new Promise((resolve) => io.close(() => resolve()));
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
