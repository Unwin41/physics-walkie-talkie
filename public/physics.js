/**
 * Physics engine for the operator's crate (force) stage, plus the 30 FPS
 * telemetry the Guide watches on the surveillance feed.
 *
 * The crate simulation, pointer input and the render loop live here; every
 * draw method comes from PhysicsRenderer (physics-render.js, loaded first),
 * and canvases, HiDPI, telemetry throttling and teardown from CanvasEngine
 * (lab-engine.js).
 */

const TELEMETRY_KEYS = [
  'x', 'vx', 'appliedForce', 'squashX', 'squashY', 'surfaceType',
  'targetX', 'dragHandleX', 'dragHandleY', 'isSimulating', 'simFinished'
];

// Reading offsetParent forces layout, so visibility is re-checked ~4x/s.
const PHYSICS_VISIBILITY_CHECK_MS = 250;

// Stage shake classes from components.css and how long each animation runs.
const SHAKE_HARD_MS = 600; // crate hit the hazard wall / overshot the pad
const SHAKE_SOFT_MS = 450; // crate came to rest on the pad

function shakePhysicsStage(className, ms) {
  const container = document.getElementById('physics-container');
  if (!container) return;
  container.classList.add(className);
  setTimeout(() => container.classList.remove(className), ms);
}

class PhysicsSimulation extends PhysicsRenderer {
  constructor(canvasId, miniCanvasId = null) {
    super(canvasId, miniCanvasId);

    this.state = {
      crate: { x: 100, y: 215, width: 74, height: 74, vx: 0, mass: 10, squashX: 1, squashY: 1 },
      surface: { type: 'ice', frictionCoeff: 0.05, unit: 'N' },
      target: { x: 460, width: 86 },
      appliedForce: 0,
      targetForce: 6,
      tolerance: 1.5,
      isDragging: false,
      isSimulating: false,
      simFinished: false,
      outcome: null
    };

    this.startX = 100;
    this.groundY = 290;
    this.pushTimer = 0;
    this.pushDuration = 0.75;

    // The verdict (server.js) and this engine's calibration both run
    // physics-eval.js. If these constants drift from the module's, the modal
    // would disagree with the animation, so fail loudly instead of diverging.
    CanvasEngine.assertEvalSync(window.PhysicsEval, 'physics-eval.js', {
      MASS: this.state.crate.mass,
      PUSH_TIME: this.pushDuration,
      CRATE_WIDTH: this.state.crate.width,
      TARGET_WIDTH: this.state.target.width
    });
    this.calibratedScale = 1;
    this.pulseTimer = 0;

    // Camera zoom-in on success
    this.cameraZoom = 1;
    this.cameraZoomTarget = 1;

    // Ghost of the crate position received over the network (for LERP smoothing)
    this.netCrateX = this.startX;

    this.dragHandle = {
      x: this.state.crate.x + this.state.crate.width,
      y: this.groundY - this.state.crate.height / 2,
      radius: 14
    };

    this.loadTextures();

    this.dustParticles = [];
    this.trailPoints = []; // Motion blur trail
    this.ghostVector = null;      // Operator intent preview on Guide feed
    this.miniTrail = [];          // Motion trail on mini surveillance feed

    this.initListeners();
    this.startLoop();
  }

  // Completely unbind listeners + stop the render loop (role-swap teardown)
  destroy() {
    super.destroy();
    if (typeof this.teardownAudio === 'function') this.teardownAudio();
  }

  setLevelData(operatorData) {
    this.state.surface.type = operatorData.surface_type || 'ice';
    this.state.surface.frictionCoeff = operatorData.friction_coefficient || 0.05;
    this.state.surface.unit = operatorData.unit || 'N';
    const distance = operatorData.distance || 360;
    this.state.target.x = this.startX + distance;
    this.resetCrate();
  }

  resetCrate() {
    this.state.crate.x = this.startX;
    this.state.crate.vx = 0;
    // The dial display is zeroed alongside the position; without this the arrow
    // stayed drawn and APPLY FORCE submitted the old value.
    this.state.appliedForce = 0;
    this.state.crate.squashX = 1;
    this.state.crate.squashY = 1;
    this.state.isSimulating = false;
    this.state.simFinished = false;
    this.state.outcome = null;
    this.pushTimer = 0;
    this.dustParticles = [];
    this.trailPoints = [];
    this.miniTrail = [];
    this.ghostVector = null;
    this.netCrateX = this.startX;
    this.hasRemoteTelemetry = false;
    this.cameraZoom = 1;
    this.cameraZoomTarget = 1;
    this.updateDragHandle();
    this.emitTelemetry(true);
  }

  setAppliedForce(newForce) {
    this.state.appliedForce = Math.max(0, Math.min(FORCE_MAX_N, newForce));
    this.pulseTimer = 1.0;
    this.updateDragHandle();
    this.emitTelemetry();
  }

