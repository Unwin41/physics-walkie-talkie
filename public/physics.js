/**
 * Physics engine + canvas renderer for the operator's lab stage, plus the
 * 30 FPS telemetry the Guide watches on the surveillance feed.
 */

// Pixel-art sprites (Kenney "Pixel Platformer", CC0). Ground tiles are
// recoloured per surface; the crate is a wooden block sprite.
const TEXTURE_ASSETS = {
  sky_ice: 'assets/pixel/sky_ice.png',
  sky_sand: 'assets/pixel/sky_sand.png',
  sky_wood: 'assets/pixel/sky_wood.png',
  crate: 'assets/pixel/crate.png',
  target: 'assets/pixel/target.png',
  ground_ice: 'assets/pixel/ground_ice.png',
  ground_sand: 'assets/pixel/ground_sand.png',
  ground_wood: 'assets/pixel/ground_wood.png'
};

// Tint of the soil body below the surface band, per surface type.
const SURFACE_BODY = { ice: '#A9DEEF', sand: '#E2C496', wood: '#AA7C50' };

// Display size of one ground tile, in logical canvas pixels. The source tiles
// are 18px (Kenney "Pixel Platformer", CC0), so this is an exact 2x upscale
// that keeps every sprite pixel square.
const PIXEL_TILE = 36;

// Decoded texture bitmaps are shared by every engine instance. The engine is
// rebuilt on each level start and role swap, which used to re-download all
// four photos over the network each time.
const textureImages = new Map(); // url -> { img, ready, listeners }

function getTextureImage(url) {
  let entry = textureImages.get(url);
  if (entry) return entry;
  const img = new Image();
  entry = { img, ready: false, listeners: [] };
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    entry.ready = true;
    for (const fn of entry.listeners.splice(0)) fn(img);
  };
  img.src = url;
  textureImages.set(url, entry);
  return entry;
}

function onTextureReady(entry, fn) {
  if (entry.ready) fn(entry.img);
  else entry.listeners.push(fn);
}

// Static scenery (dot grid, surface texture, distance ruler) is baked into an
// offscreen layer once per surface/size/DPR instead of being re-pathed per frame.
const sceneryCache = new Map();

// Theme tables hoisted out of the render loop so no per-frame allocations.
const SKY_THEMES = {
  ice:  { top: '#BDE4F0', mid: '#DFF2F7', bot: '#F2FAFC', sun: '#FFF3C4', hillFar: '#A9D3DF', hillNear: '#C4E4EC' },
  sand: { top: '#FBDFA8', mid: '#FBEFD2', bot: '#FDF8EA', sun: '#FFF0B8', hillFar: '#E3C68F', hillNear: '#EFD9AC' },
  wood: { top: '#D9E2D2', mid: '#EAEFE2', bot: '#F6F4EA', sun: '#F9EFC2', hillFar: '#B7C4A8', hillNear: '#CDD6BC' }
};

const SKY_CLOUDS = [
  { x: 90,  y: 58, s: 1.0,  v: 7 },
  { x: 330, y: 34, s: 0.72, v: 11 },
  { x: 560, y: 74, s: 0.9,  v: 5 },
  { x: 780, y: 44, s: 0.6,  v: 9 }
];

const TELEMETRY_KEYS = [
  'x', 'vx', 'appliedForce', 'squashX', 'squashY', 'surfaceType',
  'targetX', 'dragHandleX', 'dragHandleY', 'isSimulating', 'simFinished'
];

function telemetryEquals(a, b) {
  for (const k of TELEMETRY_KEYS) if (a[k] !== b[k]) return false;
  return true;
}

// A canvas is invisible when its view is display:none (lobby, other role's HUD)
// or the tab itself is hidden — no point simulating or drawing into it.
function isCanvasVisible(canvas) {
  if (!canvas || document.hidden === true || canvas.isConnected === false) return false;
  return canvas.offsetParent !== null;
}

