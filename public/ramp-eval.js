/**
 * Single source of truth for the inclined-ramp missions (levels 21-25).
 *
 * The model is the school energy diagram: a cart is released from rest at the
 * TOP of a ramp of height H. Climbing down the ramp costs friction on the ramp
 * surface (mu_ramp) proportional to the contact length (H / sinθ), and the
 * stopping run on the flat costs its own ground friction (mu_ground):
 *
 *     runOut(θ) = (H / mu_ground) * (1 − mu_ramp / tanθ)
 *
 * — zero below the critical angle θ_c = atan(mu_ramp) where the cart cannot
 * even start (static friction wins: 'too_shallow'), growing with θ toward the
 * no-ramp-friction ceiling H / mu_ground. Tilt past the ceiling makes the
 * cart BOTTOM earlier than the pad: 'too_long'. θ is clamped into
 * [RAMP_ANGLE_MIN, RAMP_ANGLE_MAX]; a flat ramp (θ=0) never moves.
 *
 * As before, browser animation and the co-op verdict share this module, so
 * the on-screen run and the "success" call can never disagree.
 *
 * UMD: loaded as a plain <script> in the browser (window.RampEval) and
 * require()d by server.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RampEval = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Mirror constants of ramp.js; ramp.js cross-checks these in its
  // constructor (fail-loudly contract with the other engines).
  var CANVAS_W = 880;
  var CANVAS_H = 380;
  var GROUND_Y = 290;
  var RAMP_BASE_DEFAULT = 380;   // default x of the ramp foot (the ruler's zero)
  var RAMP_HEIGHT_DEFAULT = 150; // default height of the ramp top (px)
  var TARGET_WIDTH_DEFAULT = 64; // default success band (px)
  var ANGLE_MIN = 8;             // lowest useful tilt (degrees)
  var ANGLE_MAX = 58;            // steepest allowed tilt (degrees)

  function clampNumber(v) {
    return Math.min(1e6, Math.max(-1e6, Number(v) || 0));
  }

  /** Clamp a cart tilt into the playable range. */
  function clampAngle(angleDeg) {
    return Math.min(ANGLE_MAX, Math.max(ANGLE_MIN, clampNumber(angleDeg)));
  }

  /**
   * Horizontal stopping run on the flat, in px, for a cart released at the
   * ramp TOP at incline θ. `data` supplies {ramp_height, mu_ramp, mu_ground}.
   * Returns 0 when the cart never starts (θ below the critical angle).
   */
  function runOut(angleDeg, data) {
    var d = data || {};
    var H = clampNumber(d.ramp_height) || RAMP_HEIGHT_DEFAULT;
    var muRamp = clampNumber(d.mu_ramp);
    var muGround = clampNumber(d.mu_ground);
    if (muGround <= 0) return Infinity; // frictionless ground: never stops (guard)
    var theta = clampAngle(angleDeg) * Math.PI / 180;
    var term = 1 - muRamp / Math.tan(theta);
    if (term <= 0) return 0; // static friction wins: cart stays on the ramp
    return (H / muGround) * term;
  }

  /** Ground position of the cart's nose after the run (falls WEST → EAST). */
  function runTip(angleDeg, data) {
    var baseX = clampNumber((data && data.ramp_base_x)) || RAMP_BASE_DEFAULT;
    return baseX + runOut(angleDeg, data);
  }

  /**
   * 'too_shallow' | 'too_short' | 'success' | 'too_long' for one attempted
   * tilt. Below the critical angle the cart never leaves the ramp.
   */
  function outcomeFor(angleDeg, data) {
    var d = data || {};
    var run = runOut(angleDeg, d);
    var baseX = clampNumber(d.ramp_base_x) || RAMP_BASE_DEFAULT;
    var targetX = baseX + clampNumber(d.distance);
    var half = (clampNumber(d.target_width) || TARGET_WIDTH_DEFAULT) / 2;

    if (run <= 0) return 'too_shallow';
    var tip = baseX + run;
    var off = tip - targetX; // > 0 = past the pad, < 0 = short of it
    if (off < -half) return 'too_short';
    if (off > half) return 'too_long';
    return 'success';
  }

  /** 'short' | 'inside' | 'long' for the live zone colouring in the HUD. */
  function zoneFor(angleDeg, data) {
    var d = data || {};
    var run = runOut(angleDeg, d);
    if (run <= 0) return 'short';
    var baseX = clampNumber(d.ramp_base_x) || RAMP_BASE_DEFAULT;
    var targetX = baseX + clampNumber(d.distance);
    var half = (clampNumber(d.target_width) || TARGET_WIDTH_DEFAULT) / 2;
    var off = (baseX + run) - targetX;
    if (off < -half) return 'short';
    if (off > half) return 'long';
    return 'inside';
  }

  /**
   * The drawn ramp keeps the TRUE angle. At true scale the top sits at
   * topX = baseX − H / tanθ, which for the campaign's heights (≈150 px) runs
   * 500–1300 px WEST of the foot at the flattest playable tilts — off the
   * 880 px canvas. So the whole triangle shrinks uniformly (run and height
   * together) just enough to fit the room west of the foot: a gentle slope
   * draws as a long low wedge, a steep one as a short tall wedge, and the
   * plank's slope always matches the angle chip. The pad, the ruler and the
   * park tick stay at true scale. Renderer and drag control share this one
   * mapping.
   */
  var KNOB_MARGIN_WEST = 30; // px of canvas the knob always keeps on its west

  function knobRoom(baseX) {
    return Math.max(24, clampNumber(baseX) - KNOB_MARGIN_WEST);
  }

  /** Drawn ramp top {x, y} at θ, plus the diagram's uniform scale. */
  function diagramTop(angleDeg, data) {
    var d = data || {};
    var baseX = d.ramp_base_x != null ? clampNumber(d.ramp_base_x) : RAMP_BASE_DEFAULT;
    var H = clampNumber(d.ramp_height) || RAMP_HEIGHT_DEFAULT;
    var theta = clampAngle(angleDeg) * Math.PI / 180;
    var run = H / Math.tan(theta);
    var scale = Math.min(1, knobRoom(baseX) / run);
    return { x: baseX - run * scale, y: GROUND_Y - H * scale, scale: scale };
  }

  /**
   * Pointer position → ramp tilt: the board is a lever hinged at the foot, so
   * it points at the pointer — low and far WEST flattens it, high or near the
   * foot steepens it. Grabbing the knob at the drawn top takes exactly the
   * tilt it is drawn at. Pure UX glue (the verdict never reads it).
   */
  function pointerToAngle(pointerX, pointerY, baseX) {
    var dx = clampNumber(baseX) - clampNumber(pointerX); // knob WEST of the foot
    var dy = GROUND_Y - clampNumber(pointerY);           // knob above the floor
    if (dx <= 0) return ANGLE_MAX;                       // at/past the foot: full tilt
    return clampAngle(Math.atan2(Math.max(0, dy), dx) * 180 / Math.PI);
  }

  return {
    CANVAS_W: CANVAS_W,
    CANVAS_H: CANVAS_H,
    GROUND_Y: GROUND_Y,
    RAMP_BASE_DEFAULT: RAMP_BASE_DEFAULT,
    RAMP_HEIGHT_DEFAULT: RAMP_HEIGHT_DEFAULT,
    TARGET_WIDTH_DEFAULT: TARGET_WIDTH_DEFAULT,
    ANGLE_MIN: ANGLE_MIN,
    ANGLE_MAX: ANGLE_MAX,
    clampAngle: clampAngle,
    runOut: runOut,
    runTip: runTip,
    outcomeFor: outcomeFor,
    zoneFor: zoneFor,
    diagramTop: diagramTop,
    pointerToAngle: pointerToAngle
  };
});
