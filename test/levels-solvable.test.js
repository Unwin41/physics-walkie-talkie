/**
 * Brute-force solvability sweep for all 25 missions.
 *
 * Every verdict lives in a public/*-eval.js module that both the server and
 * the browser load, so sweeping those modules over each mission's whole input
 * range proves the mission can be won from the controls a player really has:
 *
 *   physics  force 0.1 N .. 80 N in 0.1 N steps
 *   quiz     the correct option is one of the four offered
 *   shadow   every sun position in the clamped sky (2 px grid)
 *   mirror   every strip tilt in ±ANGLE_LIMIT (0.1° steps)
 *   ramp     every cart tilt in ANGLE_MIN..ANGLE_MAX (0.1° steps)
 *
 * Each sweep also checks that a miss is possible on BOTH sides of the target,
 * so no mission is won by any input at all.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const LEVELS = require('../public/levels.json');
const PhysicsEval = require('../public/physics-eval.js');
const ShadowEval = require('../public/shadow-eval.js');
const MirrorEval = require('../public/mirror-eval.js');
const RampEval = require('../public/ramp-eval.js');

function range(from, to, step) {
  const out = [];
  for (let v = from; v <= to + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

const sweeps = {
  physics(level) {
    const op = level.operator_data;
    return range(0.1, 80, 0.1).map((force) =>
      PhysicsEval.outcomeFor(op.friction_coefficient, force, op.target_force, op.distance, PhysicsEval.TARGET_WIDTH)
    );
  },
  shadow(level) {
    const sd = level.shadow_data;
    const targetX = sd.pole_x + sd.distance;
    const out = [];
    for (let x = 26; x <= 854; x += 2) {
      for (let y = ShadowEval.SKY_TOP; y <= ShadowEval.SKY_BOTTOM; y += 2) {
        const sun = ShadowEval.clampSun(x, y);
        out.push(ShadowEval.outcomeFor(sun.x, sun.y, sd.pole_x, sd.pole_height, targetX, sd.target_width));
      }
    }
    return out;
  },
  mirror(level) {
    const md = level.mirror_data;
    const targetX = md.pivot_x + md.distance;
    return range(-MirrorEval.ANGLE_LIMIT, MirrorEval.ANGLE_LIMIT, 0.1).map((angle) =>
      MirrorEval.outcomeFor(angle, md.pivot_x, md.pivot_y, targetX, md.target_width)
    );
  },
  ramp(level) {
    return range(RampEval.ANGLE_MIN, RampEval.ANGLE_MAX, 0.1).map((angle) =>
      RampEval.outcomeFor(angle, level.ramp_data)
    );
  }
};

test('campaign has 25 missions in blocks of five', () => {
  assert.equal(LEVELS.length, 25);
  const blocks = ['physics', 'quiz', 'shadow', 'mirror', 'ramp'];
  LEVELS.forEach((level, i) => {
    assert.equal(level.level_type || 'physics', blocks[Math.floor(i / 5)], `mission ${i + 1}`);
  });
});

LEVELS.forEach((level, i) => {
  const type = level.level_type || 'physics';
  const name = `mission ${i + 1} (${type}) is solvable`;

  if (type === 'quiz') {
    test(name, () => {
      const q = level.quiz_data;
      assert.equal(q.options.length, 4);
      assert.ok(q.options.includes(q.correct_option));
      assert.equal(new Set(q.options).size, 4, 'options are distinct');
      assert.ok(level.feedback && level.feedback.success && level.feedback.wrong);
    });
    return;
  }

  test(name, () => {
    const outcomes = sweeps[type](level);
    const seen = new Set(outcomes);
    assert.ok(seen.has('success'), `no input wins mission ${i + 1}`);
    const misses = [...seen].filter((o) => o !== 'success');
    assert.ok(misses.length >= 2, `mission ${i + 1} only misses one way: ${misses.join(', ')}`);
    // Every verdict the sweep produced has feedback text for the radio banner.
    seen.forEach((outcome) => {
      assert.ok(level.feedback && level.feedback[outcome], `mission ${i + 1} has no feedback for "${outcome}"`);
    });
  });
});