class PhysicsSimulation {
  constructor(canvasId, miniCanvasId = null) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    this.state = {
      crate: { x: 100, y: 215, width: 74, height: 74, vx: 0, mass: 10, squashX: 1, squashY: 1 },
      surface: { type: 'ice', frictionCoeff: 0.05, unit: 'N' },
      target: { x: 460, width: 86, toleranceWidth: 50 },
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
    if (window.PhysicsEval) {
      const PE = window.PhysicsEval;
      const drift = [];
      if (PE.MASS !== this.state.crate.mass) drift.push(`MASS ${PE.MASS}!=${this.state.crate.mass}`);
      if (PE.PUSH_TIME !== this.pushDuration) drift.push(`PUSH_TIME ${PE.PUSH_TIME}!=${this.pushDuration}`);
      if (PE.CRATE_WIDTH !== this.state.crate.width) drift.push(`CRATE_WIDTH ${PE.CRATE_WIDTH}!=${this.state.crate.width}`);
      if (PE.TARGET_WIDTH !== this.state.target.width) drift.push(`TARGET_WIDTH ${PE.TARGET_WIDTH}!=${this.state.target.width}`);
      if (drift.length) throw new Error('physics-eval.js out of sync with engine: ' + drift.join(', '));
    }
    this.calibratedScale = 1;
    this.pulseTimer = 0;
    this.globalTime = 0; // For animated effects

    // Camera zoom-in on success
    this.cameraZoom = 1;
    this.cameraZoomTarget = 1;

    // Ghost of the crate position received over the network (for LERP smoothing)
    this.netCrateX = this.startX;
    this.hasRemoteTelemetry = false;

    // True when this instance drives the real sim (Operator); false = Guide feed only
    this.isAuthority = true;

    this.dragHandle = {
      x: this.state.crate.x + this.state.crate.width,
      y: this.groundY - this.state.crate.height / 2,
      radius: 14
    };

    this.textures = {};
    this.patterns = {};
    this.loadTextures();

    this.dustParticles = [];
    this.trailPoints = []; // Motion blur trail
    this.ghostVector = null;      // Operator intent preview on Guide feed
    this.lastMiniTelemetry = null;
    this.miniTrail = [];          // Motion trail on mini surveillance feed

    this.onPhysicsUpdate = null;
    this.lastEmitTime = 0;

    // rAF / event bookkeeping for clean teardown on role swap
    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];
    this.onResize = null;

