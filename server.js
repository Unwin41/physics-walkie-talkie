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
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PhysicsEval = require('./public/physics-eval.js');
const ShadowEval = require('./public/shadow-eval.js');
const MirrorEval = require('./public/mirror-eval.js');
const RampEval = require('./public/ramp-eval.js');
const LEVELS = require('./public/levels.json');

const PORT = process.env.PORT || 3000;
const TOTAL_LEVELS = LEVELS.length;

/** How long a player's seat is held after a dropped connection (ms). */
const RECONNECT_GRACE_MS = 10000;

// ---------------- campaign persistence (survives server restarts) ----------
// Rooms live in memory and die with the process. A classroom that loses the
// server mid-campaign should not replay twenty-five missions: finished missions,
// stars and the current level are mirrored to data/rooms.json, and a offline
// student can revive it by typing the same 4-character frequency again — with
// their old call sign, they even land back on their own seat.

const SAVE_DIR = path.join(__dirname, 'data');
const SAVE_PATH = path.join(SAVE_DIR, 'rooms.json');
const SAVE_DEBOUNCE_MS = 1500;
const SAVE_TTL_MS = 24 * 60 * 60 * 1000; // one school day after the last save

/** code -> persisted room state. Loaded once at boot, written by a debounce. */
const savedRooms = loadSavedRooms();
let saveTimer = null;

function loadSavedRooms() {
  try {
    const raw = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    const rooms = {};
    const now = Date.now();
    Object.keys(raw.rooms || {}).forEach((code) => {
      const saved = raw.rooms[code];
      if (!saved || typeof saved.createdAt !== 'number') return;
      if (now - (saved.savedAt || saved.createdAt) > SAVE_TTL_MS) return; // day is over
      rooms[code] = saved;
    });
    return new Map(Object.entries(rooms));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('Could not read saved rooms:', err && err.message);
    }
    return new Map();
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, SAVE_DEBOUNCE_MS);
}

/** Atomic-ish flush: tmp file + rename so a power cut cannot half-write it. */
function saveNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const cuts = Date.now() - SAVE_TTL_MS;
    const payload = {};
    savedRooms.forEach((state, code) => {
      if ((state.savedAt || 0) >= cuts) payload[code] = state;
    });
    const tmp = SAVE_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), rooms: payload }), 'utf8');
    fs.renameSync(tmp, SAVE_PATH);
  } catch (err) {
    console.warn('Could not save rooms:', err && err.message);
  }
}

/** Mirror the current room into the persist map and schedule the flush. */
function persistRoom(room) {
  savedRooms.set(room.id, {
    createdAt: room.createdAt,
    savedAt: Date.now(),
    finished: !!room.finished,
    levelIndex: room.levelIndex,
    unlockedLevels: room.unlockedLevels,
    levelStars: room.levelStars,
    authoritativeStars: room.authoritativeStars,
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
  scheduleSave();
}

process.on('SIGINT', () => { saveNow(); process.exit(0); });
process.on('SIGTERM', () => { saveNow(); process.exit(0); });
process.on('beforeExit', saveNow);

// ---------------- CLIL pre/post test persistence (data/exams.json) ----------
// The instrument lives in exam-bank.json at the PROJECT ROOT, not under
// public/: the file holds the answer key, and everything under public/ is
// statically downloadable. The server loads it once, hands out sanitized
// questions only (no correct_index, no explanation) and scores submissions
// here, so the key never reaches a student browser before the test is done.

const EXAM_BANK = require('./exam-bank.json');
const EXAM_PATH = path.join(SAVE_DIR, 'exams.json');

/** key -> stored attempt. One attempt per (phase, room code, call sign). */
const exams = loadExams();

function loadExams() {
  try {
    const raw = JSON.parse(fs.readFileSync(EXAM_PATH, 'utf8'));
    const attempts = {};
    Object.keys(raw.attempts || {}).forEach((key) => {
      const attempt = raw.attempts[key];
      if (attempt && typeof attempt.submittedAt === 'number') attempts[key] = attempt;
    });
    return new Map(Object.entries(attempts));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('Could not read saved exams:', err && err.message);
    }
    return new Map();
  }
}

/** Same atomic tmp+rename flush as the room save: a power cut cannot
 *  half-write the class's answer sheet. Runs immediately on every submit —
 *  exam writes are rare (two per student per whole campaign). */
function saveExams() {
  try {
    fs.mkdirSync(SAVE_DIR, { recursive: true });
    const payload = {};
    exams.forEach((attempt, key) => { payload[key] = attempt; });
    const tmp = EXAM_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: Date.now(), attempts: payload }), 'utf8');
    fs.renameSync(tmp, EXAM_PATH);
  } catch (err) {
    console.warn('Could not save exams:', err && err.message);
  }
}