  updateDragHandle() {
    const arrowLen = this.state.appliedForce * FORCE_ARROW_PX_PER_N;
    this.dragHandle.x = this.state.crate.x + this.state.crate.width + arrowLen;
    this.dragHandle.y = this.groundY - this.state.crate.height / 2;

    if (this.state.appliedForce > 0) {
      const stretch = (this.state.appliedForce / FORCE_MAX_N) * 0.16;
      this.state.crate.squashX = 1 + stretch;
      this.state.crate.squashY = 1 - stretch * 0.6;
    } else {
      this.state.crate.squashX = 1;
      this.state.crate.squashY = 1;
    }
  }

  initListeners() {
    if (!this.canvas) return;

    const onStart = (e) => {
      if (this.state.isSimulating || !this.isAuthority) return;
      const pos = this.pointerPos(e);
      const slop = this.hitSlop();
      const dx = pos.x - this.dragHandle.x;
      const dy = pos.y - this.dragHandle.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const crateX = this.state.crate.x;
      const nearVector = (pos.x >= crateX && pos.x <= this.dragHandle.x + 24 * slop && Math.abs(pos.y - this.dragHandle.y) < 36 * slop);
      if (dist < 28 * slop || nearVector) {
        this.state.isDragging = true;
        this.canvas.style.cursor = 'grabbing';
        // A live drag must not pan the page on a touch screen
        if (e.cancelable) e.preventDefault();
      }
    };

    const onMove = (e) => {
      if (!this.state.isDragging || this.state.isSimulating || !this.isAuthority) return;
      if (e.cancelable) e.preventDefault();
      const pos = this.pointerPos(e);
      const originX = this.state.crate.x + this.state.crate.width;
      const rawForce = (pos.x - originX) / FORCE_ARROW_PX_PER_N;
      // Half-newton steps.
      this.setAppliedForce(Math.max(0, Math.min(FORCE_MAX_N, Math.round(rawForce * 2) / 2)));
      window.dispatchEvent(new CustomEvent('physicsForceChange', { detail: { force: this.state.appliedForce } }));
    };

    const onEnd = () => {
      if (this.state.isDragging) {
        this.state.isDragging = false;
        this.canvas.style.cursor = 'crosshair';
      }
    };

    this.listen(this.canvas, 'mousedown', onStart);
    this.listen(window, 'mousemove', onMove);
    this.listen(window, 'mouseup', onEnd);
    this.listen(this.canvas, 'touchstart', onStart, { passive: false });
    this.listen(window, 'touchmove', onMove, { passive: false });
    this.listen(window, 'touchend', onEnd);
    // A cancelled touch must end the drag too, or the next touch anywhere on
    // the page would keep dialling the force.
    this.listen(window, 'touchcancel', onEnd);
  }

  getFrictionForce() {
    const mu = this.state.surface.frictionCoeff;
    // Shared constant so the server verdict and this engine can never disagree
    return mu * (window.PhysicsEval ? window.PhysicsEval.FRICTION_SCALE : 28.0);
  }

  /** Predicted pixel offset of the crate centre from the flag for a force. */
  landingOffsetFor(force) {
    if (!window.PhysicsEval) return 0;
    return window.PhysicsEval.landingOffset(
      this.state.surface.frictionCoeff,
      force,
      this.state.targetForce,
      this.state.target.x - this.startX,
      this.state.target.width
    );
  }

  /** 'under' | 'target' | 'over' — same rule the server uses for the verdict. */
  zoneForForce(force) {
    if (!window.PhysicsEval) return 'target';
    return window.PhysicsEval.zoneFor(
      this.state.surface.frictionCoeff,
      force,
      this.state.targetForce,
      this.state.target.x - this.startX,
      this.state.target.width
    );
  }

