/**
 * Physics Walkie-Talkie — co-op server.
 *
 * Serves public/ and owns the two-player room protocol:
 *
 *   Guide (Player 1)   — creates the room, reads the English radio order,
 *                        never sees the target force.
 *   Operator (Player 2) — joins with the 4-character frequency code and is the
 *                        only one allowed to submit a force.
 *
 * The server is the authority for the physics verdict: every submitted force
 * is judged with public/physics-eval.js, the exact module the browser uses to
 * animate the crate, so "success" on screen and "success" on the wire can never
 * disagree.
 *
 * This file was rebuilt from the deployed client build; the static half of the
 * project (index.html, app.js, physics.js, levels.json, ...) is the original.
 * Protocol notes live next to every handler.
 */

'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PhysicsEval = require('./public/physics-eval.js');
const ShadowEval = require('./public/shadow-eval.js');
const MirrorEval = require('./public/mirror-eval.js');
const LEVELS = require('./public/levels.json');

const PORT = process.env.PORT || 3000;
const TOTAL_LEVELS = LEVELS.length;

/** How long a player's seat is held after a dropped connection (ms). */
const RECONNECT_GRACE_MS = 10000;

// Unambiguous alphabet: no 0/O, 1/I/L. Codes are always 4 characters.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size, levels: TOTAL_LEVELS });
});

/** roomId -> room */
const rooms = new Map();
/** socket.id -> { roomId, role }; kept through a disconnect so a rejoin can claim it. */
const seats = new Map();

function generateRoomCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
  } while (rooms.has(code));
  return code;
}

function otherRole(role) {
  return role === 'guide' ? 'operator' : 'guide';
}

function roleLabel(role) {
  return role === 'guide' ? 'Guide' : 'Operator';
}

/**
 * Role-filtered level payload. The Guide must not receive target_force /
 * tolerance / operator_data (that is the whole information gap), and the
 * Operator must not receive the English prompt or vocabulary.
 */
function levelPayload(levelIndex, role) {
  const level = LEVELS[levelIndex];
  const levelType = level.level_type || 'physics';
  const base = {
    level_number: levelIndex + 1,
    total_levels: TOTAL_LEVELS,
    level_id: level.level_id,
    level_type: levelType,
    physics_concept: level.physics_concept
  };

  // Space exam rounds (levels 6-10): the Guide reads the planet question, the
  // Operator only receives the four candidates — the answer stays on the server.
  if (levelType === 'quiz') {
    if (role === 'guide') {
      base.guide_data = level.guide_data;
    } else {
      base.quiz_options = level.quiz_data.options.slice();
    }
    return base;
  }

  // Sun & shadow rounds (levels 11-13): the Operator drags the sun BLIND — no
  // flag, no target band on their canvas — while the Guide holds the mission
  // brief (which names the flag's distance and direction) plus the lock.
  // Both seats still need the scene geometry: the Operator draws sun/pole/
  // ruler, the Guide draws the real place the flag sits onto their CRT feed.
  // The verdict stays on the server.
  if (levelType === 'shadow') {
    const sd = level.shadow_data;
    base.pole_x = sd.pole_x;
    base.pole_height = sd.pole_height;
    base.distance = sd.distance;
    base.target_width = sd.target_width;
    base.unit = sd.unit || 'px';
    if (role === 'guide') {
      base.guide_data = level.guide_data;
    }
    return base;
  }

  // Light & mirror rounds (levels 16-20): same asymmetric split — the
  // Operator tilts the mirror blind, the Guide reads the pad's coordinates
  // from the brief and holds the lock. Both seats get the scene geometry so
  // the Guide's CRT feed draws the true mirror/laser layout.
  if (levelType === 'mirror') {
    const md = level.mirror_data;
    base.emitter_x = md.emitter_x;
    base.emitter_y = md.emitter_y;
    base.pivot_x = md.pivot_x;
    base.pivot_y = md.pivot_y;
    base.angle_start = md.angle_start;
    base.distance = md.distance;
    base.target_width = md.target_width;
    base.unit = md.unit || 'px';
    if (role === 'guide') {
      base.guide_data = level.guide_data;
    }
    return base;
  }

  const op = level.operator_data;
  base.surface_type = op.surface_type;
  base.friction_coefficient = op.friction_coefficient;

  if (role === 'guide') {
    base.guide_data = level.guide_data;
  } else {
    base.target_force = op.target_force;
    base.tolerance = op.tolerance;
    base.distance = op.distance;
    base.unit = op.unit;
  }
  return base;
}