/** Dedupe key: phase + room code + case-blind call sign. A retake overwrites
 *  only its own phase's attempt, so re-testing cannot inflate class means. */
function examKey(phase, roomCode, name) {
  return [
    phase === 'post' ? 'post' : 'pre',
    String(roomCode || '').trim().toUpperCase(),
    String(name || '').trim().toLowerCase()
  ].join('|');
}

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
// The exam submit endpoint is the only JSON body consumer; 64 KB is far above
// what twenty picked indexes need while still capping abusive payloads.
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size, levels: TOTAL_LEVELS });
});

// ---------- teacher console (public/teacher.html) ----------

/**
 * Optional shared secret: start the server with `TEACHER_KEY=...` and the
 * console asks for it once (kept in the teacher's browser localStorage).
 * Unset means the read-only feed is open to anyone who can reach the page —
 * fine over a classroom LAN, not for the open internet.
 */
const TEACHER_KEY = process.env.TEACHER_KEY || '';

const ROOM_LOG_LIMIT = 24;

/** Turkish role labels for the teacher console activity trail. */
function roleTr(role) {
  return role === 'guide' ? 'Rehber' : 'Operatör';
}

/**
 * Star rating from server-tracked facts ONLY: the number of failed attempts
 * and the seconds since the mission's last start. Mirrors the client's
 * calculateStars (public/solo.js) so the numbers feel familiar, but counts
 * from the server's own tally — a patched client cannot hand itself gold.
 */
function starsFor(errors, seconds) {
  if (errors === 0 && seconds < 20) return 3;
  if (errors <= 1 || seconds < 40) return 2;
  return 1;
}

/**
 * Award stars for a success the server itself just judged, remember the
 * verdict as authoritative (report_stars can never exceed it) and push the
 * star map to both screens. Time comes from the last level (re)start — the
 * same moment the client starts its mission timer.
 */
