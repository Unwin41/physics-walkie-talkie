/**
 * The two-player room protocol.
 *
 *   Guide (Player 1)   — creates the room, reads the English radio order,
 *                        never sees the target force.
 *   Operator (Player 2) — joins with the 4-character frequency code and is the
 *                        only one allowed to submit a force.
 *
 * This file owns the live rooms and their seats: creating, joining,
 * reconnecting, swapping roles, leaving and the reconnect grace period. The
 * rest of the protocol is wired from here onto every socket:
 *
 *   campaign.js  level catalog, level picks, restarts, star reports
 *   verdicts.js  the server-judged verdict for every mission type
 *   relay.js     telemetry, radio and presence between the two seats
 *
 * Protocol notes live next to every handler.
 */
'use strict';

const { TOTAL_LEVELS, levelPayload } = require('./levels');
const { buildLeaderboard } = require('./leaderboard');
const { cleanText } = require('./limits');
const {
  ROLES,
  CALL_SIGN_MAX,
  otherRole,
  roleLabel,
  seatRoleForJoin,
  roomUpdatePayload,
  createRoomRecord,
  persistedState
} = require('./room-state');
const { attachCampaign } = require('./campaign');
const { attachVerdicts } = require('./verdicts');
const { attachRelay } = require('./relay');

/** How long a player's seat is held after a dropped connection (ms). */
const RECONNECT_GRACE_MS = 10000;

// Unambiguous alphabet: no 0/O, 1/I/L. Codes are always 4 characters.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 4;
// Anything longer than a code never matches one; the cap only bounds the
// typed text echoed back in the "no frequency" error.
const CODE_INPUT_MAX = 16;

const PARTNER_LEFT_MESSAGE = 'Your partner left the room. Returning to the lobby...';

/**
 * Wire the room protocol onto `io`. `rooms` (roomId -> room) is shared with
 * the server instance; `roomStore` persists campaigns between restarts.
 */