    this.setupHiDPI();
    this.initListeners();
    this.startLoop();
  }

  // ===== High-DPI / Retina crispness =====
  setupHiDPI() {
    // `responsive` lets the stage shrink on narrow screens instead of keeping
    // its 880px CSS width: the inline size used to stay 880x380 while
    // max-width:100% capped the width, which squashed the artboard to a
    // 0.7 aspect ratio on phones. The stage's container is capped at 880px, so
    // scaling down is the only thing that can happen — the artboard is never
    // upscaled and the pixel art stays crisp. Pointer math divides by the real
    // rect width, so dragging stays accurate at any scale.
    const applyDpi = (canvas, ctx, responsive) => {
      if (!canvas || !ctx) return;
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      const logicalW = parseInt(canvas.getAttribute('width'), 10) || canvas.width;
      const logicalH = parseInt(canvas.getAttribute('height'), 10) || canvas.height;
      if (!canvas.dataset.logicalW) {
        canvas.dataset.logicalW = String(logicalW);
        canvas.dataset.logicalH = String(logicalH);
      }
      const lw = parseInt(canvas.dataset.logicalW, 10);
      const lh = parseInt(canvas.dataset.logicalH, 10);
      canvas.width = Math.round(lw * dpr);
      canvas.height = Math.round(lh * dpr);
      if (responsive) {
        canvas.style.width = '100%';
        canvas.style.height = 'auto';
      } else {
        canvas.style.width = lw + 'px';
        canvas.style.height = lh + 'px';
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    // Both canvases scale with their frame. The surveillance feed used to keep
    // a fixed 600x280 CSS size, which a phone column (~270px) simply cropped.
    applyDpi(this.canvas, this.ctx, true);
    applyDpi(this.miniCanvas, this.miniCtx, true);

    // Re-apply when moving between displays / zooming the browser
    this.onResize = () => { if (!this.destroyed) { applyDpi(this.canvas, this.ctx, true); applyDpi(this.miniCanvas, this.miniCtx, true); } };
    window.addEventListener('resize', this.onResize);
    this.boundHandlers.push(['window', 'resize', this.onResize]);
  }

  // Logical (CSS-pixel) coordinate space used by ALL draw code
  get logicalSize() {
    return {
      w: this.canvas ? (parseInt(this.canvas.dataset.logicalW, 10) || 880) : 880,
      h: this.canvas ? (parseInt(this.canvas.dataset.logicalH, 10) || 380) : 380
    };
  }

  get miniLogicalSize() {
    return {
      w: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalW, 10) || 600) : 600,
      h: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalH, 10) || 280) : 280
    };
  }

  // Completely unbind listeners + stop the render loop (role-swap teardown)
  destroy() {
    this.destroyed = true;
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    for (const [target, type, fn] of this.boundHandlers) {
      const el = target === 'window' ? window : target;
      el.removeEventListener(type, fn);
    }
    this.boundHandlers = [];
    this.onPhysicsUpdate = null;
    if (this.trailingEmitTimer) { clearTimeout(this.trailingEmitTimer); this.trailingEmitTimer = null; }
    if (typeof this.teardownAudio === 'function') this.teardownAudio();
  }

  loadTextures() {
    for (const [key, url] of Object.entries(TEXTURE_ASSETS)) {
      onTextureReady(getTextureImage(url), (img) => {
        if (this.destroyed) return;
        this.textures[key] = img;
        if (this.ctx) this.patterns[key] = this.ctx.createPattern(img, 'repeat');
        // The baked scenery layer may already include the old (untextured)
        // ground, so drop it and let it rebuild with the pixel sprite.
        sceneryCache.clear();
      });
    }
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
    this.state.appliedForce = Math.max(0, Math.min(45, newForce));
    this.pulseTimer = 1.0;
    this.updateDragHandle();
    this.emitTelemetry();
  }

  updateDragHandle() {
    const arrowLen = this.state.appliedForce * 5.6;
    this.dragHandle.x = this.state.crate.x + this.state.crate.width + arrowLen;
    this.dragHandle.y = this.groundY - this.state.crate.height / 2;

    if (this.state.appliedForce > 0) {
      const stretch = (this.state.appliedForce / 45) * 0.16;
      this.state.crate.squashX = 1 + stretch;
      this.state.crate.squashY = 1 - stretch * 0.6;
    } else {
      this.state.crate.squashX = 1;
      this.state.crate.squashY = 1;
    }
  }

  initListeners() {
    if (!this.canvas) return;

    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      // HiDPI: map client coords into the logical (CSS-pixel) space the draw code uses
      const scaleX = this.logicalSize.w / rect.width;
      const scaleY = this.logicalSize.h / rect.height;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
    };

    // The artboard is 880px wide but a phone paints it at ~370px, which shrinks
    // every hit target with it: the 28px grab radius around the vector arrow
    // became ~12 CSS px and was nearly impossible to catch. Scale the targets
    // back up, clamped so the whole crate row does not turn into a drag zone.
    const hitSlop = () => {
      const width = this.canvas.getBoundingClientRect().width;
      return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
    };

    const onStart = (e) => {
      if (this.state.isSimulating || !this.isAuthority) return;
      const pos = getPos(e);
      const slop = hitSlop();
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
      const pos = getPos(e);
      const originX = this.state.crate.x + this.state.crate.width;
      const rawForce = (pos.x - originX) / 5.6;
      this.setAppliedForce(Math.max(0, Math.min(45, Math.round(rawForce * 2) / 2)));
      window.dispatchEvent(new CustomEvent('physicsForceChange', { detail: { force: this.state.appliedForce } }));
    };

    const onEnd = () => {
      if (this.state.isDragging) {
        this.state.isDragging = false;
        this.canvas.style.cursor = 'crosshair';
      }
    };

    this.canvas.addEventListener('mousedown', onStart);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onEnd);
    this.canvas.addEventListener('touchstart', onStart, { passive: false });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd);

    this.boundHandlers.push(
      [this.canvas, 'mousedown', onStart],
      ['window', 'mousemove', onMove],
      ['window', 'mouseup', onEnd],
      [this.canvas, 'touchstart', onStart],
      ['window', 'touchmove', onMove],
      ['window', 'touchend', onEnd]
    );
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

    if (this.pulseTimer > 0) {
      this.pulseTimer = Math.max(0, this.pulseTimer - dt * 2.5);
    }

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

    if (!this.state.isSimulating) return;

    const crate = this.state.crate;
    const m = crate.mass;
    const F_f = this.getFrictionForce();
    const maxX = this.logicalSize.w - crate.width - 24;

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

    if (crate.x >= maxX) {
      crate.x = maxX;
      crate.vx = 0;
      const container = document.getElementById('physics-container');
      if (container) {
        container.classList.add('screen-shake');
        setTimeout(() => container.classList.remove('screen-shake'), 600);
      }
    }

    if (this.pushTimer > this.pushDuration && crate.vx <= 0.02) {
      crate.vx = 0;
      this.state.isSimulating = false;
      this.state.simFinished = true;

      if (this.state.outcome === 'too_high') {
        const container = document.getElementById('physics-container');
        if (container) {
          container.classList.add('screen-shake');
          setTimeout(() => container.classList.remove('screen-shake'), 600);
        }
      } else if (this.state.outcome === 'success') {
        const container = document.getElementById('physics-container');
        if (container) {
          container.classList.add('screen-shake-soft');
          setTimeout(() => container.classList.remove('screen-shake-soft'), 450);
        }
        this.cameraZoomTarget = 1.1;
        setTimeout(() => { this.cameraZoomTarget = 1; }, 900);
      }

      window.dispatchEvent(new CustomEvent('simulationComplete', {
        detail: { outcome: this.state.outcome, finalX: crate.x }
      }));
    }

    this.updateDragHandle();
    this.emitTelemetry();
  }

  emitTelemetry(force = false) {
    if (!this.onPhysicsUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < 33) {
      // Throttled — but this may be the LAST change for a while (the slider
      // stops, the crate's stopping frame ends the sim loop), so schedule a
      // trailing packet. Dropping it left the Guide's feed on a stale force
      // and, for simFinished, waiting out the report timeout.
      if (!this.trailingEmitTimer) {
        this.trailingEmitTimer = setTimeout(() => {
          this.trailingEmitTimer = null;
          if (!this.destroyed) this.emitTelemetry();
        }, 34);
      }
      return;
    }

    const payload = {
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

    // Idle scenes stay quiet: an unchanged payload is not worth a round trip.
    const last = this.lastPayload;
    if (!force && last && telemetryEquals(last, payload)) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onPhysicsUpdate(payload);
  }

  // Latest Operator packet for the Guide's surveillance feed. The render loop
  // draws it, so the feed keeps animating even while the stream is idle.
  pushTelemetry(telemetry) {
    this.lastMiniTelemetry = telemetry;
  }

  renderGhostVector(vector) {
    if (!vector || !vector.appliedForce) { this.ghostVector = null; return; }
    this.ghostVector = {
      x: vector.x || this.startX,
      appliedForce: vector.appliedForce || 0,
      dragHandleX: vector.dragHandleX,
      dragHandleY: vector.dragHandleY,
      receivedAt: performance.now()
    };
    if (this.lastMiniTelemetry) this.renderMini(this.lastMiniTelemetry);
  }

  // ===== Baked static scenery (grid + surface + ruler) =====
  // Those three layers never change between frames; drawing them once per
  // surface/size/DPR turns ~2k path ops per frame into a single drawImage.
  drawSceneryLayer(ctx, w, h) {
    const layer = this.getSceneryLayer(w, h);
    if (layer) {
      ctx.drawImage(layer.canvas, 0, 0, w, h);
      return;
    }
    this.drawBackgroundGrid(ctx, w, h);
    this.drawSurface(ctx, w, h, this.state.surface.type);
    this.drawDistanceRuler(ctx, w);
  }

  getSceneryLayer(w, h) {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const key = `${this.state.surface.type}|${w}x${h}@${dpr}`;
    const cached = sceneryCache.get(key);
    if (cached) return cached;

    if (sceneryCache.size > 12) sceneryCache.clear(); // bound memory on resize
    const canvas = document.createElement('canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const layerCtx = canvas.getContext('2d');
    if (!layerCtx) return null;
    if (typeof layerCtx.setTransform === 'function') layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.drawBackgroundGrid(layerCtx, w, h);
    this.drawSurface(layerCtx, w, h, this.state.surface.type);
    this.drawDistanceRuler(layerCtx, w);

    const layer = { canvas };
    sceneryCache.set(key, layer);
    return layer;
  }

  // Screen-space vignette: identical every frame, so build it once.
  getVignetteGradient(w, h) {
    if (!this.vignette || this.vignetteW !== w || this.vignetteH !== h) {
      const ctx = this.ctx;
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.44, Math.min(w, h) * 0.32, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(1, 'rgba(24, 32, 36, 0.24)');
      this.vignette = vig;
      this.vignetteW = w;
      this.vignetteH = h;
    }
    return this.vignette;
  }

  renderMain() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const { w, h } = this.logicalSize;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    this.cameraZoom += (this.cameraZoomTarget - this.cameraZoom) * 0.08;
    const zoom = this.cameraZoom;
    if (Math.abs(zoom - 1) > 0.001) {
      const cx = this.state.crate.x + this.state.crate.width / 2;
      const cy = this.groundY - this.state.crate.height / 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(zoom, zoom);
      ctx.translate(-cx, -cy);
    }

    this.drawSky(ctx, w, h);
    this.drawSceneryLayer(ctx, w, h);
    this.drawDustParticles(ctx);
    this.drawTrail(ctx);
    this.drawTargetZone(ctx);
    this.drawCrate(ctx, this.state.crate);

    if (!this.state.isSimulating && this.state.appliedForce > 0) {
      this.drawVectorArrow(ctx);
    }

    if (Math.abs(zoom - 1) > 0.001) ctx.restore();

    // Cinematic vignette + soft top light, drawn in screen space (never zooms)
    ctx.fillStyle = this.getVignetteGradient(w, h);
    ctx.fillRect(0, 0, w, h);
  }

  renderMini(telemetry) {
    if (!this.miniCtx) return;
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;
    // Network coords arrive in the Operator's 880-wide world; map into this feed
    const worldToMini = w / 880;
    const yScale = h / 380;

    this.lastMiniTelemetry = telemetry;

    // 60 FPS LERP - glide toward the latest network position instead of snapping
    if (!this.hasRemoteTelemetry) {
      this.netCrateX = telemetry.x;
      this.hasRemoteTelemetry = true;
    }
    this.netCrateX += (telemetry.x - this.netCrateX) * 0.2;
    const smoothX = this.netCrateX;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);

    // The Guide sees the SAME scene the Operator sees, scaled down: the pixel
    // landscape, the ground tiles and the real crate/target sprites.
    const groundY = Math.round(this.groundY * yScale);
    const skyImg = this.textures['sky_' + this.state.surface.type] || this.textures.sky_ice;
    if (skyImg) {
      ctx.drawImage(skyImg, 0, 0, w, groundY);
    } else {
      ctx.fillStyle = '#CFE9F5';
      ctx.fillRect(0, 0, w, groundY);
    }

    const gt = PIXEL_TILE * worldToMini;
    const groundImg = this.textures['ground_' + this.state.surface.type];
    if (groundImg) {
      ctx.imageSmoothingEnabled = false;
      for (let x = 0; x < w; x += gt) ctx.drawImage(groundImg, x, groundY, gt, gt);
    }
    ctx.fillStyle = SURFACE_BODY[this.state.surface.type] || SURFACE_BODY.ice;
    ctx.fillRect(0, groundY + gt, w, Math.max(0, h - groundY - gt));
    ctx.fillStyle = '#2B3539';
    ctx.fillRect(0, groundY, w, 2);

    // Motion trail
    if (telemetry.isSimulating && telemetry.vx > 0.05) {
      this.miniTrail.push({ x: smoothX, alpha: 0.35 });
      if (this.miniTrail.length > 26) this.miniTrail.shift();
    }
    for (let i = this.miniTrail.length - 1; i >= 0; i--) {
      this.miniTrail[i].alpha -= 0.018;
      if (this.miniTrail[i].alpha <= 0) this.miniTrail.splice(i, 1);
    }

    const crateW = this.state.crate.width * worldToMini;
    const crateH = this.state.crate.height * yScale;
    const crateY = groundY - crateH;
    const crateX = smoothX * worldToMini;
    const targetX = (telemetry.targetX || this.state.target.x) * worldToMini;
    const targetW = this.state.target.width * worldToMini;

    for (const t of this.miniTrail) {
      ctx.globalAlpha = Math.max(0, t.alpha);
      ctx.fillStyle = '#C49258';
      ctx.fillRect(t.x * worldToMini, crateY, crateW, crateH);
    }
    ctx.globalAlpha = 1;

    // Target pad + downloaded marker sprite
    ctx.fillStyle = 'rgba(74, 124, 89, 0.4)';
    ctx.fillRect(targetX - targetW / 2, groundY - 12, targetW, 12);
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.strokeRect(targetX - targetW / 2, groundY - 12, targetW, 12);
    const targetImg = this.textures.target;
    const tSize = Math.round(26 * worldToMini + 14);
    if (targetImg) {
      ctx.drawImage(targetImg, Math.round(targetX - tSize / 2), Math.round(groundY - 12 - tSize), tSize, tSize);
    }

    // Ghost vector: the Operator's pre-shot intent (fades after ~1s idle)
    if (this.ghostVector) {
      const ghostAge = performance.now() - this.ghostVector.receivedAt;
      if (ghostAge > 1000) {
        this.ghostVector = null;
      } else {
        const ghostAlpha = Math.max(0, 0.7 * (1 - ghostAge / 1000));
        const gHandleX = (this.ghostVector.dragHandleX != null
          ? this.ghostVector.dragHandleX
          : this.ghostVector.x + this.state.crate.width + this.ghostVector.appliedForce * 5.6) * worldToMini;
        const gHandleY = Math.round(crateY + crateH / 2);
        ctx.save();
        ctx.globalAlpha = ghostAlpha;
        ctx.strokeStyle = '#4A7C59';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(crateX + crateW, gHandleY);
        ctx.lineTo(gHandleX, gHandleY);
        ctx.stroke();
        ctx.restore();
      }
    }

    // The crate itself, drawn from the downloaded sprite
    const crateImg = this.textures.crate;
    if (crateImg) {
      ctx.drawImage(crateImg, Math.round(crateX), Math.round(crateY), Math.round(crateW), Math.round(crateH));
    } else {
      ctx.fillStyle = '#C49258';
      ctx.fillRect(crateX, crateY, crateW, crateH);
      ctx.strokeStyle = '#2B3539';
      ctx.lineWidth = 2;
      ctx.strokeRect(crateX, crateY, crateW, crateH);
    }

    // Force vector (terracotta, no glow)
    if (telemetry.appliedForce > 0) {
      const arrowLen = telemetry.appliedForce * 5.6 * worldToMini;
      const ay = Math.round(crateY + crateH / 2);
      ctx.strokeStyle = '#C4573F';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(crateX + crateW, ay);
      ctx.lineTo(crateX + crateW + arrowLen, ay);
      ctx.stroke();
      ctx.fillStyle = '#C4573F';
      ctx.beginPath();
      ctx.moveTo(crateX + crateW + arrowLen + 5, ay);
      ctx.lineTo(crateX + crateW + arrowLen - 1, ay - 4);
      ctx.lineTo(crateX + crateW + arrowLen - 1, ay + 4);
      ctx.fill();
    }

    // Simple, static feed label - no blinking neon.
    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.75)';
    ctx.fillText('LIVE', 8, 15);
  }

  drawBackgroundGrid(ctx, w, h) {
    ctx.save();
    ctx.fillStyle = 'rgba(43, 53, 57, 0.05)';
    const step = 16;
    for (let x = step; x < w; x += step) {
      ctx.fillRect(x, 0, 1, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.fillRect(0, y, w, 1);
    }
    ctx.restore();
  }

  drawSky(ctx, w, h) {
    const groundY = this.groundY;
    const img = this.textures['sky_' + this.state.surface.type] || this.textures.sky_ice;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // Downloaded pixel-art landscape (Sunny Land, CC0), recoloured to a calm
    // palette. Stretched to cover the sky area - no neon gradients.
    if (img) {
      ctx.drawImage(img, 0, 0, w, groundY);
    } else {
      ctx.fillStyle = '#CFE9F5';
      ctx.fillRect(0, 0, w, groundY);
    }
    ctx.restore();
  }

  drawDistanceRuler(ctx, w) {
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.45)';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.font = '6px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = this.startX; x <= w - 40; x += 50) {
      const isMajor = Math.round((x - this.startX) / 50) % 2 === 0;
      ctx.beginPath();
      ctx.moveTo(x, this.groundY + 5);
      ctx.lineTo(x, this.groundY + (isMajor ? 13 : 9));
      ctx.stroke();
      if (isMajor) ctx.fillText(`${x - this.startX}`, x, this.groundY + 16);
    }
    ctx.restore();
  }

  drawSurface(ctx, w, h, surfaceType) {
    ctx.save();
    const groundY = this.groundY;
    const img = this.textures['ground_' + surfaceType];

    // Soil body below the surface band.
    ctx.fillStyle = SURFACE_BODY[surfaceType] || SURFACE_BODY.ice;
    ctx.fillRect(0, groundY + PIXEL_TILE, w, Math.max(0, h - groundY - PIXEL_TILE));

    // One strip of 16px ground tiles runs along the surface.
    if (img) {
      ctx.imageSmoothingEnabled = false;
      for (let x = 0; x < w; x += PIXEL_TILE) {
        ctx.drawImage(img, x, groundY, PIXEL_TILE, PIXEL_TILE);
      }
    } else {
      ctx.fillStyle = SURFACE_BODY[surfaceType] || SURFACE_BODY.ice;
      ctx.fillRect(0, groundY, w, PIXEL_TILE);
    }

    // Hard ink line along the surface.
    ctx.fillStyle = '#2B3539';
    ctx.fillRect(0, groundY, w, 3);

    // Pixel hazard wall on the right edge.
    const maxX = w - 24;
    for (let by = groundY - 110; by < groundY; by += 10) {
      ctx.fillStyle = Math.round((groundY - by) / 10) % 2 === 0 ? '#2B3539' : '#E06D53';
      ctx.fillRect(maxX, by, 6, 10);
    }
    ctx.restore();
  }

  drawDustParticles(ctx) {
    if (this.dustParticles.length === 0) return;
    ctx.save();
    for (const p of this.dustParticles) {
      ctx.fillStyle = p.color;
      ctx.globalAlpha = p.alpha;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  drawTrail(ctx) {
    if (this.trailPoints.length < 2) return;
    ctx.save();
    for (let i = 0; i < this.trailPoints.length; i++) {
      const t = this.trailPoints[i];
      const progress = i / this.trailPoints.length;
      ctx.globalAlpha = t.alpha * progress * 0.6;
      ctx.fillStyle = '#D68936';
      ctx.beginPath();
      ctx.ellipse(
        t.x, this.groundY - t.h * 0.5,
        t.w * 0.5 + (1 - progress) * 8, t.h * 0.35,
        0, 0, Math.PI * 2
      );
      ctx.fill();
    }
    ctx.restore();
  }

  drawTargetZone(ctx) {
    const t = this.state.target;
    const groundY = this.groundY;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    ctx.fillRect(t.x - t.width / 2, groundY, t.width, 22);
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 3;
    ctx.strokeRect(t.x - t.width / 2, groundY, t.width, 22);

    const img = this.textures.target;
    const size = 36;
    const bob = Math.round(Math.sin(this.globalTime * 4) * 3);
    if (img) {
      ctx.drawImage(img, Math.round(t.x - size / 2), Math.round(groundY - 76 + bob), size, size);
    } else {
      ctx.fillStyle = '#E8B949';
      ctx.fillRect(t.x - 8, groundY - 70 + bob, 16, 16);
    }

    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = '#2B3539';
    ctx.textAlign = 'center';
    ctx.fillText('TARGET', t.x, groundY - 82);
    ctx.restore();
  }

  drawCrate(ctx, crate) {
    const groundY = this.groundY;
    const w = crate.width * crate.squashX;
    const h = crate.height * crate.squashY;
    const x = crate.x + (crate.width - w) / 2;
    const y = groundY - h;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    // Hard-edged contact shadow.
    ctx.fillStyle = 'rgba(43, 53, 57, 0.25)';
    ctx.fillRect(Math.round(x) + 3, groundY + 2, Math.round(w), 5);

    const img = this.textures.crate;
    if (img) {
      ctx.drawImage(img, Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    } else {
      ctx.fillStyle = '#C49258';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#2B3539';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
    }
    ctx.restore();
  }

  drawVectorArrow(ctx) {
    ctx.save();
    const crate = this.state.crate;
    const originX = crate.x + crate.width;
    const originY = this.groundY - crate.height / 2;
    const targetX = this.dragHandle.x;
    const targetY = this.dragHandle.y;
    const appliedF = this.state.appliedForce;

    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(originX, originY);
    const coils = 6;
    const length = targetX - originX;
    const coilW = length / (coils * 2);
    for (let i = 0; i < coils * 2; i++) {
      ctx.lineTo(originX + (i + 1) * coilW, originY + (i % 2 === 0 ? -6 : 6));
    }
    ctx.lineTo(targetX, targetY);
    ctx.stroke();

    const arrowGrad = ctx.createLinearGradient(originX, originY - 18, targetX, originY - 18);
    if (appliedF < 15) {
      arrowGrad.addColorStop(0, '#4A7C59'); arrowGrad.addColorStop(1, '#82B366');
    } else if (appliedF < 28) {
      arrowGrad.addColorStop(0, '#82B366'); arrowGrad.addColorStop(1, '#E8B949');
    } else {
      arrowGrad.addColorStop(0, '#E8B949'); arrowGrad.addColorStop(1, '#E06D53');
    }

    const vectorWidth = Math.min(8.5, Math.max(3.2, 3.2 + (appliedF / 45) * 5.3));
    ctx.shadowBlur = 8;
    ctx.shadowColor = appliedF < 15 ? 'rgba(74,124,89,0.4)' : appliedF < 28 ? 'rgba(232,185,73,0.4)' : 'rgba(224,109,83,0.4)';

    ctx.strokeStyle = arrowGrad;
    ctx.lineWidth = vectorWidth;
    ctx.beginPath();
    ctx.moveTo(originX + 8, originY - 18);
    ctx.lineTo(targetX + 6, originY - 18);
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.4;
    const shaftLen = (targetX + 6) - (originX + 8);
    for (let n = 5; n < 45; n += 5) {
      if (n > appliedF) break;
      const tx = originX + 8 + (n / 45) * Math.max(0, 45 * 5.6);
      if (tx > targetX + 2) break;
      const isMajor = n % 10 === 0;
      ctx.beginPath();
      ctx.moveTo(tx, originY - 18 - (isMajor ? 6 : 3.5));
      ctx.lineTo(tx, originY - 18 + (isMajor ? 6 : 3.5));
      ctx.stroke();
    }

    if (shaftLen > 8) {
      const haloGrad = ctx.createLinearGradient(originX, originY - 18, targetX, originY - 18);
      haloGrad.addColorStop(0, 'rgba(232, 185, 73, 0)');
      haloGrad.addColorStop(1, appliedF < 15 ? 'rgba(74, 124, 89, 0.35)' : appliedF < 28 ? 'rgba(232, 185, 73, 0.35)' : 'rgba(224, 109, 83, 0.4)');
      ctx.strokeStyle = haloGrad;
      ctx.lineWidth = vectorWidth + 7;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(originX + 8, originY - 18);
      ctx.lineTo(targetX + 4, originY - 18);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const headSize = Math.min(18, Math.max(10, 8 + (appliedF / 45) * 8));
    ctx.fillStyle = arrowGrad;
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(targetX + headSize, originY - 18);
    ctx.lineTo(targetX + 2, originY - 18 - headSize * 0.65);
    ctx.lineTo(targetX + 2, originY - 18 + headSize * 0.65);
    ctx.closePath();
    ctx.fill(); ctx.stroke();

    const tagX = (originX + targetX) / 2 + 8;
    const tagY = originY - 34;
    const tagText = `${appliedF.toFixed(1)} N`;
    ctx.font = '9px "Press Start 2P", monospace';
    const textMetrics = ctx.measureText(tagText);
    const tagW = textMetrics.width + 16, tagH = 22;
    ctx.fillStyle = '#FAF8F4';
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(tagX - tagW / 2, tagY - tagH / 2, tagW, tagH, 6);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#2B3539';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagText, tagX, tagY);

    if (this.pulseTimer > 0) {
      const pulseR = this.dragHandle.radius + (1 - this.pulseTimer) * 16;
      ctx.strokeStyle = '#E06D53';
      ctx.lineWidth = 2;
      ctx.globalAlpha = this.pulseTimer * 0.7;
      ctx.beginPath(); ctx.arc(targetX, targetY, pulseR, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1.0;
    }

    ctx.shadowBlur = 6;
    ctx.shadowColor = this.state.isDragging ? 'rgba(224,109,83,0.6)' : 'rgba(232,185,73,0.4)';
    ctx.fillStyle = this.state.isDragging ? '#E06D53' : '#E8B949';
    ctx.beginPath(); ctx.arc(targetX, targetY, this.dragHandle.radius, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 2; ctx.stroke();

    ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(targetX - 4, targetY - 5); ctx.lineTo(targetX - 4, targetY + 5);
    ctx.moveTo(targetX, targetY - 5); ctx.lineTo(targetX, targetY + 5);
    ctx.moveTo(targetX + 4, targetY - 5); ctx.lineTo(targetX + 4, targetY + 5);
    ctx.stroke();

    ctx.restore();
  }

  startLoop() {
    let lastTime = performance.now();
    let nextVisibilityCheck = 0;
    let nextMiniRender = 0;
    let mainVisible = true;
    let miniVisible = true;

    const loop = (currentTime) => {
      if (this.destroyed) return; // teardown on role swap: stop the rAF chain

      // Reading offsetParent forces layout, so re-check ~4x/s instead of per frame.
      if (currentTime >= nextVisibilityCheck) {
        nextVisibilityCheck = currentTime + 250;
        mainVisible = isCanvasVisible(this.canvas);
        miniVisible = this.miniCanvas ? isCanvasVisible(this.miniCanvas) : false;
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
        nextMiniRender = currentTime + 33;
        this.globalTime += dt;
        if (this.pulseTimer > 0) this.pulseTimer = Math.max(0, this.pulseTimer - dt * 2.5);
        this.renderMini(this.lastMiniTelemetry);
      } else {
        lastTime = currentTime;
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }
}

// Particle burst used on level success and on the victory screen.
class VectorEffectsCannon {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.particles = [];
    this.rings = [];
    this.isActive = false;
    this.colors = ['#E06D53', '#4A7C59', '#E8B949', '#2B3539', '#3D5A6C'];

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  burst(count = 60) {
    this.resize();
    this.particles = [];
    this.rings = [];
    const originX = window.innerWidth / 2;
    const originY = window.innerHeight / 2;

    for (let r = 0; r < 3; r++) {
      this.rings.push({
        x: originX, y: originY,
        radius: 10 + r * 15, maxRadius: 180 + r * 60,
        speed: 4 + r * 2.5,
        color: this.colors[r % this.colors.length],
        lineWidth: 3 - r * 0.5, alpha: 1
      });
    }

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3.5 + Math.random() * 8.5;
      const type = Math.random() > 0.4 ? 'star' : 'diamond';
      this.particles.push({
        type, x: originX, y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2.5,
        size: 6 + Math.random() * 8,
        points: 4 + (Math.random() > 0.5 ? 1 : 0),
        rotation: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.18,
        color: this.colors[Math.floor(Math.random() * this.colors.length)],
        opacity: 1
      });
    }

    this.isActive = true;
    this.animate();
  }

  drawStar(ctx, cx, cy, spikes, outerRadius, innerRadius) {
    let rot = Math.PI / 2 * 3;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius);
    for (let i = 0; i < spikes; i++) {
      ctx.lineTo(cx + Math.cos(rot) * outerRadius, cy + Math.sin(rot) * outerRadius);
      rot += step;
      ctx.lineTo(cx + Math.cos(rot) * innerRadius, cy + Math.sin(rot) * innerRadius);
      rot += step;
    }
    ctx.lineTo(cx, cy - outerRadius);
    ctx.closePath();
  }

  animate() {
    if (!this.isActive || !this.ctx) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    let hasActiveElements = false;

    for (const ring of this.rings) {
      if (ring.alpha > 0.02) {
        hasActiveElements = true;
        ring.radius += ring.speed;
        ring.alpha -= 0.02;
        ctx.save();
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.lineWidth;
        ctx.globalAlpha = Math.max(0, ring.alpha);
        ctx.beginPath(); ctx.arc(ring.x, ring.y, ring.radius, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }

    for (const p of this.particles) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.2;
      p.rotation += p.vRot; p.opacity -= 0.013;
      if (p.opacity > 0) {
        hasActiveElements = true;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.rotation);
        ctx.globalAlpha = Math.max(0, p.opacity);
        ctx.fillStyle = p.color; ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 1.2;
        if (p.type === 'star') {
          this.drawStar(ctx, 0, 0, p.points, p.size, p.size * 0.45);
          ctx.fill(); ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -p.size); ctx.lineTo(p.size * 0.65, 0);
          ctx.lineTo(0, p.size); ctx.lineTo(-p.size * 0.65, 0);
          ctx.closePath(); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      }
    }

    if (hasActiveElements) {
      requestAnimationFrame(() => this.animate());
    } else {
      this.isActive = false;
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }
}

window.PhysicsSimulation = PhysicsSimulation;
window.VectorEffectsCannon = VectorEffectsCannon;
window.TEXTURE_ASSETS = TEXTURE_ASSETS;

/** Rebuild a canvas from scratch so no stale context survives a role swap. */
window.addCanvas = function (parentId, canvasId, width, height) {
  const parent = document.getElementById(parentId);
  if (!parent) return null;
  const old = document.getElementById(canvasId);
  if (old) old.remove();
  // Each container shows one feed. The Guide's mini monitor is shared by every
  // engine type under different ids, so drop any previous engine's canvas too.
  parent.querySelectorAll(':scope > canvas').forEach((c) => c.remove());
  const canvas = document.createElement('canvas');
  canvas.id = canvasId;
  canvas.width = width;
  canvas.height = height;
  parent.appendChild(canvas);
  return canvas;
};

/** Fresh engine for every role swap and level transition. */
window.createPhysicsEngine = function (isAuthority) {
  if (window.__physicsEngine) {        window.__physicsEngine.destroy();
    window.__physicsEngine = null;
  }
  window.addCanvas('physics-container', 'physics-canvas', 880, 380);
  window.addCanvas('mini-canvas-wrapper', 'mini-canvas', 600, 280);
  const engine = new PhysicsSimulation('physics-canvas', 'mini-canvas');
  engine.isAuthority = isAuthority !== false;
  window.__physicsEngine = engine;
  return engine;
};
