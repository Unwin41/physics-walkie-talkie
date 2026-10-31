/**
 * The two-player room protocol.
 *
 *   Guide (Player 1)   — creates the room, reads the English radio order,
 *                        never sees the target force.
 *   Operator (Player 2) — joins with the 4-character frequency code and is the
 *                        only one allowed to submit a force.
 *
 * The server is the authority for every verdict: each submission is judged
 * with the public/*-eval.js module the browser animates with, so "success" on
 * screen and "success" on the wire can never disagree.
 * Protocol notes live next to every handler.
 */
'use strict';

const PhysicsEval = require('../public/physics-eval.js');
const ShadowEval = require('../public/shadow-eval.js');
const MirrorEval = require('../public/mirror-eval.js');
const RampEval = require('../public/ramp-eval.js');
const { LEVELS, TOTAL_LEVELS, levelType, levelPayload, levelListPayload } = require('./levels');
const { buildLeaderboard } = require('./leaderboard');

/** How long a player's seat is held after a dropped connection (ms). */
const RECONNECT_GRACE_MS = 10000;

const ROOM_LOG_LIMIT = 24;

// Unambiguous alphabet: no 0/O, 1/I/L. Codes are always 4 characters.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Turkish role labels for the teacher console activity trail. */
function roleTr(role) {
  return role === 'guide' ? 'Rehber' : 'Operatör';
}

function otherRole(role) {
  return role === 'guide' ? 'operator' : 'guide';
}

function roleLabel(role) {
  return role === 'guide' ? 'Guide' : 'Operator';
}

/**
 * Star rating from server-tracked facts ONLY: the number of failed attempts
 * and the seconds since the mission's last start, counted from the server's
 * own tally — a patched client cannot hand itself gold.
 */
function starsFor(errors, seconds) {
  if (errors === 0 && seconds < 20) return 3;
  if (errors <= 1 || seconds < 40) return 2;
  return 1;
}

