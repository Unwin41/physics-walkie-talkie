/**
 * Physics Walkie-Talkie — shared core of the three blind-control lab engines
 * (shadow.js, mirror.js, ramp.js).
 *
 * Every lab stage works the same way: the Operator drags one control on an
 * 880x380 logical canvas, the engine streams ~30 FPS change-detected
 * telemetry, and the Guide's mini feed LERPs toward the latest packet and
 * redraws the same scene scaled down. This class owns that whole loop; a lab
 * only supplies its state, geometry and painter through these hooks:
 *
 *   initState(opts)          set this.state and lab-specific fields
 *   telemetryPayload()       the packet sent to the Guide's feed
 *   grabTest(pos, slop)      does a pointer-down at `pos` grab the control?
 *   dragTo(pos)              move the control to a pointer position
 *   startRemote(t) / lerpRemote(t)
 *                            glide the feed toward packet `t`; lerpRemote
 *                            returns the telemetry to build the view from
 *   buildLocalView() / buildRemoteView(t) / drawScene(ctx, view)
 *   outcomeFocus(view)       where the verdict ring flashes
 *
 * plus static CANVAS_W, CANVAS_H and TELEMETRY_KEYS (the change-detection
 * fields). LabSimulation.install() then publishes window.create<Name>Engine /
 * window.destroy<Name>Engine and the on<Name>Update / emit<Name>Update names
 * app.js and solo.js already use.
 */

const LAB_MINI_W = 600;
const LAB_MINI_H = 280;
const LAB_EMIT_INTERVAL_MS = 33;  // ~30 FPS telemetry and mini-feed redraws
const LAB_FEED_LERP = 0.2;        // per-frame glide toward the latest packet

function labDevicePixelRatio() {
  return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}

class LabSimulation {
  constructor(canvasId, miniCanvasId = null, opts = {}) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    // Blind Operator build (co-op): the scene still draws, but the target
    // pad/flag does not — only the Guide (and solo mode) sees it, so finding
    // it stays a spoken-coordinates job between the two seats.
    this.showTarget = opts.showTarget !== false;

    this.outcomeFlash = 0;
    this.globalTime = 0;
    this.isAuthority = true;
    this.lastMiniTelemetry = null;
    this.hasRemoteTelemetry = false;

