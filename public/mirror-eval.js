/**
 * Single source of truth for the light & mirror missions (levels 16-20).
 *
 * The verdict for a mirror angle (does the reflected beam actually land on
 * the receiver pad?) is decided here, so the browser animation and the co-op
 * server's judgement can never disagree — the same contract the force and
 * shadow verdicts keep, and the co-op rule stays intact: the Guide reads the
 * pad's coordinates from the brief, the Operator only tilts the mirror.
 *
 * The model is the school diagram: light travels in straight lines and bounces
 * off a flat mirror with the law of reflection. With a horizontal incoming
 * beam and a mirror strip tilted α degrees from the horizontal, the reflected
 * ray leaves the pivot at 2α:
 *
 *     outgoing = (cos 2α, sin 2α)
 *
 * so tilting the mirror's east end down by α bends the beam down by 2α, and it
 * hits the ground footprint
 *
 *     tipX = pivotX + (groundY - pivotY) * cot(2α)
 *
 * A steep tilt (>45°) throws the beam past vertical, so it lands WEST of the
 * mirror — the mirror twin of the shadow's "shadow falls opposite the light".
 * A tilt that aims the beam up or straight out never reaches the ground —
 * physically, at α ≤ 0 the beam meets the mirror's back (the silvered glass
 * faces down toward the laser only for α > 0), which mirror.js draws as the
 * light stopping on the backing.
 *
 * UMD: loaded as a plain <script> in the browser (window.MirrorEval) and
 * require()d by server.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MirrorEval = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // These mirror the engine constants in mirror.js (MIRROR_GROUND_Y, ...).
  // mirror.js asserts they agree at construction time.
  var GROUND_Y = 290;
  var CANVAS_W = 880;
  var CANVAS_H = 380;
  var EMITTER_X = 70;          // default beam source x, px
  var EMITTER_Y = 210;         // default beam source y, px
  var PIVOT_X = 320;           // default mirror centre x, px
  var PIVOT_Y = 200;           // default mirror centre y, px
  var MIRROR_LENGTH = 46;      // default strip length, px
  var TARGET_WIDTH = 64;       // default success band, px
  var ANGLE_LIMIT = 84;        // strip tilt clamp, degrees

  /**
   * dotted... Convert the mirror strip angle to the outgoing beam angle in
   * radians. α is the strip tilt from the horizontal, 0 = flat mirror.
   */
  function outgoingAngleRad(angleDeg) {
    return 2 * (clampNumber(angleDeg) * Math.PI / 180);
  }

  /** Clamp a strip tilt into the playable range (both sides, ±ANGLE_LIMIT). */
  function clampAngle(angleDeg) {
    return Math.min(ANGLE_LIMIT, Math.max(-ANGLE_LIMIT, clampNumber(angleDeg)));
  }

  /**
   * Where the reflected beam meets the ground.
   * `landed: false` means the beam left the stage upward (or flat) and can
   * never reach the pad — the mirror equivalent of a shadow pointing away.
   */
  function beamTip(pivotX, pivotY, angleDeg) {
    var rad = outgoingAngleRad(angleDeg);
    var dx = Math.cos(rad);
    var dy = Math.sin(rad);
    if (dy <= 0.0001) return { landed: false, tipX: Math.round(clampNumber(pivotX)) };

    var pX = clampNumber(pivotX);
    var pY = clampNumber(pivotY);
    var t = (GROUND_Y - pY) / dy;
    return { landed: true, tipX: pX + dx * t };
  }

  /** Ground distance from the mirror pivot to the landing point, px. */
  function beamReach(pivotX, pivotY, angleDeg) {
    var tip = beamTip(pivotX, pivotY, angleDeg);
    return Math.abs(tip.tipX - clampNumber(pivotX));
  }

  /**
   * 'wrong_side' | 'too_short' | 'success' | 'too_long' for one attempted tilt.
   * Off-stage or backward beams are 'wrong_side'; then the landing point must
   * sit inside the receiver band.
   */
  function outcomeFor(angleDeg, pivotX, pivotY, targetX, targetWidth) {
    var tip = beamTip(pivotX, pivotY, angleDeg);
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var pX = clampNumber(pivotX);
    var toTarget = (Math.sign(targetX - pX) || 1); // +1 pad on the right, -1 left

    if (!tip.landed) return 'wrong_side';
    if ((tip.tipX - pX) * toTarget < 0) return 'wrong_side'; // landed behind

    var off = (tip.tipX - targetX) * toTarget; // > 0 = past the pad, < 0 = short
    if (off < -half) return 'too_short';
    if (off > half) return 'too_long';
    return 'success';
  }

  /** 'short' | 'inside' | 'long' for the live zone colouring in the HUD. */
  function zoneFor(angleDeg, pivotX, pivotY, targetX, targetWidth) {
    var tip = beamTip(pivotX, pivotY, angleDeg);
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var pX = clampNumber(pivotX);
    var toTarget = (Math.sign(targetX - pX) || 1);

    if (!tip.landed || (tip.tipX - pX) * toTarget < 0) return 'short';
    var off = (tip.tipX - targetX) * toTarget;
    if (off < -half) return 'short';
    if (off > half) return 'long';
    return 'inside';
  }

  /**
   * Pointer position -> strip tilt. The free (east) end of the strip chases
   * the cursor: cursor height sets the tilt, horizontal distance only refines
   * it. Pure UX glue, but shared by client+server-side paths so the drag feels
   * exactly like what gets judged.
   */
  function pointerToAngle(pointerX, pointerY, pivotX, pivotY) {
    var dx = Math.abs(clampNumber(pointerX) - clampNumber(pivotX));
    var dy = clampNumber(pointerY) - clampNumber(pivotY);
    if (dx < 40) dx = 40;
    var tilt = Math.atan2(Math.abs(dy), dx) * 180 / Math.PI * Math.sign(dy || 1);
    return clampAngle(tilt);
  }

  function clampNumber(v) {
    return Math.min(1e6, Math.max(-1e6, Number(v) || 0));
  }

  return {
    GROUND_Y: GROUND_Y,
    CANVAS_W: CANVAS_W,
    CANVAS_H: CANVAS_H,
    EMITTER_X: EMITTER_X,
    EMITTER_Y: EMITTER_Y,
    PIVOT_X: PIVOT_X,
    PIVOT_Y: PIVOT_Y,
    MIRROR_LENGTH: MIRROR_LENGTH,
    TARGET_WIDTH: TARGET_WIDTH,
    ANGLE_LIMIT: ANGLE_LIMIT,
    outgoingAngleRad: outgoingAngleRad,
    clampAngle: clampAngle,
    beamTip: beamTip,
    beamReach: beamReach,
    outcomeFor: outcomeFor,
    zoneFor: zoneFor,
    pointerToAngle: pointerToAngle
  };
});