function storeStarsForSuccess(room, levelNumber) {
  const seconds = Math.max(0, Math.round((Date.now() - room.levelStartedAt) / 1000));
  const stars = starsFor(room.levelErrors, seconds);
  room.authoritativeStars[levelNumber] = Math.max(room.authoritativeStars[levelNumber] || 0, stars);
  room.levelStars[levelNumber] = Math.max(room.levelStars[levelNumber] || 0, stars);
  io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
  persistRoom(room);
  return stars;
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
 * Read-only snapshot for /teacher. Deliberately one-way: only names, room
 * codes, progress counters and outcome messages leave here — a curious
 * student reading the endpoint learns nothing the partner's screen would not
 * already show them.
 */
app.get('/api/teacher/rooms', (req, res) => {
  if (TEACHER_KEY && String(req.query.key || '') !== TEACHER_KEY) {
    return res.status(401).json({ error: 'key_required' });
  }
  const roomsPayload = Array.from(rooms.values())
    .sort((a, b) => b.lastActivity - a.lastActivity)
    .map((room) => {
      const level = LEVELS[room.levelIndex];
      return {
        id: room.id,
        createdAt: room.createdAt,
        lastActivity: room.lastActivity,
        finished: !!room.finished,
        guide: room.players.guide
          ? { name: room.players.guide.name, connected: room.players.guide.connected }
          : null,
        operator: room.players.operator
          ? { name: room.players.operator.name, connected: room.players.operator.connected }
          : null,
        levelNumber: room.levelIndex + 1,
        levelType: level.level_type || 'physics',
        physicsConcept: level.physics_concept,
        surfaceType: level.operator_data ? level.operator_data.surface_type : null,
        unlockedLevels: room.unlockedLevels,
        levelStars: room.levelStars,
        log: room.log
      };
    });

  // Persisted but not currently live: the card says "KAYITLI" and both seats
  // render as offline dots until the pair dials back in.
  savedRooms.forEach((state, code) => {
    if (rooms.has(code)) return;
    const level = LEVELS[state.levelIndex || 0] || LEVELS[0];
    roomsPayload.push({
      id: code,
      createdAt: state.createdAt || Date.now(),
      lastActivity: state.savedAt || Date.now(),
      finished: !!state.finished,
      saved: true,
      guide: seatFromSave(state, 'guide'),
      operator: seatFromSave(state, 'operator'),
      levelNumber: (state.levelIndex || 0) + 1,
      levelType: level.level_type || 'physics',
      physicsConcept: level.physics_concept,
      surfaceType: level.operator_data ? level.operator_data.surface_type : null,
      unlockedLevels: state.unlockedLevels || 1,
      levelStars: state.levelStars || {},
      log: state.log || []
    });
  });

  // Exam attempts ride in the same snapshot so /teacher stays a single fetch:
  // raw PRE/POST rows (pairing pre<->post by room code + call sign happens in
  // the console, not here) plus the question id order the item columns line
  // up with. `items` is the 0/1 correctness vector aligned to that order.
  const examsPayload = Array.from(exams.values())
    .sort((a, b) => a.submittedAt - b.submittedAt)
    .map((attempt) => ({
      phase: attempt.phase,
      name: attempt.name,
      roomCode: attempt.roomCode,
      submittedAt: attempt.submittedAt,
      score: attempt.score,
      total: attempt.total,
      conceptScore: attempt.conceptScore,
      vocabScore: attempt.vocabScore,
      retake: !!attempt.retake,
      items: (attempt.answers || []).map((a) => a.correct)
    }));

  res.json({
    now: Date.now(),
    teacherKeyRequired: !!TEACHER_KEY,
    totalLevels: TOTAL_LEVELS,
    rooms: roomsPayload,
    exams: examsPayload,
    examQuestionIds: EXAM_BANK.questions.map((q) => q.id)
  });
});

/** Saved-seat face for the teacher snapshot (always rendered offline). */
function seatFromSave(state, role) {
  const seats = state.seats || [];
  const hit = seats.find((seat) => seat.role === role);
  return hit ? { name: String(hit.name).slice(0, 16), connected: false } : null;
}

// ---------- CLIL pre/post test (public/test.html) ----------

/** Questions exactly as students may see them: no correct_index, no explanation. */
const EXAM_PUBLIC_QUESTIONS = EXAM_BANK.questions.map((q) => ({
  id: q.id,
  type: q.type,
  topic: q.topic,
  question: q.question,
  options: q.options.slice()
}));

const EXAM_CONCEPT_TOTAL = EXAM_BANK.questions.filter((q) => q.type === 'concept').length;
const EXAM_VOCAB_TOTAL = EXAM_BANK.questions.length - EXAM_CONCEPT_TOTAL;

/** The whole instrument with the key stripped. No teacher key: every student
 *  page needs it to run the test, and it carries nothing private. */
app.get('/api/exam/bank', (req, res) => {
  res.json({
    version: EXAM_BANK.version,
    instrument: EXAM_BANK.instrument,
    questions: EXAM_PUBLIC_QUESTIONS
  });
});

/**
 * Score a PRE or POST attempt server-side. The client sends one picked index
 * per question id; anything malformed simply counts as wrong instead of
 * erroring a whole classroom out of the test. The response carries the full
 * review (correct index + explanation per question) — this is the single
 * moment the key may travel: after the attempt is locked in and scored.
 */
app.post('/api/exam/submit', (req, res) => {
  const body = req.body || {};
  const phase = body.phase === 'post' ? 'post' : 'pre';
  const name = String(body.name || '').trim().slice(0, 24);
  const roomCode = String(body.roomCode || '').trim().toUpperCase().slice(0, 4);
  const submitted = Array.isArray(body.answers) ? body.answers : [];

  if (!name) return res.status(400).json({ error: 'name_required' });
  if (!submitted.length) return res.status(400).json({ error: 'answers_required' });

  const items = EXAM_BANK.questions.map((q) => {
    const given = submitted.find((a) => a && a.id === q.id);
    const pickedNum = given ? Number(given.picked) : NaN;
    const picked = Number.isInteger(pickedNum) && pickedNum >= 0 && pickedNum < q.options.length
      ? pickedNum
      : null;
    return {
      id: q.id,
      type: q.type,
      topic: q.topic,
      picked,
      correct: picked === q.correct_index ? 1 : 0
    };
  });

  const score = items.reduce((sum, item) => sum + item.correct, 0);
  const conceptScore = items.reduce((s, it) => s + (it.correct && it.type === 'concept' ? 1 : 0), 0);

  // One stored attempt per (phase, room, call sign): a retake overwrites only
  // its own phase's row, so class means cannot be inflated by re-testing.
  const key = examKey(phase, roomCode, name);
  const retake = exams.has(key);
  exams.set(key, {
    phase,
    name,
    roomCode: roomCode || null,
    submittedAt: Date.now(),
    score,
    total: EXAM_BANK.questions.length,
    conceptScore,
    vocabScore: score - conceptScore,
    retake,
    answers: items.map((it) => ({ id: it.id, picked: it.picked, correct: it.correct }))
  });
  saveExams();

  res.json({
    phase,
    score,
    total: EXAM_BANK.questions.length,
    conceptScore,
    conceptTotal: EXAM_CONCEPT_TOTAL,
    vocabScore: score - conceptScore,
    vocabTotal: EXAM_VOCAB_TOTAL,
    retake,
    review: EXAM_BANK.questions.map((q, i) => ({
      id: q.id,
      type: q.type,
      topic: q.topic,
      question: q.question,
      options: q.options,
      picked: items[i].picked,
      correct_index: q.correct_index,
      correct: items[i].correct === 1,
      explanation: q.explanation
    }))
  });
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
  } while (rooms.has(code) || savedRooms.has(code));
  return code;
}

function otherRole(role) {
  return role === 'guide' ? 'operator' : 'guide';
}

function roleLabel(role) {
  return role === 'guide' ? 'Guide' : 'Operator';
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

  // Sun & shadow rounds (levels 11-15): the Operator drags the sun BLIND — no
  // flag, no target band on their canvas — while the Guide holds the mission
  // brief (which names the flag's distance and direction) plus the lock.
  // Both seats still need the scene geometry: the Operator draws sun/pole/
  // ruler, the Guide draws the real place the flag sits onto their CRT feed.
  // The verdict stays on the server.
  if (levelType === 'shadow') {
    const sd = level.shadow_data;
    base.pole_x = sd.pole_x;
    base.pole_height = sd.pole_height;
    base.unit = sd.unit || 'px';
    // The flag's place is the Guide's knowledge: the blind Operator's engine
    // never draws the pad, so it must not get the figures on the wire either.
    if (role === 'guide') {
      base.distance = sd.distance;
      base.target_width = sd.target_width;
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
    base.unit = md.unit || 'px';
    // Pad figures stay Guide-only, like the shadow flag above.
    if (role === 'guide') {
      base.distance = md.distance;
      base.target_width = md.target_width;
      base.guide_data = level.guide_data;
    }
    return base;
  }

  // Inclined-ramp rounds (levels 21-25): the Operator pushes the cart's
  // release knob blind — no pad on their canvas — while the Guide reads the
  // pad's distance from the brief and holds the lock. BOTH seats get the
  // ramp's physical constants (height and both friction coefficients) since
  // the Operator's own cart tip is drawn from them; the target run length
  // and band width stay Guide-only.
  if (levelType === 'ramp') {
    const rd = level.ramp_data;
    base.ramp_base_x = rd.ramp_base_x;
    base.ramp_height = rd.ramp_height;
    base.mu_ramp = rd.mu_ramp;
    base.mu_ground = rd.mu_ground;
    base.angle_start = rd.angle_start;
    base.unit = rd.unit || 'px';
    if (role === 'guide') {
      base.distance = rd.distance;
      base.target_width = rd.target_width;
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

/** The current mission was solved at least once (server-judged). */
function currentLevelSolved(room) {
  const levelNumber = room.levelIndex + 1;
  return (room.authoritativeStars[levelNumber] || 0) > 0 || room.unlockedLevels > levelNumber;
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
      graceTimers: {},
      createdAt: Date.now(),
      lastActivity: Date.now(),
      finished: false,
      log: [],
      levelErrors: 0,
      levelStartedAt: 0,
      authoritativeStars: {}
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
    logRoom(room, data && data.force ? `Görev ${requested} seçildi (test modu)` : `Görev ${requested} seçildi`);
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
    emitLevelStart(room);
    persistRoom(room);
  });

  socket.on('restart_level', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    logRoom(room, `Görev ${room.levelIndex + 1} yeniden başlatıldı`);
    emitLevelStart(room);
  });

  socket.on('next_level', () => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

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
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

    room.levelIndex = 0;
    room.unlockedLevels = 1;
    room.levelStars = {};
    room.authoritativeStars = {};
    room.finished = false;
    logRoom(room, 'Kampanya sıfırlandı');
    // Both screens drop the old star map (only the clicker cleared it locally).
    io.to(room.id).emit('stars_reported', { levelStars: room.levelStars });
    emitLevelStart(room);
    persistRoom(room);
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
    // Guard mis-timed packets: on quiz / shadow / mirror rounds operator_data
    // does not exist, and pushing a force there used to throw and crash the
    // whole server mid-classroom.
    if ((level.level_type || 'physics') !== 'physics') return;
    const op = level.operator_data;
    if (!op) return;
    const outcome = PhysicsEval.outcomeFor(
      op.friction_coefficient,
      force,
      op.target_force,
      op.distance,
      PhysicsEval.TARGET_WIDTH
    );
    if (outcome !== 'success') room.levelErrors += 1;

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
      // The window that truly lands (the legacy tolerance is looser on ice).
      successRange: PhysicsEval.successRange(
        op.friction_coefficient, op.target_force, op.distance, PhysicsEval.TARGET_WIDTH
      ),
      unit: op.unit,
      feedbackText: (level.feedback && level.feedback[outcome]) || level.feedback.success
    };
    if (outcome === 'success') {
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(
      room,
      outcome === 'success'
        ? `Görev ${room.levelIndex + 1} iniş başarılı — kasa hedefte durdu`
        : `Görev ${room.levelIndex + 1} iniş başarısız — ${outcome === 'too_low' ? 'kasa hedefin önünde kaldı' : 'hedef aşıldı'}`
    );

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
    if (!correct) room.levelErrors += 1;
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
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(
      room,
      correct
        ? `Görev ${room.levelIndex + 1} uzay sınavı — doğru cevap: ${answer}`
        : `Görev ${room.levelIndex + 1} uzay sınavı — yanlış cevap: ${answer}`
    );

    io.to(room.id).emit('evaluation_result', evaluation);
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

    if (outcome !== 'success') room.levelErrors += 1;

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

    if (outcome === 'success') {
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(room, outcome === 'success'
      ? `Görev ${room.levelIndex + 1} gölge görevi — gölge bayrağın üzerine düştü`
      : `Görev ${room.levelIndex + 1} gölge görevi — gölge hedefi ıskaladı`);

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

    if (outcome !== 'success') room.levelErrors += 1;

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

    if (outcome === 'success') {
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(room, outcome === 'success'
      ? `Görev ${room.levelIndex + 1} ayna görevi — ışık alıcı pad'e ulaştı`
      : `Görev ${room.levelIndex + 1} ayna görevi — hüzme hedefi ıskaladı`);

    io.to(room.id).emit('evaluation_result', evaluation);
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
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
    if (seat.role !== 'guide') return; // Guide confirms, Operator just steers

    const level = LEVELS[room.levelIndex];
    if ((level.level_type || 'physics') !== 'ramp') return;
    const rd = level.ramp_data;

    const angle = RampEval.clampAngle(data && data.angle);
    const outcome = RampEval.outcomeFor(angle, rd);
    const run = RampEval.runOut(angle, rd);

    if (outcome !== 'success') room.levelErrors += 1;

    if (outcome === 'success') {
      room.unlockedLevels = Math.max(
        room.unlockedLevels,
        Math.min(TOTAL_LEVELS, room.levelIndex + 2)
      );
    }

    const evaluation = {
      level_id: level.level_id,
      level_number: room.levelIndex + 1,
      mode: 'ramp',
      outcome,
      playerAngle: angle,
      // The run length is the cart's own ground run — NOT the pad distance,
      // which stays the Guide's knowledge (mirror the shadow/mirror payloads).
      runLength: Math.round(Math.min(run, RampEval.CANVAS_W)),
      feedbackText: (level.feedback && level.feedback[outcome]) || level.feedback.success
    };

    if (outcome === 'success') {
      evaluation.stars = storeStarsForSuccess(room, room.levelIndex + 1);
    }

    logRoom(room, outcome === 'success'
      ? `Görev ${room.levelIndex + 1} rampa görevi — arabacı pad'e durdu`
      : `Görev ${room.levelIndex + 1} rampa görevi — araba hedefe varmadı`);

    io.to(room.id).emit('evaluation_result', evaluation);
  });

  socket.on('report_stars', (data) => {
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;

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
    const seat = seats.get(socket.id);
    const room = seat && rooms.get(seat.roomId);
    if (!room) return;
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

  // Ramp missions stream the live cart tilt for the Guide's CRT feed.
  // The packet only ever holds the tilt and the cart's own ground tick —
  // never the pad position, which stays the Guide's knowledge.
  socket.on('ramp_update', (telemetry) => {
    const seat = seats.get(socket.id);
    if (!seat) return;
    socket.to(seat.roomId).emit('ramp_update', telemetry);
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

server.listen(PORT, () => {
  console.log(`Physics Walkie-Talkie co-op server listening on http://localhost:${PORT}`);
  console.log(`  ${TOTAL_LEVELS} missions loaded from public/levels.json`);
});
