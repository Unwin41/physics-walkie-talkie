/**
 * Server-judged verdicts for every mission type.
 *
 * Each submission is judged with the public/*-eval.js module the browser
 * animates with, so "success" on screen and "success" on the wire can never
 * disagree. Only the seat that owns the lock may submit, and only while the
 * current mission is of the matching type.
 */
'use strict';

const PhysicsEval = require('../public/physics-eval.js');
const ShadowEval = require('../public/shadow-eval.js');
const MirrorEval = require('../public/mirror-eval.js');
const RampEval = require('../public/ramp-eval.js');
const { LEVELS, TOTAL_LEVELS, levelType } = require('./levels');
const { starsFor } = require('./room-state');
const { cleanText } = require('./limits');

/** Quiz options are planet names; anything longer cannot match one. */
const ANSWER_MAX = 64;

/**
 * Award stars for a success the server itself just judged, remember the
 * verdict as authoritative (report_stars can never exceed it) and push the
 * star map to both screens. Time comes from the last level (re)start — the
 * same moment the client starts its mission timer. The same clock feeds
 * the leaderboard: the team's best solve time per mission, in tenths of a
 * second, kept only when it beats the previous best.
 */
function storeStarsForSuccess(ctx, room, levelNumber) {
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
  ctx.broadcastStars(room);
  ctx.persistRoom(room);
  return stars;
}

/**
 * Shared tail of every verdict: count a miss, unlock the next mission on a
 * win, award stars and send the result to both seats. `fields` holds the
 * mode-specific evaluation figures.
 */
function publishVerdict(ctx, room, level, outcome, fields) {
  const success = outcome === 'success';
  const levelNumber = room.levelIndex + 1;
  if (success) {
    room.unlockedLevels = Math.max(room.unlockedLevels, Math.min(TOTAL_LEVELS, levelNumber + 1));
  } else {
    room.levelErrors += 1;
  }

  const evaluation = Object.assign({
    level_id: level.level_id,
    level_number: levelNumber,
    outcome
  }, fields);
  if (!('feedbackText' in evaluation)) {
    evaluation.feedbackText = (level.feedback && level.feedback[outcome]) || level.feedback.success;
  }
  if (success) {
    evaluation.stars = storeStarsForSuccess(ctx, room, levelNumber);
  }

  ctx.io.to(room.id).emit('evaluation_result', evaluation);
}

/**
 * Wire the verdict events for one socket. `ctx` is the room protocol's shared
 * state from rooms.js.
 */
function attachVerdicts(socket, ctx) {
  /** The current level if this socket holds `role` and the mission is `type`. */
  function verdictLevel(role, type) {
    const hit = ctx.seatedRoom(socket.id);
    if (!hit || hit.seat.role !== role) return null;
    const level = LEVELS[hit.room.levelIndex];
    if (levelType(level) !== type) return null;
    return { room: hit.room, level };
  }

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
    publishVerdict(ctx, hit.room, hit.level, outcome, {
      appliedForce: force,
      targetForce: op.target_force,
      tolerance: op.tolerance,
      // The window that truly lands (the legacy tolerance is looser on ice).
      successRange: PhysicsEval.successRange(
        op.friction_coefficient, op.target_force, op.distance, PhysicsEval.TARGET_WIDTH
      ),
      unit: op.unit
    });
  });

  // ---------- space exam (quiz levels) ----------

  socket.on('submit_answer', (data) => {
    const hit = verdictLevel('operator', 'quiz'); // the Operator locks in the answer
    if (!hit) return;
    const level = hit.level;

    const answer = cleanText(data && data.answer, ANSWER_MAX);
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
    publishVerdict(ctx, hit.room, level, correct ? 'success' : 'wrong', fields);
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
    publishVerdict(ctx, hit.room, hit.level, outcome, {
      mode: 'shadow',
      playerSun: sun,
      sunElevation: Math.round(elevation * 10) / 10,
      shadowLength: Math.round(tip.length)
    });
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
    publishVerdict(ctx, hit.room, hit.level, outcome, {
      mode: 'mirror',
      playerAngle: angle,
      beamAngle: MirrorEval.outgoingAngleRad(angle) * 180 / Math.PI,
      beamLanded: tip.landed,
      beamLength: tip.landed ? Math.round(MirrorEval.beamReach(md.pivot_x, md.pivot_y, angle)) : 0
    });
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

    publishVerdict(ctx, hit.room, hit.level, outcome, {
      mode: 'ramp',
      playerAngle: angle,
      // The run length is the cart's own ground run — NOT the pad distance,
      // which stays the Guide's knowledge (mirror the shadow/mirror payloads).
      runLength: Math.round(Math.min(run, RampEval.CANVAS_W))
    });
  });
}

module.exports = { attachVerdicts };
