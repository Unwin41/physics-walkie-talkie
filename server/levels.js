/**
 * Mission catalog and the role-filtered payloads built from it.
 *
 * public/levels.json is the one level list both the server and the solo build
 * read. Everything here is pure: no room state, no sockets.
 */
'use strict';

const LEVELS = require('../public/levels.json');

const TOTAL_LEVELS = LEVELS.length;

function levelType(level) {
  return level.level_type || 'physics';
}

/** Fisher–Yates copy (public/planets.js deals the solo build the same way). */
function shuffled(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Role-filtered level payload. The Guide must not receive target_force /
 * tolerance / operator_data (that is the whole information gap), and the
 * Operator must not receive the English prompt or vocabulary.
 */
function levelPayload(levelIndex, role) {
  const level = LEVELS[levelIndex];
  const type = levelType(level);
  const base = {
    level_number: levelIndex + 1,
    total_levels: TOTAL_LEVELS,
    level_id: level.level_id,
    level_type: type,
    physics_concept: level.physics_concept
  };

  // Space exam rounds (levels 6-10): the Guide reads the planet question, the
  // Operator only receives the four candidates — the answer stays on the server.
  // Every (re)start deals them in a new order, so a retry cannot be won by
  // position: the planet has to be named over the radio.
  if (type === 'quiz') {
    if (role === 'guide') {
      base.guide_data = level.guide_data;
    } else {
      base.quiz_options = shuffled(level.quiz_data.options);
    }
    return base;
  }

  // Sun & shadow rounds (levels 11-15): the Operator drags the sun BLIND — no
  // flag, no target band on their canvas — while the Guide holds the mission
  // brief (which names the flag's distance and direction) plus the lock.
  // Both seats still need the scene geometry: the Operator draws sun/pole/
  // ruler, the Guide draws the real place the flag sits onto their CRT feed.
  // The verdict stays on the server.
  if (type === 'shadow') {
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
  if (type === 'mirror') {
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
  if (type === 'ramp') {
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

function levelListPayload(room) {
  return {
    levels: LEVELS.map((level, index) => ({
      level_number: index + 1,
      level_type: levelType(level),
      surface_type: level.operator_data ? level.operator_data.surface_type : null
    })),
    unlockedLevels: room.unlockedLevels,
    levelStars: room.levelStars
  };
}

module.exports = { LEVELS, TOTAL_LEVELS, levelType, levelPayload, levelListPayload };
