/**
 * Campaign progression: the level catalog, picking and restarting missions,
 * advancing once a mission is won and the (server-capped) star reports.
 * Either seat may drive these; the verdicts themselves live in verdicts.js.
 */
'use strict';

const { TOTAL_LEVELS, levelListPayload } = require('./levels');
const { currentLevelSolved } = require('./room-state');

const MAX_STARS = 3;

/** A client-sent mission number, or null when it is not one of ours. */
function levelNumberFrom(data) {
  const number = parseInt(data && data.level_number, 10);
  return Number.isInteger(number) && number >= 1 && number <= TOTAL_LEVELS ? number : null;
}

/**
 * Wire the campaign events for one socket. `ctx` is the room protocol's
 * shared state from rooms.js.
 */
function attachCampaign(socket, ctx) {
  /** The room this socket is seated in, or null. */
  function seatedRoom() {
    const hit = ctx.seatedRoom(socket.id);
    return hit ? hit.room : null;
  }

  socket.on('level_list', () => {
    const room = seatedRoom();
    if (!room) return;
    socket.emit('level_list_data', levelListPayload(room));
  });

  socket.on('select_level', (data) => {
    const room = seatedRoom();
    if (!room) return;

    const requested = levelNumberFrom(data);
    if (!requested) {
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
    ctx.broadcastStars(room);
    ctx.emitLevelStart(room);
    ctx.persistRoom(room);
  });

  socket.on('restart_level', () => {
    const room = seatedRoom();
    if (!room) return;
    ctx.emitLevelStart(room);
  });

  socket.on('next_level', () => {
    const room = seatedRoom();
    if (!room) return;

    // Advancing is earned: without this a bare next_level packet skipped
    // unsolved missions and unlocked the whole campaign (or "won" it).
    if (!currentLevelSolved(room)) {
      socket.emit('select_level_error', { message: 'Complete this mission before moving on!' });
      return;
    }

    if (room.levelIndex + 1 >= TOTAL_LEVELS) {
      room.finished = true;
      ctx.persistRoom(room);
      ctx.io.to(room.id).emit('game_completed');
      return;
    }
    room.levelIndex += 1;
    room.unlockedLevels = Math.max(room.unlockedLevels, room.levelIndex + 1);
    ctx.emitLevelStart(room);
    ctx.persistRoom(room);
  });

  socket.on('restart_game', () => {
    const room = seatedRoom();
    if (!room) return;

    room.levelIndex = 0;
    room.unlockedLevels = 1;
    room.levelStars = {};
    room.authoritativeStars = {};
    room.levelTimes = {};
    room.finished = false;
    // Both screens drop the old star map (only the clicker cleared it locally).
    ctx.broadcastStars(room);
    ctx.emitLevelStart(room);
    ctx.persistRoom(room);
  });

  socket.on('report_stars', (data) => {
    const room = seatedRoom();
    if (!room) return;

    const levelNumber = levelNumberFrom(data);
    if (!levelNumber) return;
    const stars = Math.max(0, Math.min(MAX_STARS, parseInt(data.stars, 10) || 0));

    // Star authority: the server counted the clock and the failed attempts,
    // so a claimed score may only fill (up to) a value the server itself
    // already awarded for that mission. Kept for older client builds.
    const verified = room.authoritativeStars[levelNumber] || 0;
    room.levelStars[levelNumber] = Math.max(
      room.levelStars[levelNumber] || 0,
      Math.min(stars, verified)
    );
    ctx.broadcastStars(room);
    ctx.persistRoom(room);
  });
}

module.exports = { attachCampaign };