    this.onUpdate = null; // 30 FPS packet sink (socket / readouts / audio)
    this.lastEmitTime = 0;
    this.lastPayload = null;

    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];

    this.initState(opts);
    this.setupHiDPI();
    this.initListeners();
    this.startLoop();
  }

  /**
   * Fail loudly when a *-eval.js module and its engine disagree on a shared
   * constant: the server judges with the module, the screen draws with the
   * engine, and a silent drift would make the two verdicts differ.
   */
  static assertEvalSync(evalModule, fileName, expected) {
    if (!evalModule) return;
    const drift = Object.keys(expected)
      .filter((key) => evalModule[key] !== expected[key])
      .map((key) => `${key} ${evalModule[key]}!=${expected[key]}`);
    if (drift.length) throw new Error(`${fileName} out of sync with engine: ${drift.join(', ')}`);
  }

  // ===== High-DPI / Retina crispness (same pattern as physics.js) =====
  setupHiDPI() {
    const applyDpi = (canvas, ctx) => {
      if (!canvas || !ctx) return;
      const dpr = labDevicePixelRatio();
      const logicalW = parseInt(canvas.getAttribute('width'), 10) || canvas.width;
      const logicalH = parseInt(canvas.getAttribute('height'), 10) || canvas.height;
      if (!canvas.dataset.logicalW) {
        canvas.dataset.logicalW = String(logicalW);
        canvas.dataset.logicalH = String(logicalH);
      }
      canvas.width = Math.round(logicalW * dpr);
      canvas.height = Math.round(logicalH * dpr);
      canvas.style.width = '100%';
      canvas.style.height = 'auto';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    applyDpi(this.canvas, this.ctx);
    applyDpi(this.miniCanvas, this.miniCtx);

    this.onResize = () => {
      if (!this.destroyed) { applyDpi(this.canvas, this.ctx); applyDpi(this.miniCanvas, this.miniCtx); }
    };
    window.addEventListener('resize', this.onResize);
    this.boundHandlers.push(['window', 'resize', this.onResize]);
  }

  // Logical (CSS-pixel) coordinate space used by ALL draw code.
  get logicalSize() {
    const { CANVAS_W, CANVAS_H } = this.constructor;
    return {
      w: this.canvas ? (parseInt(this.canvas.dataset.logicalW, 10) || CANVAS_W) : CANVAS_W,
      h: this.canvas ? (parseInt(this.canvas.dataset.logicalH, 10) || CANVAS_H) : CANVAS_H
    };
  }

  get miniLogicalSize() {
    return {
      w: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalW, 10) || LAB_MINI_W) : LAB_MINI_W,
      h: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalH, 10) || LAB_MINI_H) : LAB_MINI_H
    };
  }

  destroy() {
    this.destroyed = true;
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    for (const [target, type, fn] of this.boundHandlers) {
      const el = target === 'window' ? window : target;
      el.removeEventListener(type, fn);
    }
    this.boundHandlers = [];
    this.onUpdate = null;
  }

  /** Paint the verdict colour for a second (called after evaluation). */
  applyOutcome(outcome) {
    this.state.outcome = outcome;
    this.outcomeFlash = 1;
  }

  /** Back to the mission's starting pose: no drag, no verdict, fresh feed. */
  resetCommon() {
    this.state.dragging = false;
    this.state.outcome = null;
    this.outcomeFlash = 0;
    this.hasRemoteTelemetry = false;
    if (this.canvas) this.canvas.style.cursor = 'grab';
  }

  // ===== Telemetry (Operator → Guide feed, ~30 FPS, change-detected) =====
  emitUpdate(force = false) {
    if (!this.onUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < LAB_EMIT_INTERVAL_MS) return;

    const payload = this.telemetryPayload();
    const last = this.lastPayload;
    if (!force && last && this.constructor.TELEMETRY_KEYS.every((k) => last[k] === payload[k])) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onUpdate(payload);
  }

  // Latest Operator packet for the Guide's surveillance feed (LERP target).
  pushTelemetry(telemetry) {
    this.lastMiniTelemetry = telemetry;
  }

  // ===== Pointer drag (mouse + touch) =====
  initListeners() {
    if (!this.canvas) return;

    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      // HiDPI: map client coords into the logical (CSS-pixel) space
      const scaleX = this.logicalSize.w / rect.width;
      const scaleY = this.logicalSize.h / rect.height;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
    };

    // Same hit-slop trick as the force handle: the stage shrinks on phones, so
    // grabbing the control needs a scaled capture radius, not a fixed pixel one.
    const hitSlop = () => {
      const width = this.canvas.getBoundingClientRect().width;
      return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
    };

    const onStart = (e) => {
      if (!this.isAuthority || this.destroyed) return;
      if (this.grabTest(getPos(e), hitSlop())) {
        this.state.dragging = true;
        this.canvas.style.cursor = 'grabbing';
        if (e.cancelable) e.preventDefault();
        this.emitUpdate(true);
      }
    };

    const onMove = (e) => {
      if (!this.state.dragging || this.destroyed) return;
      if (e.cancelable) e.preventDefault();
      this.dragTo(getPos(e));
    };

    const onEnd = () => {
      if (this.state.dragging) {
        this.state.dragging = false;
        this.canvas.style.cursor = 'grab';
        this.emitUpdate(true);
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

  // ===== Shared painters =====

  /** Pulsing dashed ring around the grabbed control. */
  drawPulseRing(ctx, x, y, radius) {
    ctx.save();
    const pulse = (Math.sin(this.globalTime * 9) + 1) / 2;
    ctx.strokeStyle = 'rgba(224, 109, 83, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(x, y, radius + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /**
   * The shared pixel target flag (assets/pixel/target.png), planted in the
   * floor at `x`: the sprite's pole is extended down to the ground so the flag
   * stands on its pad like the photocell lamp in the mirror lab, instead of
   * hovering above it. `label` is lettered over the cloth.
   */
  drawPlantedFlag(ctx, x, groundY, label) {
    const img = this.textures && this.textures.target;
    const size = 36;
    const mast = 26;        // extra pole between the sprite and the floor
    const poleW = 12;       // the sprite's pole fills its left 12 of 36 px
    const left = Math.round(x - poleW / 2);
    const spriteTop = groundY - mast - size;

    ctx.save();
    ctx.fillStyle = 'rgba(43, 53, 57, 0.25)';
    ctx.fillRect(left - 3, groundY - 2, poleW + 6, 4);
    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, left, spriteTop, size, size);
      // Stretch the sprite's bottom pole rows into the mast.
      ctx.drawImage(img, 0, img.height - 3, img.width / 3, 3, left, groundY - mast, poleW, mast);
    } else {
      ctx.fillStyle = '#2B3539';
      ctx.fillRect(x - 2, spriteTop, 4, groundY - spriteTop);
      ctx.fillStyle = '#E06D53';
      ctx.fillRect(x + 2, spriteTop + 4, 22, 16);
    }
    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = '#2B3539';
    ctx.textAlign = 'center';
    ctx.fillText(label, x + 12, spriteTop - 8);
    ctx.restore();
  }

  /** Expanding verdict ring at outcomeFocus(view), fading with outcomeFlash. */
  drawOutcomeFlash(ctx, view) {
    const focus = this.outcomeFocus(view);
    const color = view.outcome === 'success' ? '#4A7C59' : '#E06D53';
    const t = 1 - this.outcomeFlash;

    ctx.save();
    ctx.globalAlpha = Math.max(0, this.outcomeFlash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(focus.x, focus.y, 10 + t * 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ===== Rendering =====
  renderMain() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const dpr = labDevicePixelRatio();
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.constructor.CANVAS_W, this.constructor.CANVAS_H);
    this.drawScene(ctx, this.buildLocalView());
    ctx.restore();
  }

  renderMini() {
    if (!this.miniCtx || !this.lastMiniTelemetry) return;
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;

    // 60 FPS LERP — glide toward the latest network packet.
    if (!this.hasRemoteTelemetry) {
      this.startRemote(this.lastMiniTelemetry);
      this.hasRemoteTelemetry = true;
    }
    const view = this.buildRemoteView(this.lerpRemote(this.lastMiniTelemetry, LAB_FEED_LERP));

    ctx.save();
    // Same non-uniform squash the force feed uses: full scene, scaled down.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const dpr = labDevicePixelRatio();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.scale(w / this.constructor.CANVAS_W, h / this.constructor.CANVAS_H);
    // Outcome flash lives on the local canvas only; neutralise it on the feed.
    const flash = this.outcomeFlash;
    this.outcomeFlash = 0;
    this.drawScene(ctx, view);
    this.outcomeFlash = flash;
    ctx.restore();

    ctx.save();
    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.75)';
    ctx.fillText('LIVE', 8, 15);
    ctx.restore();
  }

  startLoop() {
    let lastTime = performance.now();
    let nextMiniRender = 0;

    const isCanvasVisible = (canvas) => {
      if (!canvas || document.hidden === true || canvas.isConnected === false) return false;
      return canvas.offsetParent !== null;
    };

    const loop = (currentTime) => {
      if (this.destroyed) return;

      const dt = Math.min(0.04, Math.max(0.001, (currentTime - lastTime) / 1000));
      lastTime = currentTime;
      // Cheap advance always: scene clocks + flash decay, even while hidden.
      this.globalTime += dt;
      if (this.outcomeFlash > 0) this.outcomeFlash = Math.max(0, this.outcomeFlash - dt);

      // Visibility is re-read every frame: offsetParent reads are cheap
      // enough for two canvases, and the stage swap happens mid-mission.
      if (isCanvasVisible(this.canvas)) {
        this.renderMain();
      }
      // The guide feed animates even while its OWN main canvas is hidden.
      const miniVisible = this.miniCanvas ? isCanvasVisible(this.miniCanvas) : false;
      if (miniVisible && this.lastMiniTelemetry && currentTime >= nextMiniRender) {
        nextMiniRender = currentTime + LAB_EMIT_INTERVAL_MS;
        this.renderMini();
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  /**
   * Publish a lab engine under the names the clients use, e.g. for
   * name 'Shadow': window.ShadowSimulation, createShadowEngine(isAuthority,
   * opts), destroyShadowEngine(), engine.onShadowUpdate and
   * engine.emitShadowUpdate(force).
   */
  static install(EngineClass, { name, container, canvasId, miniCanvasId }) {
    const slot = `__${name.charAt(0).toLowerCase()}${name.slice(1)}Engine`;

    Object.defineProperty(EngineClass.prototype, `on${name}Update`, {
      get() { return this.onUpdate; },
      set(fn) { this.onUpdate = fn; }
    });
    EngineClass.prototype[`emit${name}Update`] = function (force = false) {
      this.emitUpdate(force);
    };

    window[`${name}Simulation`] = EngineClass;

    /** Clean teardown for level switches between the lab types. */
    window[`destroy${name}Engine`] = function () {
      if (window[slot]) {
        window[slot].destroy();
        window[slot] = null;
      }
    };

    window[`create${name}Engine`] = function (isAuthority, opts = {}) {
      window[`destroy${name}Engine`]();
      window.addCanvas(container, canvasId, EngineClass.CANVAS_W, EngineClass.CANVAS_H);
      window.addCanvas('mini-canvas-wrapper', miniCanvasId, LAB_MINI_W, LAB_MINI_H);
      const engine = new EngineClass(canvasId, miniCanvasId, opts);
      engine.isAuthority = isAuthority !== false;
      window[slot] = engine;
      return engine;
    };
  }
}

window.LabSimulation = LabSimulation;
