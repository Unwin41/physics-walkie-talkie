/**
 * Room records and the rules that need no sockets: what a room holds, what of
 * it is saved to disk, which seat a joining call sign takes and the star
 * rating. rooms.js owns the live map and the sockets; everything here is pure.
 */
'use strict';

const { TOTAL_LEVELS } = require('./levels');

const ROLES = ['guide', 'operator'];

/** Longest call sign kept on a seat (and shown on the leaderboard). */
const CALL_SIGN_MAX = 16;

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
 *   1. a saved seat whose call sign matches re-seats the player in their own
 *      role (a revived room's seats are all empty at first, so matching
 *      reclaims it);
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

  if (operatorTaken) return saved.guide ? null : 'guide';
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

/** role -> call sign from a saved `seats` list; unknown roles are dropped. */
function savedSeatMap(seats) {
  return (Array.isArray(seats) ? seats : []).reduce((acc, seat) => {
    if (seat && seat.name && ROLES.includes(seat.role)) acc[seat.role] = String(seat.name);
    return acc;
  }, {});
}

/** A saved level index from any build, pulled back onto this level list. */
function clampLevelIndex(index) {
  return Number.isInteger(index) ? Math.min(Math.max(index, 0), TOTAL_LEVELS - 1) : 0;
}

/**
 * A new room record. With `saved` (its persisted state) the room is a revived
 * frequency: seats start empty and the saved call signs act as seat
 * reservations so returning students land on their own role again. Timer
 * bookkeeping always starts fresh — the mission gets a new clock when the
 * seats fill.
 */
function createRoomRecord(id, saved) {
  const state = saved || {};
  return {
    id,
    players: {},
    levelIndex: clampLevelIndex(state.levelIndex),
    unlockedLevels: state.unlockedLevels || 1,
    levelStars: state.levelStars || {},
    authoritativeStars: state.authoritativeStars || {},
    levelTimes: state.levelTimes || {},
    graceTimers: {},
    createdAt: state.createdAt || Date.now(),
    finished: !!state.finished,
    levelErrors: 0,
    levelStartedAt: 0,
    revived: !!saved,
    savedSeats: savedSeatMap(state.seats)
  };
}

/** The part of a room written to data/rooms.json. */
function persistedState(room) {
  return {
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
    seats: ROLES
      .map((role) => {
        const live = room.players[role] && room.players[role].name;
        const reserved = room.savedSeats && room.savedSeats[role];
        return live || reserved ? { role, name: live || reserved } : null;
      })
      .filter(Boolean)
  };
}

module.exports = {
  ROLES,
  CALL_SIGN_MAX,
  otherRole,
  roleLabel,
  starsFor,
  seatRoleForJoin,
  roomUpdatePayload,
  currentLevelSolved,
  savedSeatMap,
  createRoomRecord,
  persistedState
};