  launchSimulation(evaluationData) {
    if (this.state.isSimulating) return;
    this.state.isSimulating = true;
    this.state.simFinished = false;
    this.state.outcome = evaluationData.outcome;
    this.state.targetForce = evaluationData.targetForce || this.state.targetForce;
    this.state.tolerance = evaluationData.tolerance || this.state.tolerance;
    this.cameraZoom = 1;
    this.cameraZoomTarget = 1;

    this.pushTimer = 0;
    this.state.crate.vx = 0;
    this.trailPoints = [];

    const targetDist = this.state.target.x - this.startX;
    const targetF = this.state.targetForce;
    // Calibrate so the crate's CENTRE stops on the flag when the exact target
    // force is applied. crate.x is the LEFT edge, so back off by half the
    // crate width; without this the crate always rested 37px past the flag and
    // only a narrow slice of it actually sat on the pad.
    // Keep the calibration floors tiny so they exactly mirror runtime
    // deceleration (a 0.1 floor here made low-friction levels overshoot badly).
    const aimDist = Math.max(1, targetDist - this.state.crate.width / 2);
    this.calibratedScale = window.PhysicsEval
      ? window.PhysicsEval.scaleFor(this.state.surface.frictionCoeff, targetF, aimDist)
      : (function () {
          const F_f = this.getFrictionForce();
          const m = this.state.crate.mass;
          const a1 = Math.max(0.01, (targetF - F_f) / m);
          const v1 = a1 * this.pushDuration;
          const x1 = 0.5 * a1 * (this.pushDuration * this.pushDuration);
          const a2 = Math.max(0.01, F_f / m);
          return aimDist / Math.max(0.01, x1 + (v1 * v1) / (2 * a2));
        }).call(this);

    this.state.crate.squashX = 0.86;
    this.state.crate.squashY = 1.18;
  }

  updatePhysics(dt) {
    this.globalTime += dt;

    // Audio hooks: friction loop + target snap (delegated to app.js when present)
    if (typeof this.onFrameAudio === 'function') this.onFrameAudio();

    this.decayPulse(dt);
    this.fadeEffects(dt);

    if (!this.state.isSimulating) return;

    const crate = this.state.crate;
    const maxX = this.logicalSize.w - crate.width - HAZARD_WALL_INSET;

    this.stepCrate(dt);
    this.spawnMotionEffects();

    if (crate.x >= maxX) {
      crate.x = maxX;
      crate.vx = 0;
      shakePhysicsStage('screen-shake', SHAKE_HARD_MS);
    }

    if (this.pushTimer > this.pushDuration && crate.vx <= 0.02) this.finishRun();

    this.updateDragHandle();
    this.emitTelemetry();
  }

  decayPulse(dt) {
    if (this.pulseTimer > 0) {
      this.pulseTimer = Math.max(0, this.pulseTimer - dt * 2.5);
    }
  }

  // Dust puffs drift and fade; trail ghosts fade out.
  fadeEffects(dt) {
    for (let i = this.dustParticles.length - 1; i >= 0; i--) {
      const p = this.dustParticles[i];
      p.x += p.vx; p.y += p.vy;
      p.radius += 0.08; p.alpha -= 0.028;
      if (p.alpha <= 0) this.dustParticles.splice(i, 1);
    }

    for (let i = this.trailPoints.length - 1; i >= 0; i--) {
      this.trailPoints[i].alpha -= dt * 3.5;
      if (this.trailPoints[i].alpha <= 0) this.trailPoints.splice(i, 1);
    }
  }

  // One step of the run: the push phase (force minus friction) for
  // pushDuration, then friction-only coasting until the crate stops.
  stepCrate(dt) {
    const crate = this.state.crate;
    const m = crate.mass;
    const F_f = this.getFrictionForce();

    crate.squashX += (1 - crate.squashX) * (dt * 12);
    crate.squashY += (1 - crate.squashY) * (dt * 12);

    this.pushTimer += dt;

    if (this.pushTimer <= this.pushDuration) {
      const F_applied = this.state.appliedForce;
      if (F_applied <= F_f) {
        crate.vx = 0;
        crate.squashX = 1 + Math.sin(this.pushTimer * 30) * 0.04;
      } else {
        const F_net = F_applied - F_f;
        const a = F_net / m;
        crate.vx += a * dt;
        crate.x += crate.vx * dt * this.calibratedScale;
      }
    } else {
      const a = -F_f / m;
      crate.vx += a * dt;
      if (crate.vx > 0) {
        crate.x += crate.vx * dt * this.calibratedScale;
      } else {
        crate.vx = 0;
      }
    }
  }

  spawnMotionEffects() {
    const crate = this.state.crate;
    // Add trail point when moving (calibrated velocities are sub-pixel per step,
    // so the threshold must be far below 0.5 or the trail never renders)
    if (crate.vx > 0.05) {
      this.trailPoints.push({
        x: crate.x + crate.width * 0.5,
        y: this.groundY - crate.height * 0.5,
        w: crate.width * crate.squashX,
        h: crate.height * crate.squashY,
        alpha: 0.55
      });
      if (this.trailPoints.length > 18) this.trailPoints.shift();
    }

    if (crate.vx > 0.3 && (this.state.surface.type === 'sand' || this.state.surface.type === 'wood')) {
      const isSand = this.state.surface.type === 'sand';
      this.dustParticles.push({
        x: crate.x + Math.random() * 8,
        y: this.groundY - 2 + Math.random() * 3,
        vx: -0.8 - Math.random() * 1.8,
        vy: -0.3 - Math.random() * 0.9,
        radius: isSand ? 2.5 + Math.random() * 3 : 1.8 + Math.random() * 2,
        alpha: 0.65,
        color: isSand ? '#C8A97A' : '#9E886D'
      });
    }
  }