/** Case-tolerant equality for call signs. */
function sameCallSign(a, b) {
  return !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/**
 * Pick the role a joining player should take on `room`.
 *   1. a saved seat whose call sign matches re-executes the player's own role
 *      (a revived room's seats are all empty at first, so matching reclaims it);
 *   2. an operator joining a live room takes the free operator seat (old rule,
 *      untouched when a room was never saved with reservations);
 *   3. a guide re-dialing after a restart lands on the free guide seat;
 *   4. reserved call signs protect their seats from being taken by newcomers.
 * Returns 'guide' | 'operator' | null (no seat for this caller).
 */
function seatRoleForJoin(room, name) {
  const saved = room.savedSeats || {};
  const guideTaken = !!room.players.guide;
  const operatorTaken = !!room.players.operator;

  if (guideTaken && operatorTaken) return null;
  if (!guideTaken && sameCallSign(saved.guide, name)) return 'guide';
  if (!operatorTaken && sameCallSign(saved.operator, name)) return 'operator';

  if (operatorTaken && !guideTaken) {
    return saved.guide ? null : 'guide';
  }
  if (guideTaken && !operatorTaken) {
    return saved.operator ? null : 'operator';
  }
  return saved.operator ? null : 'operator';
}

function roomUpdatePayload(room) {
  return {
    hasOperator: !!room.players.operator,
    operatorName: room.players.operator ? room.players.operator.name : null,
    hasGuide: !!room.players.guide,
    guideName: room.players.guide ? room.players.guide.name : null
  };
}

/** The current mission was solved at least once (server-judged). */
function currentLevelSolved(room) {
  const levelNumber = room.levelIndex + 1;
  return (room.authoritativeStars[levelNumber] || 0) > 0 || room.unlockedLevels > levelNumber;
}

/**
 * Wire the room protocol onto `io`. `rooms` (roomId -> room) is shared with
 * the teacher feed; `roomStore` persists campaigns between restarts.
 */
function attachRooms(io, { rooms, roomStore }) {
  /** socket.id -> { roomId, role }; kept through a disconnect so a rejoin can claim it. */
  const seats = new Map();
  const savedRooms = roomStore.saved;

  /** Mirror the current room into the persist map and schedule the flush. */
  function persistRoom(room) {
    roomStore.set(room.id, {
      createdAt: room.createdAt,
      savedAt: Date.now(),
      finished: !!room.finished,
      levelIndex: room.levelIndex,
      unlockedLevels: room.unlockedLevels,
      levelStars: room.levelStars,
      authoritativeStars: room.authoritativeStars,
      levelTimes: room.levelTimes,
      // A live seat wins; an empty one keeps its reservation. destroyRoom runs
      // after the seats are detached, so reading room.players alone used to
      // persist an empty list and let any newcomer take a returning pair's seats.
      seats: ['guide', 'operator']
        .map((role) => {
          const live = room.players[role] && room.players[role].name;
          const reserved = room.savedSeats && room.savedSeats[role];
          return live || reserved ? { role, name: live || reserved } : null;
        })
        .filter(Boolean),
      log: (room.log || []).slice(-ROOM_LOG_LIMIT)
    });
  }

  /**
   * Append to the room's activity trail (rendered on the teacher console) and
   * bump the room's last-activity stamp. Messages carry finished facts only —
   * never a target force, tolerance, quiz answer or mission brief — so the feed
   * cannot leak the information gap between the two seats. (Results the game
   * itself broadcasts to both players, like a wrong quiz pick, are fair game.)
   */
  function logRoom(room, message) {
    room.lastActivity = Date.now();
    room.log.push({ t: Date.now(), msg: message });
    if (room.log.length > ROOM_LOG_LIMIT) room.log.splice(0, room.log.length - ROOM_LOG_LIMIT);
  }

  /**
   * Award stars for a success the server itself just judged, remember the
   * verdict as authoritative (report_stars can never exceed it) and push the
   * star map to both screens. Time comes from the last level (re)start — the
   * same moment the client starts its mission timer. The same clock feeds
   * the leaderboard: the team's best solve time per mission, in tenths of a
   * second, kept only when it beats the previous best.
   */
  function storeStarsForSuccess(room, levelNumber) {
    const elapsedMs = Math.max(0, Date.now() - room.levelStartedAt);
    const seconds = Math.round(elapsedMs / 1000);
    const stars = starsFor(room.levelErrors, seconds);
    room.authoritativeStars[levelNumber] = Math.max(room.authoritativeStars[levelNumber] || 0, stars);
    room.levelStars[levelNumber] = Math.max(room.levelStars[levelNumber] || 0, stars);
    if (room.levelStartedAt > 0) {
      const time = Math.round(elapsedMs / 100) / 10;
      const best = room.levelTimes[levelNumber];
      if (!(best <= time)) room.levelTimes[levelNumber] = time;
    }
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
    persistRoom(room);
    return stars;
  }

  /**
   * Shared tail of every verdict: count a miss, unlock the next mission on a
   * win, award stars, log for the teacher and send the result to both seats.
   * `fields` holds the mode-specific evaluation figures; `logs` is the
   * [success, miss] teacher-log pair.
   */
  function publishVerdict(room, level, outcome, fields, logs) {
    const success = outcome === 'success';
    if (!success) room.levelErrors += 1;
    if (success) {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = Object.assign({
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      outcome
    }, fields);
    if (!('feedbackText' in evaluation)) {
      evaluation.feedbackText = (level.feedback && level.feedback[outcome]) || level.feedback.success;
    }
    if (success) {
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(room, `Görev ${room.levelIndex + 1} ${success ? logs[0] : logs[1]}`);
    io.to(room.id).emit('evaluation_result', evaluation);
  }

  function generateRoomCode() {
    let code;
    do {
      code = '';
      for (let i = 0; i < 4; i++) {
        code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      }
    } while (rooms.has(code) || savedRooms.has(code));
    return code;
  }

  /**
   * Rebuild an in-memory room from its persisted state. Seats start empty; the
   * saved call signs act as seat reservations so returning students land on
   * their own role again. Timer bookkeeping resets — the revived mission gets
   * a fresh clock when the seats repopulate (emitLevelStart).
   */
  function reviveSavedRoom(code, state) {
    const room = {
      id: code,
      players: {},
      // A save from a longer campaign build must not point past the level list.
      levelIndex: Math.min(state.levelIndex || 0, TOTAL_LEVELS - 1),
      unlockedLevels: state.unlockedLevels || 1,
      levelStars: state.levelStars || {},
      authoritativeStars: state.authoritativeStars || {},
      levelTimes: state.levelTimes || {},
      graceTimers: {},
      createdAt: state.createdAt || Date.now(),
      lastActivity: Date.now(),
      finished: !!state.finished,
      log: Array.isArray(state.log) ? state.log.slice() : [],
      levelErrors: 0,
      levelStartedAt: 0,
      revived: true,
      savedSeats: (state.seats || []).reduce(function (acc, seat) {
        if (seat && seat.name) acc[seat.role] = String(seat.name);
        return acc;
      }, {})
    };
    rooms.set(code, room);
    logRoom(room, `Frekans kayıtlardan geri geldi — ${room.levelIndex + 1}. görevden devam`);
    return room;
  }

  function levelStartPayload(room, role) {
    return levelPayload(room.levelIndex, role);
  }

  function emitLevelStart(room) {
    // Fresh mission = fresh server-tracked score line: this is the moment the
    // clients spin up their timers too, so the star clock starts here.
    room.levelErrors = 0;
    room.levelStartedAt = Date.now();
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

  function clearGraceTimer(room, role) {
    if (room.graceTimers[role]) {
      clearTimeout(room.graceTimers[role]);
      delete room.graceTimers[role];
    }
  }

  function destroyRoom(room) {
    Object.keys(room.players).forEach((role) => detachSeat(room, role));
    clearGraceTimer(room, 'guide');
    clearGraceTimer(room, 'operator');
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
    const partnerRole = otherRole(role);
    const leaverName = room.players[role] ? room.players[role].name : null;
    logRoom(room, `${leaverName ? `${roleTr(role)} ${leaverName}` : roleTr(role)} frekansı kapattı`);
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
    // The call sign reserves this seat for a later revive of the frequency.
    room.savedSeats = Object.assign({}, room.savedSeats, { [role]: name });
  }

  /** Clear every room's grace timers (server shutdown). */
  function closeAll() {
    rooms.forEach((room) => {
      clearGraceTimer(room, 'guide');
      clearGraceTimer(room, 'operator');
    });
  }

  io.on('connection', (socket) => {
    /** The seat and room this socket holds, or null. */
    function seatedRoom() {
      const seat = seats.get(socket.id);
      const room = seat && rooms.get(seat.roomId);
      return room ? { seat, room } : null;
    }

    /** The current level if this socket holds `role` and the mission is `type`. */
    function verdictLevel(role, type) {
      const hit = seatedRoom();
      if (!hit || hit.seat.role !== role) return null;
      const level = LEVELS[hit.room.levelIndex];
      if (levelType(level) !== type) return null;
      return { room: hit.room, level };
    }

    // ---------- lobby ----------

    // The lobby's LEADERBOARD button: open to any socket, seated or not, and
    // free of room codes (see server/leaderboard.js).
    socket.on('leaderboard_request', () => {
      socket.emit('leaderboard_data', buildLeaderboard(rooms, savedRooms, TOTAL_LEVELS));
    });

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
        graceTimers: {},
        createdAt: Date.now(),
        lastActivity: Date.now(),
        finished: false,
        log: [],
        levelErrors: 0,
        levelStartedAt: 0,
        authoritativeStars: {},
        levelTimes: {}
      };
      rooms.set(room.id, room);
      joinRoom(room, 'guide', socket, name);
      logRoom(room, `Rehber ${name} frekansı açtı`);
      persistRoom(room);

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
          // Only this seat's hold ends: a partner who dropped too keeps their
          // own countdown instead of being parked offline forever.
          clearGraceTimer(room, role);
          seats.delete(prevSocketId);
          seatSocket(room, role, socket.id);
          socket.join(room.id);
          logRoom(room, `${roleTr(role)} ${seat.name} yeniden bağlandı`);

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

      // A socket already seated somewhere: a repeated click on the same code is
      // a no-op, a different code first vacates the old seat — otherwise the old
      // room keeps a player whose socket no longer maps back to it.
      const previous = seats.get(socket.id);
      if (previous && rooms.has(previous.roomId)) {
        if (previous.roomId === roomId) return;
        removePlayer(rooms.get(previous.roomId), previous.role, 'Your partner left the room. Returning to the lobby...');
      }

      // Revive a persisted campaign first: the frequency resumes where it
      // ended, with the saved call signs keeping their own seats.
      let room = rooms.get(roomId);
      if (!room && savedRooms.has(roomId)) {
        room = reviveSavedRoom(roomId, savedRooms.get(roomId));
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
        // it: it would never be cleaned up and /teacher would stop showing it
        // as KAYITLI. The save on disk is untouched.
        if (room.revived && !room.players.guide && !room.players.operator) rooms.delete(roomId);
        return;
      }

      joinRoom(room, claimRole, socket, name);
      if (claimRole === 'operator') room.operatorReady = true;
      logRoom(room, claimRole === 'operator'
        ? `Operatör ${name} bağlandı — ${room.levelIndex + 1}. görev başladı`
        : `Rehber ${name} koltuğuna geri döndü`);

      socket.emit('room_joined', { roomId: room.id, role: claimRole, name: room.players[claimRole].name });
      io.to(room.id).emit('room_update', roomUpdatePayload(room));
      persistRoom(room);

      const partner = room.players[otherRole(claimRole)];
      if (partner) io.to(partner.id).emit('partner_reconnected', { role: claimRole });

      if (!partner) {
        // Partner seat still empty (fresh create or a held seat): hand the
        // joiner their own mission view; the pair (re)starts when the seat fills.
        socket.emit('level_start', levelStartPayload(room, claimRole));
        socket.emit('stars_reported', { levelStars: room.levelStars });
        room.levelErrors = 0;
        room.levelStartedAt = Date.now();
      } else {
        // Pair restored after a restart: replay the current mission to BOTH
        // seats so their screens agree with the server again.
        io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
        emitLevelStart(room);
      }
    });

    // ---------- level catalog / selection ----------

    socket.on('level_list', () => {
      const hit = seatedRoom();
      if (!hit) return;
      socket.emit('level_list_data', levelListPayload(hit.room));
    });

    socket.on('select_level', (data) => {
      const hit = seatedRoom();
      if (!hit) return;
      const room = hit.room;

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
      logRoom(room, force ? `Görev ${requested} seçildi (test modu)` : `Görev ${requested} seçildi`);
      io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
      emitLevelStart(room);
      persistRoom(room);
    });

    socket.on('restart_level', () => {
      const hit = seatedRoom();
      if (!hit) return;
      logRoom(hit.room, `Görev ${hit.room.levelIndex + 1} yeniden başlatıldı`);
      emitLevelStart(hit.room);
    });

    socket.on('next_level', () => {
      const hit = seatedRoom();
      if (!hit) return;
      const room = hit.room;

      // Advancing is earned: without this a bare next_level packet skipped
      // unsolved missions and unlocked the whole campaign (or "won" it).
      if (!currentLevelSolved(room)) {
        socket.emit('select_level_error', { message: 'Complete this mission before moving on!' });
        return;
      }

      if (room.levelIndex + 1 >= TOTAL_LEVELS) {
        room.finished = true;
        logRoom(room, 'Kampanya tamamlandı — tebrikler!');
        persistRoom(room);
        io.to(room.id).emit('game_completed');
        return;
      }
      room.levelIndex += 1;
      room.unlockedLevels = Math.max(room.unlockedLevels, room.levelIndex + 1);
      logRoom(room, `Görev ${room.levelIndex + 1} açıldı`);
      emitLevelStart(room);
      persistRoom(room);
    });

    socket.on('restart_game', () => {
      const hit = seatedRoom();
      if (!hit) return;
      const room = hit.room;

      room.levelIndex = 0;
      room.unlockedLevels = 1;
      room.levelStars = {};
      room.authoritativeStars = {};
      room.levelTimes = {};
      room.finished = false;
      logRoom(room, 'Kampanya sıfırlandı');
      // Both screens drop the old star map (only the clicker cleared it locally).
      io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
      emitLevelStart(room);
      persistRoom(room);
    });

    // ---------- physics ----------

    socket.on('submit_force', (data) => {
      // Only the Operator may push the crate. Guard mis-timed packets too: on
      // quiz / shadow / mirror rounds operator_data does not exist, and pushing
      // a force there used to throw and crash the whole server mid-classroom.
      const hit = verdictLevel('operator', 'physics');
      if (!hit) return;
      const op = hit.level.operator_data;
      if (!op) return;

      const force = Number(data && data.force);
      if (!Number.isFinite(force) || force <= 0) return;

      const outcome = PhysicsEval.outcomeFor(
        op.friction_coefficient,
        force,
        op.target_force,
        op.distance,
        PhysicsEval.TARGET_WIDTH
      );
      publishVerdict(hit.room, hit.level, outcome, {
        appliedForce: force,
        targetForce: op.target_force,
        tolerance: op.tolerance,
        // The window that truly lands (the legacy tolerance is looser on ice).
        successRange: PhysicsEval.successRange(
          op.friction_coefficient, op.target_force, op.distance, PhysicsEval.TARGET_WIDTH
        ),
        unit: op.unit
      }, [
        'iniş başarılı — kasa hedefte durdu',
        `iniş başarısız — ${outcome === 'too_low' ? 'kasa hedefin önünde kaldı' : 'hedef aşıldı'}`
      ]);
    });

    // ---------- space exam (quiz levels) ----------

    socket.on('submit_answer', (data) => {
      const hit = verdictLevel('operator', 'quiz'); // the Operator locks in the answer
      if (!hit) return;
      const level = hit.level;

      const answer = String((data && data.answer) || '').trim();
      if (!level.quiz_data.options.includes(answer)) return;

      const correct = answer === level.quiz_data.correct_option;
      const fields = {
        mode: 'quiz',
        playerAnswer: answer,
        feedbackText: correct ? level.feedback.success : level.feedback.wrong
      };
      // The explanation names the right planet, so a retry only gets it after the
      // answer is correct — sending it with a miss would hand out the solution.
      if (correct) {
        fields.correctAnswer = level.quiz_data.correct_option;
        fields.explanation = level.quiz_data.explanation;
      }
      publishVerdict(hit.room, level, correct ? 'success' : 'wrong', fields, [
        `uzay sınavı — doğru cevap: ${answer}`,
        `uzay sınavı — yanlış cevap: ${answer}`
      ]);
    });

    // ---------- sun & shadow missions (levels 11-15) ----------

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
      const hit = verdictLevel('guide', 'shadow'); // Guide confirms, Operator just drags
      if (!hit) return;
      const sd = hit.level.shadow_data;

      const sun = ShadowEval.clampSun(data && data.sunX, data && data.sunY);
      const outcome = ShadowEval.outcomeFor(
        sun.x, sun.y,
        sd.pole_x, sd.pole_height,
        sd.pole_x + sd.distance, sd.target_width
      );
      const tip = ShadowEval.shadowTip(sun.x, sun.y, sd.pole_x, sd.pole_height);
      const elevation = ShadowEval.elevationDeg(sun.x, sun.y, sd.pole_x);

      // NOTE: no target figures in the payload — the flag's position is the
      // Guide's knowledge, and the Operator's client must not be able to
      // decode it from a failed attempt's report.
      publishVerdict(hit.room, hit.level, outcome, {
        mode: 'shadow',
        playerSun: sun,
        sunElevation: Math.round(elevation * 10) / 10,
        shadowLength: Math.round(tip.length)
      }, [
        'gölge görevi — gölge bayrağın üzerine düştü',
        'gölge görevi — gölge hedefi ıskaladı'
      ]);
    });

    /**
     * The Guide confirms the mirror verdict the same way: the Operator tilts
     * blind, the Guide locks. `angle` arrives from the Operator's own relayed
     * mirror_update packet, so the judged tilt is always the tilt on screen.
     * Server-side verdict runs through public/mirror-eval.js — the same module
     * mirror.js animates with. Out-of-range tilts are clamped before judging.
     */
    socket.on('submit_mirror', (data) => {
      const hit = verdictLevel('guide', 'mirror'); // Guide confirms, Operator just tilts
      if (!hit) return;
      const md = hit.level.mirror_data;

      const angle = MirrorEval.clampAngle(data && data.angle);
      const outcome = MirrorEval.outcomeFor(
        angle, md.pivot_x, md.pivot_y, md.pivot_x + md.distance, md.target_width
      );
      const tip = MirrorEval.beamTip(md.pivot_x, md.pivot_y, angle);

      // NOTE: no target figures in the payload — the pad's position is the
      // Guide's knowledge (see the shadow verdict for the same reasoning).
      publishVerdict(hit.room, hit.level, outcome, {
        mode: 'mirror',
        playerAngle: angle,
        beamAngle: MirrorEval.outgoingAngleRad(angle) * 180 / Math.PI,
        beamLanded: tip.landed,
        beamLength: tip.landed ? Math.round(MirrorEval.beamReach(md.pivot_x, md.pivot_y, angle)) : 0
      }, [
        "ayna görevi — ışık alıcı pad'e ulaştı",
        'ayna görevi — hüzme hedefi ıskaladı'
      ]);
    });

    /**
     * The Guide confirms the ramp verdict exactly like shadow/mirror: the
     * Operator steers the cart's release knob blind (no pad on their canvas),
     * the Guide reads the pad's distance from the brief and locks. `angle`
     * arrives from the Operator's own relayed ramp_update packet, so the judged
     * tilt is always the tilt on screen. Verdict runs through public/
     * ramp-eval.js — the same module ramp.js animates with. Out-of-range tilts
     * are clamped before judging.
     */
    socket.on('submit_ramp', (data) => {
      const hit = verdictLevel('guide', 'ramp'); // Guide confirms, Operator just steers
      if (!hit) return;
      const rd = hit.level.ramp_data;

      const angle = RampEval.clampAngle(data && data.angle);
      const outcome = RampEval.outcomeFor(angle, rd);
      const run = RampEval.runOut(angle, rd);

      publishVerdict(hit.room, hit.level, outcome, {
        mode: 'ramp',
        playerAngle: angle,
        // The run length is the cart's own ground run — NOT the pad distance,
        // which stays the Guide's knowledge (mirror the shadow/mirror payloads).
        runLength: Math.round(Math.min(run, RampEval.CANVAS_W))
      }, [
        "rampa görevi — arabacı pad'e durdu",
        'rampa görevi — araba hedefe varmadı'
      ]);
    });

    socket.on('report_stars', (data) => {
      const hit = seatedRoom();
      if (!hit) return;
      const room = hit.room;

      const levelNumber = parseInt(data && data.level_number, 10);
      const stars = Math.max(0, Math.min(3, parseInt(data && data.stars, 10) || 0));
      if (!Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > TOTAL_LEVELS) return;

      // Star authority: the server counted the clock and the failed attempts,
      // so a claimed score may only fill (up to) a value the server itself
      // already awarded for that mission. Kept for older client builds.
      const verified = room.authoritativeStars[levelNumber] || 0;
      room.levelStars[levelNumber] = Math.max(
        room.levelStars[levelNumber] || 0,
        Math.min(stars, verified)
      );
      io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
      persistRoom(room);
    });

    // ---------- roles ----------

    socket.on('request_role_swap', () => {
      const hit = seatedRoom();
      if (!hit) return;
      const room = hit.room;
      if (!room.players.guide || !room.players.operator) return;
      // A held (offline) seat has a grace timer keyed by its role: swapping it
      // would let that timer evict the wrong player.
      if (!room.players.guide.connected || !room.players.operator.connected) return;

      const guideSeat = room.players.guide;
      const operatorSeat = room.players.operator;
      room.players.guide = operatorSeat;
      room.players.operator = guideSeat;

      seats.set(guideSeat.id, { roomId: room.id, role: 'operator' });
      seats.set(operatorSeat.id, { roomId: room.id, role: 'guide' });
      room.savedSeats = { guide: operatorSeat.name, operator: guideSeat.name };
      // The swapped pair replays the mission on a fresh star clock, the same
      // moment the clients restart their timers.
      room.levelErrors = 0;
      room.levelStartedAt = Date.now();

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
      persistRoom(room);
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

    // Live telemetry for the Guide's CRT feed, relayed to the partner as-is:
    // crate physics, sun position (shadow), strip tilt (mirror) and cart tilt
    // (ramp). The Operator's packets only ever hold their own control state —
    // never a pad position, which stays the Guide's knowledge.
    ['physics_update', 'shadow_update', 'mirror_update', 'ramp_update', 'state_request'].forEach((event) => {
      socket.on(event, (telemetry) => {
        const seat = seats.get(socket.id);
        if (!seat) return;
        socket.to(seat.roomId).emit(event, telemetry);
      });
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
      logRoom(room, `${roleTr(role)} ${player.name} bağlantısı koptu — koltuk ${RECONNECT_GRACE_MS / 1000} sn tutuluyor`);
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

module.exports = { attachRooms, starsFor, seatRoleForJoin, RECONNECT_GRACE_MS };
