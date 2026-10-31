/**
 * Read-only teacher console feed (public/teacher.html).
 *
 * Optional shared secret: start the server with `TEACHER_KEY=...` and the
 * console asks for it once (kept in the teacher's browser localStorage) and
 * sends it in the X-Teacher-Key header — never in the URL, where it would
 * land in server and proxy logs. Wrong keys are rate limited per address.
 * Unset means the read-only feed is open to anyone who can reach the page —
 * fine over a classroom LAN, not for the open internet.
 */
'use strict';

const { LEVELS, TOTAL_LEVELS, levelType } = require('./levels');
const { examRows, EXAM_QUESTION_IDS } = require('./exam');
const { httpRateLimit, sameSecret } = require('./limits');

/** Saved-seat face for the teacher snapshot (always rendered offline). */
function seatFromSave(state, role) {
  const seats = state.seats || [];
  const hit = seats.find((seat) => seat.role === role);
  return hit ? { name: String(hit.name).slice(0, 16), connected: false } : null;
}

function liveSeat(player) {
  return player ? { name: player.name, connected: player.connected } : null;
}

/** The mission fields every room card shows, live or saved. */
function missionFields(levelIndex) {
  const level = LEVELS[levelIndex] || LEVELS[0];
  return {
    levelNumber: levelIndex + 1,
    levelType: levelType(level),
    physicsConcept: level.physics_concept,
    surfaceType: level.operator_data ? level.operator_data.surface_type : null
  };
}

/**
 * Read-only snapshot for /teacher. Deliberately one-way: only names, room
 * codes, progress counters and outcome messages leave here — a curious
 * student reading the endpoint learns nothing the partner's screen would not
 * already show them.
 */
function mountTeacher(app, { rooms, roomStore, examStore, teacherKey }) {
  // The console polls every 2 s per open tab; a few tabs fit easily.
  const pollLimit = httpRateLimit(30, 3);
  // Separate, tight bucket for wrong keys: guessing is ~1 try per 6 s.
  const wrongKeyLimit = httpRateLimit(5, 1 / 6);

  app.get('/api/teacher/rooms', pollLimit, (req, res, next) => {
    if (!teacherKey || sameSecret(req.get('X-Teacher-Key'), teacherKey)) return next();
    wrongKeyLimit(req, res, () => res.status(401).json({ error: 'key_required' }));
  }, (req, res) => {
    const roomsPayload = Array.from(rooms.values())
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((room) => Object.assign({
        id: room.id,
        createdAt: room.createdAt,
        lastActivity: room.lastActivity,
        finished: !!room.finished,
        guide: liveSeat(room.players.guide),
        operator: liveSeat(room.players.operator)
      }, missionFields(room.levelIndex), {
        unlockedLevels: room.unlockedLevels,
        levelStars: room.levelStars,
        levelTimes: room.levelTimes || {},
        log: room.log
      }));

    // Persisted but not currently live: the card says "KAYITLI" and both seats
    // render as offline dots until the pair dials back in.
    roomStore.saved.forEach((state, code) => {
      if (rooms.has(code)) return;
      roomsPayload.push(Object.assign({
        id: code,
        createdAt: state.createdAt || Date.now(),
        lastActivity: state.savedAt || Date.now(),
        finished: !!state.finished,
        saved: true,
        guide: seatFromSave(state, 'guide'),
        operator: seatFromSave(state, 'operator')
      }, missionFields(state.levelIndex || 0), {
        unlockedLevels: state.unlockedLevels || 1,
        levelStars: state.levelStars || {},
        levelTimes: state.levelTimes || {},
        log: state.log || []
      }));
    });

    // Exam attempts ride in the same snapshot so /teacher stays a single fetch:
    // raw PRE/POST rows (pairing pre<->post by room code + call sign happens in
    // the console, not here) plus the question id order the item columns line
    // up with.
    res.json({
      now: Date.now(),
      teacherKeyRequired: !!teacherKey,
      totalLevels: TOTAL_LEVELS,
      rooms: roomsPayload,
      exams: examRows(examStore),
      examQuestionIds: EXAM_QUESTION_IDS
    });
  });
}

module.exports = { mountTeacher };
