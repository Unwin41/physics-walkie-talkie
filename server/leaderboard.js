/**
 * Public time leaderboard: teams that solved EVERY mission, fastest total
 * first. The total is the sum of the team's best time per mission.
 *
 * It is open to every student, so it carries call signs and times only — never
 * a room code, which would let a stranger dial into a team's empty seat.
 */
'use strict';

const LEADERBOARD_LIMIT = 10;

/** "Guide & Operator" from a role -> call sign map; empty seats drop out. */
function teamLabel(names) {
  const label = [names.guide, names.operator]
    .filter(Boolean)
    .map((name) => String(name).slice(0, 16))
    .join(' & ');
  return label || 'Unknown agents';
}

/** Sum of every mission time in seconds, or null while a mission is missing. */
function campaignTotal(levelTimes, totalLevels) {
  let total = 0;
  for (let n = 1; n <= totalLevels; n++) {
    const time = levelTimes[n];
    if (typeof time !== 'number' || !Number.isFinite(time)) return null;
    total += time;
  }
  return Math.round(total * 10) / 10;
}

/**
 * The board from finished campaigns (key -> { team, total }). The asking
 * team's row (`ownKey`) is flagged, and added below the top rows when it did
 * not make them. Keys hold the room code: they break exact ties and stay here.
 */
function buildLeaderboard(finished, totalLevels, ownKey = null, limit = LEADERBOARD_LIMIT) {
  const rows = [...finished.entries()]
    .sort(([keyA, a], [keyB, b]) => (a.total - b.total) || keyA.localeCompare(keyB))
    .map(([key, { team, total }], i) => {
      const row = { rank: i + 1, team, total };
      if (key === ownKey) row.own = true;
      return row;
    });
  return { totalLevels, teams: rows.filter((row, i) => i < limit || row.own) };
}

module.exports = { buildLeaderboard, campaignTotal, teamLabel, LEADERBOARD_LIMIT };
