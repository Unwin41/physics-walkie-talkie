/**
 * Single source of truth for the crate's sliding physics.
 *
 * The verdict (did the crate actually land on the target pad?) used to be
 * decided from the FORCE tolerance alone while the animation was driven by a
 * separate calibration in physics.js. On low-friction surfaces a tiny force
 * error becomes a huge distance error, so the modal said "success" while the
 * crate sat hundreds of pixels past the flag. Both sides now run this same
 * math, so the verdict can never disagree with what the player sees.
 *
 * UMD: loaded as a plain <script> in the browser (window.PhysicsEval) and
 * require()d by server.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhysicsEval = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // These mirror the engine constants in physics.js (state.crate.mass,
  // pushDuration, getFrictionForce, state.crate.width, state.target.width).
  // physics.js asserts they agree at construction time.
  var MASS = 10;
  var PUSH_TIME = 0.75;
  var FRICTION_SCALE = 28.0; // friction force = mu * 28
  var CRATE_WIDTH = 74;
  var TARGET_WIDTH = 86;

  function frictionForce(mu) {
    return mu * FRICTION_SCALE;
  }

  /**
   * Physical sliding distance, in pre-calibration units, for a constant push
   * F applied for PUSH_TIME and then friction-only coasting to a stop.
   * Returns 0 when the push cannot overcome friction (crate never moves).
   *
   * floorA1 mirrors launchSimulation's Math.max(0.01, ...) on the target
   * acceleration so the calibration scale is reproduced exactly.
   */
  function travelUnits(F, Ff, floorA1) {
    if (!(F > Ff)) return 0;
    var a1 = (F - Ff) / MASS;
    if (floorA1) a1 = Math.max(0.01, a1);
    var v1 = a1 * PUSH_TIME;
    var x1 = 0.5 * a1 * PUSH_TIME * PUSH_TIME;
    var a2 = Math.max(0.01, Ff / MASS);
    var x2 = (v1 * v1) / (2 * a2);
    return x1 + x2;
  }

  /**
   * Pixel-per-newton factor that makes the target force stop the crate on the
   * flag. `aimDist` is the distance the crate's LEFT edge must travel so that
   * its centre lands on the flag (targetDist - half the crate width).
   */
  function scaleFor(mu, targetF, aimDist) {
    var total = travelUnits(targetF, frictionForce(mu), true);
    return aimDist / Math.max(0.01, total);
  }

  /**
   * Pixel offset of the crate's CENTRE from the target centre once it stops.
   * 0 = perfectly centred on the flag; negative = fell short; positive =
   * overshot.
   */
  function landingOffset(mu, appliedF, targetF, targetDist, targetWidth) {
    var Ff = frictionForce(mu);
    var aim = Math.max(1, targetDist - CRATE_WIDTH / 2);
    var scale = scaleFor(mu, targetF, aim);
    var travelled = travelUnits(appliedF, Ff, false) * scale;
    return travelled + CRATE_WIDTH / 2 - targetDist;
  }

  /** 'too_low' | 'too_high' | 'success' from the predicted landing position. */
  function outcomeFor(mu, appliedF, targetF, targetDist, targetWidth) {
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var off = landingOffset(mu, appliedF, targetF, targetDist, targetWidth);
    if (off < -half) return 'too_low';
    if (off > half) return 'too_high';
    return 'success';
  }

  /** 'under' | 'target' | 'over' for the force-zone colouring in the UI. */
  function zoneFor(mu, appliedF, targetF, targetDist, targetWidth) {
    var half = (targetWidth || TARGET_WIDTH) / 2;
    var off = landingOffset(mu, appliedF, targetF, targetDist, targetWidth);
    if (off < -half) return 'under';
    if (off > half) return 'over';
    return 'target';
  }

  /**
   * The force window that really lands on the pad, {min, max} in newtons,
   * rounded inward to 0.1 N so every printed value is a hit. The levels'
   * `tolerance` field predates the landing verdict and is far looser on ice
   * (level 1 says ±1.5 N, yet 6.5 N already overshoots), so reports print
   * this instead. Travel grows monotonically with force, so bisect each edge.
   */
  function successRange(mu, targetF, targetDist, targetWidth) {
    var half = (targetWidth || TARGET_WIDTH) / 2;
    function forceAtOffset(goal) {
      var lo = frictionForce(mu);
      var hi = Math.max(targetF * 4, lo + 100);
      for (var i = 0; i < 60; i++) {
        var mid = (lo + hi) / 2;
        if (landingOffset(mu, mid, targetF, targetDist, targetWidth) < goal) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    }
    return {
      min: Math.ceil(forceAtOffset(-half) * 10 - 1e-9) / 10,
      max: Math.floor(forceAtOffset(half) * 10 + 1e-9) / 10
    };
  }

  return {
    MASS: MASS,
    PUSH_TIME: PUSH_TIME,
    FRICTION_SCALE: FRICTION_SCALE,
    CRATE_WIDTH: CRATE_WIDTH,
    TARGET_WIDTH: TARGET_WIDTH,
    frictionForce: frictionForce,
    travelUnits: travelUnits,
    scaleFor: scaleFor,
    landingOffset: landingOffset,
    outcomeFor: outcomeFor,
    zoneFor: zoneFor,
    successRange: successRange
  };
});
