/**
 * Single source of truth for the sun & shadow missions (levels 11-13).
 *
 * The verdict for a sun position (does the shadow tip actually land on the
 * target pad?) is decided here, so the browser animation and the co-op
 * server's judgement can never disagree — the same contract physics.js keeps
 * with physics-eval.js.
 *
 * The model is the school diagram: light travels in straight lines, and the
 * sun is far away (parallel rays), so the shadow of a vertical pole has
 *
 *     length  L = poleHeight * |sunX - poleX| / (groundY - sunY)
 *
 * and falls on the side OPPOSITE the sun. `groundY - sunY` is the sun's height
 * above the ground, so a low sun (big canvas y) casts a long shadow and the
 * noon sun casts almost none.
 *
 * UMD: loaded as a plain <script> in the browser (window.ShadowEval) and
 * require()d by server.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShadowEval = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // These mirror the engine constants in shadow.js (SHADOW_GROUND_Y, ...).
  // shadow.js asserts they agree at construction time.
  var GROUND_Y = 290;
  var POLE_HEIGHT = 84;        // default pole height, px
  var POLE_X = 400;            // default pole base x, px
  var TARGET_WIDTH = 64;       // default success band, px (overall width)
  var SKY_TOP = 40;            // highest sun centre, px from canvas top
  var SKY_BOTTOM = 260;        // lowest sun centre (hands stay above the ground)

  /** Elevation of the sun above the horizon in degrees (0 = horizon, 90 = zenith). */
  function elevationDeg(sunX, sunY, poleX) {
    var dx = Math.abs(clampNumber(sunX) - poleX);
    var dy = GROUND_Y - clampNumber(sunY);
    if (dy <= 0) return 0;
    if (dx < 0.0001) return 90;
    return Math.atan2(dy, dx) * 180 / Math.PI;
  }

  /** Pixel length of the pole's shadow on the ground for that sun position. */
  function shadowLength(sunX, sunY, poleX, poleHeight) {
    var dy = GROUND_Y - clampNumber(sunY);
    var dx = Math.abs(clampNumber(sunX) - poleX);
    if (dy <= 0) return 1e5;    // sun on the horizon: effectively infinite
    if (dx < 0.0001) return 0;  // sun straight above the pole: no shadow
    var h = poleHeight || POLE_HEIGHT;
    return h * dx / dy;
  }

  /**
   * Where the shadow tip lands. `side` is the sun's side (-1 left of the pole,
   * +1 right, 0 straight above); the shadow always points the other way.
   */
  function shadowTip(sunX, sunY, poleX, poleHeight) {
    var len = shadowLength(sunX, sunY, poleX, poleHeight);
    var side = Math.sign(clampNumber(sunX) - poleX);
    return { tipX: poleX - side * len, side: side, length: len };
  }

  /**
   * 'wrong_side' | 'too_short' | 'success' | 'too_long' for one attempted sun.
   * Wrong side is judged first (the shadow must fall toward the target), then
   * the tip must land inside the target band.
   */
  function outcomeFor(sunX, sunY, poleX, poleHeight, targetX, targetWidth) {
    var tip = shadowTip(sunX, sunY, poleX, poleHeight);
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var toTarget = (Math.sign(targetX - poleX) || 1); // +1 flag on the right, -1 left

    // A real shadow (longer than ~2px) on the far side of the pole = aimed away.
    if (tip.length > 2 && (tip.tipX - poleX) * toTarget < 0) return 'wrong_side';

    var off = (tip.tipX - targetX) * toTarget; // > 0 = beyond the flag, < 0 = short of it
    if (off < -half) return 'too_short';
    if (off > half) return 'too_long';
    return 'success';
  }

  /** 'short' | 'inside' | 'long' for the live zone colouring in the HUD. */
  function zoneFor(sunX, sunY, poleX, poleHeight, targetX, targetWidth) {
    var tip = shadowTip(sunX, sunY, poleX, poleHeight);
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var toTarget = (Math.sign(targetX - poleX) || 1);

    if (tip.length > 2 && (tip.tipX - poleX) * toTarget < 0) return 'short';
    var off = (tip.tipX - targetX) * toTarget;
    if (off < -half) return 'short';
    if (off > half) return 'long';
    return 'inside';
  }

  /**
   * Keep the sun inside the playable sky. The renderer/eval share this clamp so
   * a submitted position outside the sky can never produce a verdict the
   * player could not have chosen on screen.
   */
  function clampSun(x, y) {
    return {
      x: Math.min(854, Math.max(26, clampNumber(x))),
      // The sun may hang below the pole top: with parallel rays the shadow
      // geometry stays valid anywhere above the ground line.
      y: Math.min(SKY_BOTTOM, Math.max(SKY_TOP, clampNumber(y)))
    };
  }

  function clampNumber(v) {
    return Math.min(1e6, Math.max(-1e6, Number(v) || 0));
  }

  return {
    GROUND_Y: GROUND_Y,
    POLE_HEIGHT: POLE_HEIGHT,
    POLE_X: POLE_X,
    TARGET_WIDTH: TARGET_WIDTH,
    SKY_TOP: SKY_TOP,
    SKY_BOTTOM: SKY_BOTTOM,
    elevationDeg: elevationDeg,
    shadowLength: shadowLength,
    shadowTip: shadowTip,
    outcomeFor: outcomeFor,
    zoneFor: zoneFor,
    clampSun: clampSun
  };
});