  // The crate has stopped: shake or zoom for the verdict, then tell app.js.
  finishRun() {
    const crate = this.state.crate;
    crate.vx = 0;
    this.state.isSimulating = false;
    this.state.simFinished = true;

    if (this.state.outcome === 'too_high') {
      shakePhysicsStage('screen-shake', SHAKE_HARD_MS);
    } else if (this.state.outcome === 'success') {
      shakePhysicsStage('screen-shake-soft', SHAKE_SOFT_MS);
      this.cameraZoomTarget = 1.1;
      setTimeout(() => { this.cameraZoomTarget = 1; }, 900);
    }

    window.dispatchEvent(new CustomEvent('simulationComplete', {
      detail: { outcome: this.state.outcome, finalX: crate.x }
    }));
  }

  // ===== Telemetry (CanvasEngine.emitUpdate does the throttling) =====
  emitTelemetry(force = false) {
    this.emitUpdate(force);
  }

  telemetryPayload() {
    return {
      x: this.state.crate.x,
      vx: this.state.crate.vx,
      appliedForce: this.state.appliedForce,
      squashX: this.state.crate.squashX,
      squashY: this.state.crate.squashY,
      surfaceType: this.state.surface.type,
      targetX: this.state.target.x,
      dragHandleX: this.dragHandle.x,
      dragHandleY: this.dragHandle.y,
      isSimulating: this.state.isSimulating,
      simFinished: this.state.simFinished
    };
  }

  // The render loop draws the ghost on the next feed frame.
  renderGhostVector(vector) {
    if (!vector || !vector.appliedForce) { this.ghostVector = null; return; }
    this.ghostVector = {
      x: vector.x || this.startX,
      appliedForce: vector.appliedForce || 0,
      dragHandleX: vector.dragHandleX,
      dragHandleY: vector.dragHandleY,
      receivedAt: performance.now()
    };
  }

  startLoop() {
    let lastTime = performance.now();
    let nextVisibilityCheck = 0;
    let nextMiniRender = 0;
    let mainVisible = true;
    let miniVisible = true;

    const loop = (currentTime) => {
      if (this.destroyed) return; // teardown on role swap: stop the rAF chain

      if (currentTime >= nextVisibilityCheck) {
        nextVisibilityCheck = currentTime + PHYSICS_VISIBILITY_CHECK_MS;
        mainVisible = CanvasEngine.isCanvasVisible(this.canvas);
        miniVisible = this.miniCanvas ? CanvasEngine.isCanvasVisible(this.miniCanvas) : false;
      }

      if (mainVisible) {
        const dt = Math.min(0.04, Math.max(0.001, (currentTime - lastTime) / 1000));
        lastTime = currentTime;
        this.updatePhysics(dt);
        this.renderMain();
      } else if (miniVisible && this.lastMiniTelemetry && currentTime >= nextMiniRender) {
        // Hidden main canvas (Guide role / lobby): animate the surveillance
        // feed locally instead of burning frames on an invisible canvas.
        const dt = Math.min(0.04, Math.max(0.001, (currentTime - lastTime) / 1000));
        lastTime = currentTime;
        nextMiniRender = currentTime + LAB_EMIT_INTERVAL_MS;
        this.globalTime += dt;
        this.decayPulse(dt);
        this.renderMini(this.lastMiniTelemetry);
      } else {
        lastTime = currentTime;
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }
}
PhysicsSimulation.TELEMETRY_KEYS = TELEMETRY_KEYS;

// app.js wires the stream as engine.onPhysicsUpdate (the labs' on<Name>Update).
Object.defineProperty(PhysicsSimulation.prototype, 'onPhysicsUpdate', {
  get() { return this.onUpdate; },
  set(fn) { this.onUpdate = fn; }
});

window.PhysicsSimulation = PhysicsSimulation;

/** Clean teardown for level switches (lab missions call it too). */
window.destroyPhysicsEngine = function () {
  if (window.__physicsEngine) {
    window.__physicsEngine.destroy();
    window.__physicsEngine = null;
  }
};

/** Fresh engine for every role swap and level transition. */
window.createPhysicsEngine = function (isAuthority) {
  window.destroyPhysicsEngine();
  window.addCanvas('physics-container', 'physics-canvas', CanvasEngine.CANVAS_W, CanvasEngine.CANVAS_H);
  window.addCanvas('mini-canvas-wrapper', 'mini-canvas', LAB_MINI_W, LAB_MINI_H);
  const engine = new PhysicsSimulation('physics-canvas', 'mini-canvas');
  engine.isAuthority = isAuthority !== false;
  window.__physicsEngine = engine;
  return engine;
};