function levelStartPayload(room, role) {
  return levelPayload(room.levelIndex, role);
}

function levelListPayload(room) {
  return {
    levels: LEVELS.map((level, index) => ({
      level_number: index + 1,
      level_type: level.level_type || 'physics',
      surface_type: level.operator_data ? level.operator_data.surface_type : null
    })),
    unlockedLevels: room.unlockedLevels,
    levelStars: room.levelStars
  };
}

function roomUpdatePayload(room) {
  return {
    hasOperator: !!room.players.operator,
    operatorName: room.players.operator ? room.players.operator.name : null,
    hasGuide: !!room.players.guide,
    guideName: room.players.guide ? room.players.guide.name : null
  };
}

function emitLevelStart(room) {
  ['guide', 'operator'].forEach((role) => {
    const seat = room.players[role];
    if (!seat) return;
    io.to(seat.id).emit('level_start', levelStartPayload(room, role));
  });
}

function seatSocket(room, role, socketId) {
  const seat = room.players[role];
  if (seat && seat.id) seats.delete(seat.id);
  seats.set(socketId, { roomId: room.id, role });
}

function detachSeat(room, role) {
  const seat = room.players[role];
  if (!seat) return;
  if (seat.id) seats.delete(seat.id);
  delete room.players[role];
  if (role === 'operator') room.operatorReady = false;
}

function destroyRoom(room) {
  Object.keys(room.players).forEach((role) => detachSeat(room, role));
  if (room.graceTimer) clearTimeout(room.graceTimer);
  rooms.delete(room.id);
}

/** Remove a player for good and tell the partner the frequency is closed. */
function removePlayer(room, role, message) {
  const partnerRole = otherRole(role);
  detachSeat(room, role);

  const partner = room.players[partnerRole];
  if (partner) {
    const partnerSeat = seats.get(partner.id);
    if (partnerSeat) seats.delete(partner.id);
    io.to(partner.id).emit('player_left', { message });
    delete room.players[partnerRole];
  }
  destroyRoom(room);
}

function joinRoom(room, role, socket, name) {
  room.players[role] = { id: socket.id, name, connected: true };
  seatSocket(room, role, socket.id);
  socket.join(room.id);
}