function attachRooms(io, { rooms, roomStore }) {
  /** socket.id -> { roomId, role }; kept through a disconnect so a rejoin can claim it. */
  const seats = new Map();
  const savedRooms = roomStore.saved;

  /** Mirror the current room into the persist map and schedule the flush. */
  function persistRoom(room) {
    roomStore.set(room.id, persistedState(room));
  }

  function broadcastStars(room) {
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
  }

  /** Fresh server-tracked score line: no misses yet, the star clock starts now. */
  function startStarClock(room) {
    room.levelErrors = 0;
    room.levelStartedAt = Date.now();
  }

  function emitLevelStart(room) {
    // This is the moment the clients spin up their timers too, so the star
    // clock starts here.
    startStarClock(room);
    ROLES.forEach((role) => {
      const seat = room.players[role];
      if (!seat) return;
      io.to(seat.id).emit('level_start', levelPayload(room.levelIndex, role));
    });
  }

  /** The seat and room `socketId` holds, or null. */
  function seatedRoom(socketId) {
    const seat = seats.get(socketId);
    const room = seat && rooms.get(seat.roomId);
    return room ? { seat, room } : null;
  }

  function generateRoomCode() {
    let code;
    do {
      code = '';
      for (let i = 0; i < CODE_LENGTH; i++) {
        code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      }
    } while (rooms.has(code) || savedRooms.has(code));
    return code;
  }

  function seatSocket(room, role, socketId) {
    const seat = room.players[role];
    if (seat && seat.id) seats.delete(seat.id);
    seats.set(socketId, { roomId: room.id, role });
  }

  function clearGraceTimers(room) {
    Object.keys(room.graceTimers).forEach((role) => clearGraceTimer(room, role));
  }

  function clearGraceTimer(room, role) {
    if (room.graceTimers[role]) {
      clearTimeout(room.graceTimers[role]);
      delete room.graceTimers[role];
    }
  }

  function destroyRoom(room) {
    Object.keys(room.players).forEach((role) => {
      seats.delete(room.players[role].id);
      delete room.players[role];
    });
    clearGraceTimers(room);
    // Pull every socket out of the broadcast channel: the partner who got
    // player_left would otherwise keep receiving this code's room_update /
    // evaluation_result traffic once anyone revives the frequency.
    io.in(room.id).socketsLeave(room.id);
    // The campaign itself stays on disk until the TTL: a revived frequency can
    // continue from the mission the team was on, not from square one.
    persistRoom(room);
    rooms.delete(room.id);
  }

  /** Remove a player for good and tell the partner the frequency is closed. */
  function removePlayer(room, role, message) {
    const partner = room.players[otherRole(role)];
    if (partner) io.to(partner.id).emit('player_left', { message });
    destroyRoom(room);
  }

  /**
   * A socket that takes a seat first gives up any seat it holds in another
   * room — otherwise that room keeps a player whose socket no longer maps
   * back to it, and it is never cleaned up.
   */
  function leaveOtherRoom(socketId, keepRoomId) {
    const previous = seatedRoom(socketId);
    if (!previous || previous.room.id === keepRoomId) return;
    removePlayer(previous.room, previous.seat.role, PARTNER_LEFT_MESSAGE);
  }

  function joinRoom(room, role, socket, name) {
    room.players[role] = { id: socket.id, name, connected: true };
    seatSocket(room, role, socket.id);
    socket.join(room.id);
    // The call sign reserves this seat for a later revive of the frequency.
    room.savedSeats = Object.assign({}, room.savedSeats, { [role]: name });
  }

  /**
   * Reconnect: socket.io hands out a new id after every reconnect, so the
   * client sends the old one to claim its seat back. Returns false when
   * `prevSocketId` holds no seat, and the join goes the normal way.
   */
  function reclaimSeat(socket, prevSocketId) {
    const claimed = prevSocketId ? seatedRoom(prevSocketId) : null;
    if (!claimed || !claimed.room.players[claimed.seat.role]) return false;
    const { room } = claimed;
    const role = claimed.seat.role;

    leaveOtherRoom(socket.id, room.id);
    const seat = room.players[role];
    seat.id = socket.id;
    seat.connected = true;
    // Only this seat's hold ends: a partner who dropped too keeps their
    // own countdown instead of being parked offline forever.
    clearGraceTimer(room, role);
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
    socket.emit('level_start', levelPayload(room.levelIndex, role));
    return true;
  }

  /** Seat `socket` on `room` as `role` and bring both screens up to date. */
  function admit(socket, room, role, name) {
    joinRoom(room, role, socket, name);

    socket.emit('room_joined', { roomId: room.id, role, name });
    io.to(room.id).emit('room_update', roomUpdatePayload(room));
    persistRoom(room);

    const partner = room.players[otherRole(role)];
    if (!partner) {
      // Partner seat still empty (fresh create or a held seat): hand the
      // joiner their own mission view; the pair (re)starts when the seat fills.
      socket.emit('level_start', levelPayload(room.levelIndex, role));
      socket.emit('stars_reported', { levelStars: room.levelStars });
      startStarClock(room);
      return;
    }
    io.to(partner.id).emit('partner_reconnected', { role });
    // Pair restored after a restart: replay the current mission to BOTH
    // seats so their screens agree with the server again.
    broadcastStars(room);
    emitLevelStart(room);
  }

  /** Clear every room's grace timers (server shutdown). */
  function closeAll() {
    rooms.forEach(clearGraceTimers);
  }

  /** What the campaign / verdict modules need from this one. */
  const ctx = { io, seatedRoom, persistRoom, broadcastStars, emitLevelStart };

  io.on('connection', (socket) => {
    // ---------- lobby ----------

    // The lobby's LEADERBOARD button: open to any socket, seated or not, and
    // free of room codes (see server/leaderboard.js).
    socket.on('leaderboard_request', () => {
      socket.emit('leaderboard_data', buildLeaderboard(rooms, savedRooms, TOTAL_LEVELS));
    });

    socket.on('create_room', (data) => {
      const name = cleanText(data && data.name, CALL_SIGN_MAX) || 'Echo Leader';

      // A player who creates a room after a stray connection must not be left
      // behind in two rooms at once.
      leaveOtherRoom(socket.id, null);

      const room = createRoomRecord(generateRoomCode());
      rooms.set(room.id, room);
      joinRoom(room, 'guide', socket, name);
      persistRoom(room);

      socket.emit('room_created', { roomId: room.id, role: 'guide', name });
    });

    socket.on('join_room', (data) => {
      const roomId = cleanText(data && data.roomId, CODE_INPUT_MAX).toUpperCase();
      const name = cleanText(data && data.name, CALL_SIGN_MAX) || 'Field Agent';

      if (reclaimSeat(socket, data && data.prevSocketId)) return;

      // A socket already seated somewhere: a repeated click on the same code is
      // a no-op, a different code first vacates the old seat.
      const previous = seatedRoom(socket.id);
      if (previous && previous.room.id === roomId) return;
      leaveOtherRoom(socket.id, roomId);

      // Revive a persisted campaign first: the frequency resumes where it
      // ended, with the saved call signs keeping their own seats.
      let room = rooms.get(roomId);
      if (!room && savedRooms.has(roomId)) {
        room = createRoomRecord(roomId, savedRooms.get(roomId));
        rooms.set(roomId, room);
      }
      if (!room) {
        socket.emit('join_error', { message: `No frequency "${roomId}" is on the air. Check the code with your partner.` });
        return;
      }

      const claimRole = seatRoleForJoin(room, name);
      if (!claimRole) {
        const bothLive = !!room.players.guide && !!room.players.operator;
        const message = bothLive
          ? 'That frequency is already occupied by two agents.'
          : 'The seats on this frequency belong to its original call signs. Join with the radio name your partner knows you by.';
        socket.emit('join_error', { message });
        // A rejected caller must not leave a revived room live with nobody in
        // it: it would never be cleaned up. The save on disk is untouched.
        if (room.revived && !room.players.guide && !room.players.operator) rooms.delete(roomId);
        return;
      }

      admit(socket, room, claimRole, name);
    });

    // ---------- roles ----------

    socket.on('request_role_swap', () => {
      const hit = seatedRoom(socket.id);
      if (!hit) return;
      const room = hit.room;
      const guideSeat = room.players.guide;
      const operatorSeat = room.players.operator;
      if (!guideSeat || !operatorSeat) return;
      // A held (offline) seat has a grace timer keyed by its role: swapping it
      // would let that timer evict the wrong player.
      if (!guideSeat.connected || !operatorSeat.connected) return;

      room.players.guide = operatorSeat;
      room.players.operator = guideSeat;
      seats.set(guideSeat.id, { roomId: room.id, role: 'operator' });
      seats.set(operatorSeat.id, { roomId: room.id, role: 'guide' });
      room.savedSeats = { guide: operatorSeat.name, operator: guideSeat.name };
      // The swapped pair replays the mission on a fresh star clock, the same
      // moment the clients restart their timers.
      startStarClock(room);

      // Each seat now holds the opposite role: tell each player their new one.
      [
        [guideSeat, 'operator'],
        [operatorSeat, 'guide']
      ].forEach(([seatInfo, role]) => {
        io.to(seatInfo.id).emit('roles_swapped', {
          yourRole: role,
          role,
          level: levelPayload(room.levelIndex, role)
        });
      });
      persistRoom(room);
    });

    attachCampaign(socket, ctx);
    attachVerdicts(socket, ctx);
    attachRelay(socket, seats);

    // ---------- leaving / disconnect ----------

    socket.on('leave_room', () => {
      const seat = seats.get(socket.id);
      if (!seat) return;
      const room = rooms.get(seat.roomId);
      if (!room) { seats.delete(socket.id); return; }
      removePlayer(room, seat.role, PARTNER_LEFT_MESSAGE);
    });

    socket.on('disconnect', () => {
      const hit = seatedRoom(socket.id);
      if (!hit) { seats.delete(socket.id); return; }
      const { room } = hit;
      const role = hit.seat.role;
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

      clearGraceTimer(room, role);
      room.graceTimers[role] = setTimeout(() => {
        delete room.graceTimers[role];
        if (room.players[role] && !room.players[role].connected) {
          removePlayer(room, role, `The ${roleLabel(role)} left the room. Returning to the lobby...`);
        }
      }, RECONNECT_GRACE_MS);
    });
  });

  return { closeAll };
}

module.exports = { attachRooms };
