/**
 * Public "fastest teams" leaderboard for the lobby screen.
 *
 * Built from the best solve time per mission that verdicts.js records with
 * the star clock. It is open to every student, so it carries call signs and
 * times only — never a room code, which would let a stranger dial into a
 * team's empty seat.
 */
'use strict';

const { CALL_SIGN_MAX, savedSeatMap } = require('./room-state');

const LEADERBOARD_LIMIT = 10;

/** "Guide & Operator" from a role -> call sign map; empty seats drop out. */
function teamLabel(names) {
  const label = [names.guide, names.operator]
    .filter(Boolean)
    .map((name) => String(name).slice(0, CALL_SIGN_MAX))
    .join(' & ');
  return label || 'Unknown agents';
}

function liveNames(room) {
  const saved = room.savedSeats || {};
  const pick = (role) => (room.players[role] && room.players[role].name) || saved[role];
  return { guide: pick('guide'), operator: pick('operator') };
}

function summarize(id, names, levelTimes) {
  let solved = 0;
  let total = 0;
  Object.keys(levelTimes || {}).forEach((n) => {
    const t = levelTimes[n];
    if (typeof t === 'number' && Number.isFinite(t)) {
      solved += 1;
      total += t;
    }
  });
  return solved ? { id, team: teamLabel(names), solved, total: Math.round(total * 10) / 10 } : null;
}

/**
 * Top teams across live and saved campaigns: more missions solved first,
 * then the lower total of best times. The room id only breaks exact ties and
 * is stripped before the rows leave the server.
 */
function buildLeaderboard(rooms, savedRooms, totalLevels) {
  const rows = [];
  rooms.forEach((room) => {
    const row = summarize(room.id, liveNames(room), room.levelTimes);
    if (row) rows.push(row);
  });
  savedRooms.forEach((state, code) => {
    if (rooms.has(code)) return;
    const row = summarize(code, savedSeatMap(state.seats), state.levelTimes);
    if (row) rows.push(row);
  });
  rows.sort((a, b) => (b.solved - a.solved) || (a.total - b.total) || a.id.localeCompare(b.id));
  return {
    totalLevels,
    teams: rows.slice(0, LEADERBOARD_LIMIT).map(({ team, solved, total }) => ({ team, solved, total }))
  };
}

module.exports = { buildLeaderboard };