io.on('connection', (socket) => {
  // ---------- lobby ----------

  socket.on('create_room', (data) => {
    const name = String((data && data.name) || 'Echo Leader').trim().slice(0, 16) || 'Echo Leader';

    // A player who creates a room after a stray connection must not be left
    // behind in two rooms at once.
    const previous = seats.get(socket.id);
    if (previous && rooms.has(previous.roomId)) {
      removePlayer(rooms.get(previous.roomId), previous.role, 'Your partner left the room. Returning to the lobby...');
    }

    const room = {
      id: generateRoomCode(),
      players: {},
      levelIndex: 0,
      unlockedLevels: 1,
      levelStars: {},
      graceTimer: null
    };
    rooms.set(room.id, room);
    joinRoom(room, 'guide', socket, name);

    socket.emit('room_created', { roomId: room.id, role: 'guide', name });
  });

  socket.on('join_room', (data) => {
    const roomId = String((data && data.roomId) || '').trim().toUpperCase();
    const name = String((data && data.name) || 'Field Agent').trim().slice(0, 16) || 'Field Agent';
    const prevSocketId = data && data.prevSocketId;

    // Reconnect: socket.io hands out a new id after every reconnect, so the
    // client sends the old one to claim its seat back.
    if (prevSocketId && seats.has(prevSocketId)) {
      const claimed = seats.get(prevSocketId);
      const room = rooms.get(claimed.roomId);
      if (room && room.players[claimed.role]) {
        const role = claimed.role;
        const seat = room.players[role];
        seat.id = socket.id;
        seat.connected = true;
        seat.name = seat.name || name;
        if (room.graceTimer) { clearTimeout(room.graceTimer); room.graceTimer = null; }
        seats.delete(prevSocketId);
        seatSocket(room, role, socket.id);
        socket.join(room.id);

        socket.emit('room_joined', { roomId: room.id, role, name: seat.name, reconnected: true });
        socket.emit('room_update', roomUpdatePayload(room));
        const partner = room.players[otherRole(role)];
        if (partner) io.to(partner.id).emit('partner_reconnected', { role });

        // Replaying the current level is what lets a reconnected seat re-enter
        // the campaign: without it the client sits in the lobby while its
        // partner's screen keeps advancing — the game looks completely dead.
        io.to(socket.id).emit('level_start', levelStartPayload(room, role));
        return;
      }
    }

    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('join_error', { message: `No frequency "${roomId}" is on the air. Check the code with your partner.` });
      return;
    }
    if (room.players.operator) {
      socket.emit('join_error', { message: 'That frequency is already occupied by another operator.' });
      return;
    }
    if (!room.players.guide) {
      socket.emit('join_error', { message: 'This frequency has no Guide yet. Ask your partner to create a new room.' });
      return;
    }

    joinRoom(room, 'operator', socket, name);
    room.operatorReady = true;

    socket.emit('room_joined', { roomId: room.id, role: 'operator', name });
    io.to(room.id).emit('room_update', roomUpdatePayload(room));

    const guide = room.players.guide;
    if (guide) io.to(guide.id).emit('partner_reconnected', { role: 'operator' });

    // "Once your partner enters this code, the mission begins automatically."
    emitLevelStart(room);
  });

  // ---------- level catalog / selection ----------

  socket.on('level_list', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    socket.emit('level_list_data', levelListPayload(room));
  });

  socket.on('select_level', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

    const requested = parseInt(data && data.level_number, 10);
    if (!Number.isInteger(requested) || requested < 1 || requested > TOTAL_LEVELS) {
      socket.emit('select_level_error', { message: 'That mission frequency does not exist.' });
      return;
    }
    // Test override: the OPEN ALL button (and the ?level= jump) passes force so
    // a demonstrator can enter any mission without replaying the campaign.
    const force = !!(data && data.force);
    if (!force && requested > room.unlockedLevels) {
      socket.emit('select_level_error', {
        message: `Level ${requested} is locked. Complete earlier missions first!`
      });
      return;
    }

    room.levelIndex = requested - 1;
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
    emitLevelStart(room);
  });

  socket.on('restart_level', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    emitLevelStart(room);
  });

  socket.on('next_level', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

    if (room.levelIndex + 1 >= TOTAL_LEVELS) {
      io.to(room.id).emit('game_completed');
      return;
    }
    room.levelIndex += 1;
    room.unlockedLevels = Math.max(room.unlockedLevels, room.levelIndex + 1);
    emitLevelStart(room);
  });

  socket.on('restart_game', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

    room.levelIndex = 0;
    room.unlockedLevels = 1;
    room.levelStars = {};
    emitLevelStart(room);
  });

  // ---------- physics ----------

  socket.on('submit_force', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (seat.role !== 'operator') return; // only the Operator may push the crate

    const force = Number(data && data.force);
    if (!Number.isFinite(force) || force <= 0) return;

    const level = LEVELS[room.levelIndex];
    if ((level.level_type || 'physics') === 'quiz') return; // exam rounds take answers
    const op = level.operator_data;
    const outcome = PhysicsEval.outcomeFor(
      op.friction_coefficient,
      force,
      op.target_force,
      op.distance,
      PhysicsEval.TARGET_WIDTH
    );

    if (outcome === 'success') {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = {
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      outcome,
      appliedForce: force,
      targetForce: op.target_force,
      tolerance: op.tolerance,
      unit: op.unit,
      feedbackText: (level.feedback && level.feedback[outcome]) || level.feedback.success
    };

    io.to(room.id).emit('evaluation_result', evaluation);
  });

  // ---------- space exam (quiz levels) ----------

  socket.on('submit_answer', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (seat.role !== 'operator') return; // the Operator locks in the answer

    const level = LEVELS[room.levelIndex];
    if ((level.level_type || 'physics') !== 'quiz') return;

    const answer = String((data && data.answer) || '').trim();
    if (!level.quiz_data.options.includes(answer)) return;

    const correct = answer === level.quiz_data.correct_option;
    if (correct) {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = {
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      mode: 'quiz',
      outcome: correct ? 'success' : 'wrong',
      playerAnswer: answer,
      feedbackText: correct ? level.feedback.success : level.feedback.wrong
    };
    // The explanation names the right planet, so a retry only gets it after the
    // answer is correct — sending it with a miss would hand out the solution.
    if (correct) {
      evaluation.correctAnswer = level.quiz_data.correct_option;
      evaluation.explanation = level.quiz_data.explanation;
    }

    io.to(room.id).emit('evaluation_result', evaluation);
  });

  // ---------- sun & shadow missions (levels 11-13) ----------

  /**
   * The Guide — and only the Guide — confirms a shadow verdict. The Operator
   * drags blind (no flag/pad on their canvas), the Guide watches the live CRT
   * feed, reads the flag's distance from the mission brief and locks when the
   * shadow touches it. The sun coordinates are the Operator's own last
   * streamed shadow_update packet, so server and screens always agree.
   * Server-side the verdict runs through public/shadow-eval.js — the same
   * module shadow.js animates with — exactly like submit_force runs through
   * physics-eval.js. Out-of-sky positions are clamped before judging.
   */
  socket.on('submit_sun', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (seat.role !== 'guide') return; // Guide confirms, Operator just drags

    const level = LEVELS[room.levelIndex];
    if ((level.level_type || 'physics') !== 'shadow') return;
    const sd = level.shadow_data;

    const sun = ShadowEval.clampSun(data && data.sunX, data && data.sunY);
    const targetX = sd.pole_x + sd.distance;
    const outcome = ShadowEval.outcomeFor(
      sun.x, sun.y,
      sd.pole_x, sd.pole_height,
      targetX, sd.target_width
    );
    const tip = ShadowEval.shadowTip(sun.x, sun.y, sd.pole_x, sd.pole_height);
    const elevation = ShadowEval.elevationDeg(sun.x, sun.y, sd.pole_x);

    if (outcome === 'success') {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = {
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      mode: 'shadow',
      outcome,
      playerSun: sun,
      sunElevation: Math.round(elevation * 10) / 10,
      shadowLength: Math.round(tip.length),
      // NOTE: no target figures in the payload — the flag's position is the
      // Guide's knowledge, and the Operator's client must not be able to
      // decode it from a failed attempt's report.
      feedbackText: (level.feedback && level.feedback[outcome]) || level.feedback.success
    };

    io.to(room.id).emit('evaluation_result', evaluation);
  });

  /**
   * The Guide confirms the mirror verdict the same way: the Operator tilts
   * blind, the Guide locks. `angle` arrives from the Operator's own relayed
   * mirror_update packet, so the judged tilt is always the tilt on screen.
   * Server-side verdict runs through public/mirror-eval.js — the same module
   * mirror.js animates with. Out-of-range tilts are clamped before judging.
   */
  socket.on('submit_mirror', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (seat.role !== 'guide') return; // Guide confirms, Operator just tilts

    const level = LEVELS[room.levelIndex];
    if ((level.level_type || 'physics') !== 'mirror') return;
    const md = level.mirror_data;

    const angle = MirrorEval.clampAngle(data && data.angle);
    const targetX = md.pivot_x + md.distance;
    const outcome = MirrorEval.outcomeFor(
      angle, md.pivot_x, md.pivot_y, targetX, md.target_width
    );
    const tip = MirrorEval.beamTip(md.pivot_x, md.pivot_y, angle);

    if (outcome === 'success') {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = {
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      mode: 'mirror',
      outcome,
      playerAngle: angle,
      beamAngle: MirrorEval.outgoingAngleRad(angle) * 180 / Math.PI,
      beamLanded: tip.landed,
      beamLength: tip.landed ? Math.round(MirrorEval.beamReach(md.pivot_x, md.pivot_y, angle)) : 0,
      // NOTE: no target figures in the payload — the pad's position is the
      // Guide's knowledge (see the shadow verdict for the same reasoning).
      feedbackText: (level.feedback && level.feedback[outcome]) || level.feedback.success
    };

    io.to(room.id).emit('evaluation_result', evaluation);
  });

  socket.on('report_stars', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

    const levelNumber = parseInt(data && data.level_number, 10);
    const stars = Math.max(0, Math.min(3, parseInt(data && data.stars, 10) || 0));
    if (!Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > TOTAL_LEVELS) return;

    room.levelStars[levelNumber] = Math.max(room.levelStars[levelNumber] || 0, stars);
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
  });

  // ---------- roles ----------

  socket.on('request_role_swap', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (!room.players.guide || !room.players.operator) return;

    const guideSeat = room.players.guide;
    const operatorSeat = room.players.operator;
    room.players.guide = operatorSeat;
    room.players.operator = guideSeat;

    seats.set(guideSeat.id, { roomId: room.id, role: 'operator' });
    seats.set(operatorSeat.id, { roomId: room.id, role: 'guide' });

    // Each seat now holds the opposite role: tell each player their new one.
    [
      [guideSeat, 'operator'],
      [operatorSeat, 'guide']
    ].forEach(([seatInfo, role]) => {
      io.to(seatInfo.id).emit('roles_swapped', {
        yourRole: role,
        role,
        level: levelStartPayload(room, role)
      });
    });
  });

  // ---------- relay: telemetry, radio, presence ----------

  socket.on('status_update', (data) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('partner_status', {
      role: seat.role,
      status: data && data.status,
      value: data ? data.value : undefined
    });
  });

  socket.on('vector_stream', (vector) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('vector_ghost', vector);
  });

  socket.on('physics_update', (telemetry) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('physics_update', telemetry);
  });

  // Shadow missions stream the live sun position for the Guide's CRT feed.
  socket.on('shadow_update', (telemetry) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('shadow_update', telemetry);
  });

  // Mirror missions stream the live strip tilt for the Guide's CRT feed.
  socket.on('mirror_update', (telemetry) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('mirror_update', telemetry);
  });

  socket.on('state_request', () => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('state_request');
  });

  socket.on('radio_transmit', (data) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    const message = String((data && data.message) || '').trim().slice(0, 200);
    if (!message) return;
    socket.to(seat.roomId).emit('radio_transmission', {
      senderRole: seat.role,
      message
    });
  });

  socket.on('ping_check', (data) => {
    socket.emit('pong_check', { sentAt: data && data.sentAt });
  });

  // ---------- leaving / disconnect ----------

  socket.on('leave_room', () => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    const room = rooms.get(seat.roomId);
    if (!room) { seats.delete(socket.id); return; }
    removePlayer(room, seat.role, 'Your partner left the room. Returning to the lobby...');
  });

  socket.on('disconnect', () => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    const room = rooms.get(seat.roomId);
    if (!room) { seats.delete(socket.id); return; }

    const role = seat.role;
    const player = room.players[role];
    if (!player || player.id !== socket.id) return;

    // Keep the seat (and the socket map, so the old id can claim it back) and
    // tell the partner we are holding the frequency open.
    player.connected = false;
    const partner = room.players[otherRole(role)];
    if (partner && partner.connected) {
      io.to(partner.id).emit('partner_reconnecting', {
        role,
        message: `${roleLabel(role)} lost connection. Holding the frequency for ${RECONNECT_GRACE_MS / 1000} seconds...`
      });
    }

    if (room.graceTimer) clearTimeout(room.graceTimer);
    room.graceTimer = setTimeout(() => {
      room.graceTimer = null;
      if (room.players[role] && !room.players[role].connected) {
        removePlayer(room, role, `The ${roleLabel(role)} left the room. Returning to the lobby...`);
      }
    }, RECONNECT_GRACE_MS);
  });
});

server.listen(PORT, () => {
  console.log(`Physics Walkie-Talkie co-op server listening on http://localhost:${PORT}`);
  console.log(`  ${TOTAL_LEVELS} missions loaded from public/levels.json`);
});
