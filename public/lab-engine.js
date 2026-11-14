/**
 * Physics Walkie-Talkie — shared core of the canvas engines.
 *
 * CanvasEngine is what every stage engine (physics.js included) needs: the
 * main + mini canvases, HiDPI backing stores, the logical 880x380 space,
 * pointer mapping, change-detected telemetry, listener bookkeeping and a
 * clean teardown. LabSimulation builds the three blind-control lab engines
 * (shadow.js, mirror.js, ramp.js) on top of it.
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
 *   nudge(dx, dy, big)       move the control one keyboard step (arrow keys:
 *                            dx/dy are -1, 0 or 1; big = Shift held)
 *
 * plus static CANVAS_W, CANVAS_H, GROUND_Y and TELEMETRY_KEYS (the
 * change-detection fields). LabSimulation.install() then publishes
 * window.create<Name>Engine / window.destroy<Name>Engine and the
 * on<Name>Update / emit<Name>Update names app.js already uses.
 *
 * This file also owns the shared texture cache and window.addCanvas, which
 * every engine uses.
 */

const LAB_MINI_W = 600;
const LAB_MINI_H = 280;
const LAB_EMIT_INTERVAL_MS = 33;  // ~30 FPS telemetry and mini-feed redraws
const LAB_FEED_LERP = 0.2;        // per-frame glide toward the latest packet
const LAB_TEXT_SCALE_MAX = 2.2;   // largest label/handle boost on a small screen
const LAB_LABEL_SCALE_MAX = 1.5;  // headline labels (TARGET, RECEIVER) grow less

// Lab-room palette the shadow, mirror and ramp stages share: the sand floor
// of the force levels and the chalk-paper wall of the light lab.
const LAB_GROUND_TOP = '#EFD9AA';
const LAB_GROUND_BODY = '#E2C496';
const LAB_GROUND_BAND = 36;       // height of the lighter floor band, px
const LAB_WALL_TOP = '#F6EFE0';
const LAB_WALL_BOT = '#EDE2C9';
const LAB_INK = '#2B3539';

// The pixel target flag every stage plants on its pad (drawPlantedFlag).
const FLAG_SPRITE_URL = 'assets/pixel/target.png';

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

function labDevicePixelRatio() {
  return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}

/**
 * Backing-store pixels per logical pixel, exactly as setupHiDPI sized the
 * canvas. The renderers use this rather than the live devicePixelRatio, which
 * can change (window dragged to another screen) before a resize re-sizes the
 * store; drawing at the new ratio into the old store cropped the scene.
 */
function labBackingScale(canvas) {
  return canvas.width / (parseInt(canvas.dataset.logicalW, 10) || canvas.width);
}

/** True when the canvas is on screen: its view is shown and the tab visible. */
function labCanvasVisible(canvas) {
  if (!canvas || document.hidden === true || canvas.isConnected === false) return false;
  return canvas.offsetParent !== null;
}

class CanvasEngine {
  constructor(canvasId, miniCanvasId = null) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    // rAF / event bookkeeping for clean teardown on role swap
    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];

    // True when this instance drives the real stage (Operator); false = Guide feed only
    this.isAuthority = true;
    this.globalTime = 0; // scene clock for animated effects
    this.textures = {};

    // Telemetry out (Operator) and the latest packet in (Guide feed)
    this.onUpdate = null; // 30 FPS packet sink (socket / readouts / audio)
    this.lastEmitTime = 0;
    this.lastPayload = null;
    this.trailingEmitTimer = null;
    this.lastMiniTelemetry = null;
    this.hasRemoteTelemetry = false;

    // On-screen size of each canvas relative to its logical size (1 = shown
    // at full size). A phone shows the 880 px stage at ~0.4, so labels and
    // handles are drawn larger there (see textScale); measured by a
    // ResizeObserver so nothing reads layout per frame.
    this.shrink = { main: 1, mini: 1 };
    this.textScale = 1; // set for the canvas being painted (useCanvasScale)
    this.observeShrink();

    this.setupHiDPI();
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

  observeShrink() {
    if (typeof ResizeObserver !== 'function') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      entries.forEach((entry) => {
        const canvas = entry.target;
        const logicalW = parseInt(canvas.dataset.logicalW, 10) || canvas.width;
        const cssW = entry.contentRect.width;
        if (!cssW || !logicalW) return; // hidden: keep the last known size
        this.shrink[canvas === this.miniCanvas ? 'mini' : 'main'] = Math.min(1, cssW / logicalW);
      });
    });
    if (this.canvas) this.resizeObserver.observe(this.canvas);
    if (this.miniCanvas) this.resizeObserver.observe(this.miniCanvas);
  }

  /**
   * Pick the label scale for the canvas about to be painted: labels keep
   * roughly their desktop on-screen size however small the stage is drawn,
   * capped so they never crowd the scene. 1 on a full-size stage.
   */
  useCanvasScale(which) {
    this.textScale = Math.min(LAB_TEXT_SCALE_MAX, Math.max(1, 0.85 / this.shrink[which]));
    return this.textScale;
  }

  /**
   * Canvas font for a `px` label, enlarged by the current textScale. Big
   * headline labels pass a lower `maxScale` so they cannot crowd the scene.
   */
  font(px, weight, maxScale) {
    const scale = maxScale ? Math.min(maxScale, this.textScale) : this.textScale;
    const size = Math.round(px * scale * 2) / 2;
    return `${weight ? weight + ' ' : ''}${size}px "Press Start 2P", monospace`;
  }

  // ===== High-DPI / Retina crispness =====
  // Both canvases fill their frame (style width 100%): the stage container is
  // capped at its logical width, so they only ever scale DOWN and the pixel
  // art stays crisp. Pointer math divides by the real rect width, so dragging
  // stays accurate at any scale.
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
      const storeW = Math.round(parseInt(canvas.dataset.logicalW, 10) * dpr);
      const storeH = Math.round(parseInt(canvas.dataset.logicalH, 10) * dpr);
      // Resizing a canvas wipes it, and phones fire `resize` on every scroll
      // that slides the URL bar; only rebuild the store when its size changes.
      if (canvas.width !== storeW || canvas.height !== storeH) {
        canvas.width = storeW;
        canvas.height = storeH;
      }
      canvas.style.width = '100%';
      canvas.style.height = 'auto';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    applyDpi(this.canvas, this.ctx);
    applyDpi(this.miniCanvas, this.miniCtx);

    // Re-apply when moving between displays / zooming the browser
    this.onResize = () => {
      if (!this.destroyed) { applyDpi(this.canvas, this.ctx); applyDpi(this.miniCanvas, this.miniCtx); }
    };
    this.listen(window, 'resize', this.onResize);
  }

  /** addEventListener that destroy() undoes. */
  listen(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    this.boundHandlers.push([target, type, fn]);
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

  // ===== Pointer input =====

  /** Mouse or touch event -> logical (CSS-pixel) stage coordinates. */
  pointerPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    // HiDPI: map client coords into the logical (CSS-pixel) space the draw code uses
    const scaleX = this.logicalSize.w / rect.width;
    const scaleY = this.logicalSize.h / rect.height;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
  }

  /**
   * The artboard is 880px wide but a phone paints it at ~370px, which shrinks
   * every hit target with it: the 28px grab radius around the vector arrow
   * became ~12 CSS px and was nearly impossible to catch. Scale the targets
   * back up, clamped so the whole crate row does not turn into a drag zone.
   */
  hitSlop() {
    const width = this.canvas.getBoundingClientRect().width;
    return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
  }

  // ===== Telemetry (Operator -> Guide feed, ~30 FPS, change-detected) =====
  emitUpdate(force = false) {
    if (!this.onUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < LAB_EMIT_INTERVAL_MS) {
      // Throttled — but this may be the LAST change for a while (a drag
      // pauses, the slider stops, the crate's stopping frame ends the sim
      // loop), so schedule a trailing packet. Dropping it left the Guide's
      // feed on a stale position and, for simFinished, waiting out the
      // report timeout.
      if (!this.trailingEmitTimer) {
        this.trailingEmitTimer = setTimeout(() => {
          this.trailingEmitTimer = null;
          if (!this.destroyed) this.emitUpdate();
        }, LAB_EMIT_INTERVAL_MS + 1);
      }
      return;
    }

    const payload = this.telemetryPayload();
    // Idle scenes stay quiet: an unchanged payload is not worth a round trip.
    const last = this.lastPayload;
    if (!force && last && this.constructor.TELEMETRY_KEYS.every((k) => last[k] === payload[k])) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onUpdate(payload);
  }

  // Latest Operator packet for the Guide's surveillance feed. The render loop
  // draws it, so the feed keeps animating even while the stream is idle.
  pushTelemetry(telemetry) {
    this.lastMiniTelemetry = telemetry;
  }

  /** Fill this.textures[key] from the shared cache, one Image per URL. */
  loadSprites(sprites) {
    for (const [key, url] of Object.entries(sprites)) {
      onTextureReady(getTextureImage(url), (img) => {
        if (!this.destroyed) this.textures[key] = img;
      });
    }
  }

  // ===== Painters every stage shares =====

  /** Handle size boost: follows textScale, a little gentler. */
  get handleScale() {
    return Math.min(1.8, this.textScale);
  }

  /**
   * The shared pixel target flag (assets/pixel/target.png), planted in the
   * floor at `x`: the sprite's pole is extended down to the ground so the flag
   * stands on its pad like the photocell lamp in the mirror lab, instead of
   * hovering above it. `label` is lettered over the cloth.
   */
  drawPlantedFlag(ctx, x, groundY, label) {
    const img = this.textures.target;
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
      ctx.fillStyle = LAB_INK;
      ctx.fillRect(x - 2, spriteTop, 4, groundY - spriteTop);
      ctx.fillStyle = '#E06D53';
      ctx.fillRect(x + 2, spriteTop + 4, 22, 16);
    }
    ctx.font = this.font(11, 700, LAB_LABEL_SCALE_MAX);
    ctx.fillStyle = LAB_INK;
    ctx.textAlign = 'center';
    ctx.fillText(label, x + 12, spriteTop - 8);
    ctx.restore();
  }

  /**
   * White rounded readout chip with its top edge at `top`, centred on `x`
   * (or ending at `x` with align 'right') — the angle tag beside a lab's
   * control. Grows with textScale so it stays readable on a phone.
   */
  drawChip(ctx, text, x, top, align = 'center') {
    ctx.save();
    ctx.font = this.font(9);
    const pad = 8 * this.textScale;
    const w = ctx.measureText(text).width + pad * 2;
    const h = 22 * this.textScale;
    const cx = align === 'right' ? x - w / 2 : x;
    ctx.fillStyle = '#FAF8F4';
    ctx.strokeStyle = LAB_INK;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - w / 2, top, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = LAB_INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, cx, top + h / 2);
    ctx.restore();
  }

  /** Simple, static feed label in the mini monitor's corner - no blinking neon. */
  drawLiveLabel(ctx) {
    ctx.save();
    ctx.font = this.font(7);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.75)';
    ctx.fillText('LIVE', 8, 8 + 7 * this.textScale);
    ctx.restore();
  }

  /** Stop the render loop and unbind every listener (role-swap teardown). */
  destroy() {
    this.destroyed = true;
    this.onUpdate = null;
    if (this.trailingEmitTimer) { clearTimeout(this.trailingEmitTimer); this.trailingEmitTimer = null; }
    if (this.resizeObserver) { this.resizeObserver.disconnect(); this.resizeObserver = null; }
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    for (const [target, type, fn] of this.boundHandlers) target.removeEventListener(type, fn);
    this.boundHandlers = [];
  }
}
CanvasEngine.CANVAS_W = 880;
CanvasEngine.CANVAS_H = 380;
CanvasEngine.isCanvasVisible = labCanvasVisible;

class LabSimulation extends CanvasEngine {
  constructor(canvasId, miniCanvasId = null, opts = {}) {
    super(canvasId, miniCanvasId);

    // Blind Operator build (co-op): the scene still draws, but the target
    // pad/flag does not — only the Guide sees it, so finding
    // it stays a spoken-coordinates job between the two seats.
    this.showTarget = opts.showTarget !== false;
    this.outcomeFlash = 0;

    this.initState(opts);
    this.initListeners();
    this.startLoop();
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

  // ===== Pointer drag (mouse + touch) =====
  initListeners() {
    if (!this.canvas) return;

    const onStart = (e) => {
      if (!this.isAuthority || this.destroyed) return;
      // Same hit-slop trick as the force handle: the stage shrinks on phones, so
      // grabbing the control needs a scaled capture radius, not a fixed pixel one.
      if (this.grabTest(this.pointerPos(e), this.hitSlop())) {
        this.state.dragging = true;
        this.canvas.style.cursor = 'grabbing';
        if (e.cancelable) e.preventDefault();
        this.emitUpdate(true);
      }
    };

    const onMove = (e) => {
      if (!this.state.dragging || this.destroyed) return;
      if (e.cancelable) e.preventDefault();
      this.dragTo(this.pointerPos(e));
    };

    const onEnd = () => {
      if (this.state.dragging) {
        this.state.dragging = false;
        this.canvas.style.cursor = 'grab';
        this.emitUpdate(true);
      }
    };

    this.listen(this.canvas, 'mousedown', onStart);
    this.listen(window, 'mousemove', onMove);
    this.listen(window, 'mouseup', onEnd);
    this.listen(this.canvas, 'touchstart', onStart, { passive: false });
    this.listen(window, 'touchmove', onMove, { passive: false });
    this.listen(window, 'touchend', onEnd);
    // A cancelled touch (system gesture, alert) must end the drag too, or the
    // next touch anywhere on the page would keep moving the control.
    this.listen(window, 'touchcancel', onEnd);

    // Keyboard: the stage takes focus and the arrow keys step the control,
    // so the lab can be played without a mouse or a touch screen.
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('role', 'application');
    this.canvas.setAttribute('aria-label', this.constructor.KEY_HELP || 'Lab stage');
    this.listen(this.canvas, 'keydown', (e) => {
      const step = ARROWS[e.key];
      if (!step || !this.isAuthority || this.destroyed) return;
      e.preventDefault();
      this.nudge(step[0], step[1], e.shiftKey);
      // Forced: the throttle must not swallow the last step, or the Guide
      // could lock a stale position.
      this.emitUpdate(true);
    });
  }

  // ===== Shared painters =====

  /** Pulsing dashed ring around the grabbed control. */
  drawPulseRing(ctx, x, y, radius) {
    radius *= this.handleScale;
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

  /** Sand floor: the lighter surface band, the soil below it and the ink line. */
  drawSandGround(ctx) {
    const { CANVAS_W, CANVAS_H, GROUND_Y } = this.constructor;
    ctx.fillStyle = LAB_GROUND_TOP;
    ctx.fillRect(0, GROUND_Y, CANVAS_W, LAB_GROUND_BAND);
    ctx.fillStyle = LAB_GROUND_BODY;
    ctx.fillRect(0, GROUND_Y + LAB_GROUND_BAND, CANVAS_W, CANVAS_H - GROUND_Y - LAB_GROUND_BAND);
    ctx.fillStyle = LAB_INK;
    ctx.fillRect(0, GROUND_Y, CANVAS_W, 3);
  }

  /** Chalk-paper lab wall with faint rules and two lesson lines painted in. */
  drawChalkWall(ctx, captions) {
    const { CANVAS_W, GROUND_Y } = this.constructor;
    const wall = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    wall.addColorStop(0, LAB_WALL_TOP);
    wall.addColorStop(1, LAB_WALL_BOT);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, CANVAS_W, GROUND_Y);
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.06)';
    ctx.lineWidth = 1;
    for (let y = 26; y < GROUND_Y - 8; y += 26) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(CANVAS_W, y);
      ctx.stroke();
    }

    // Kid-readable lesson caption painted faintly into the wallpaper.
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.16)';
    ctx.textAlign = 'center';
    ctx.fillText(captions[0], CANVAS_W / 2, 24);
    ctx.fillText(captions[1], CANVAS_W / 2, 40);
    ctx.restore();
  }

  /** Compass letters keep "east/west" orders readable on the backdrop. */
  drawCompass(ctx, y) {
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.5)';
    ctx.textAlign = 'left';
    ctx.fillText('W', 22, y);
    ctx.textAlign = 'right';
    ctx.fillText('E', this.constructor.CANVAS_W - 22, y);
    ctx.restore();
  }

  /**
   * Ground ruler anchored at the lab's zero point (pole, pivot or ramp foot):
   * the Guide orders distances like "the flag is 240 px away", and this
   * ruler makes them readable. Ticks every 60 px from `fromD` up to +420.
   */
  drawGroundRuler(ctx, zeroX, fromD = -420) {
    const { CANVAS_W, GROUND_Y } = this.constructor;
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.45)';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.font = this.font(6);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let d = fromD; d <= 420; d += 60) {
      const x = zeroX + d;
      if (x < 20 || x > CANVAS_W - 20) continue;
      const isZero = d === 0;
      const isMajor = d % 120 === 0;
      const len = isZero ? 13 : (isMajor ? 11 : 7);
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y + 5);
      ctx.lineTo(x, GROUND_Y + 5 + len);
      ctx.stroke();
      if (isMajor || isZero) ctx.fillText(isZero ? '0' : (d > 0 ? `+${d}` : `${d}`), x, GROUND_Y + 24);
    }
    ctx.restore();
  }

  /**
   * The success band set into the floor at `x`. Zone colour: sage while the
   * tip sits inside the band (like the force levels' dial), amber while short
   * of it, terracotta once past it.
   */
  drawPadBand(ctx, x, width, zone) {
    const groundY = this.constructor.GROUND_Y;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;
    let fill;
    if (!zone || zone === 'inside') fill = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    else if (zone === 'long') fill = 'rgba(224, 109, 83, ' + (0.22 + pulse * 0.14) + ')';
    else fill = 'rgba(232, 185, 73, ' + (0.24 + pulse * 0.16) + ')';

    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(x - width / 2, groundY, width, 22);
    ctx.strokeStyle = LAB_INK;
    ctx.lineWidth = 3;
    ctx.strokeRect(x - width / 2, groundY, width, 22);
    ctx.restore();
  }

  // ===== Rendering =====
  renderMain() {
    if (!this.ctx) return;
    this.useCanvasScale('main');
    const ctx = this.ctx;
    const scale = labBackingScale(this.canvas);
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, this.constructor.CANVAS_W, this.constructor.CANVAS_H);
    this.drawScene(ctx, this.buildLocalView());
    ctx.restore();
  }

  renderMini() {
    if (!this.miniCtx || !this.lastMiniTelemetry) return;
    this.useCanvasScale('mini');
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
    const scale = labBackingScale(this.miniCanvas);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.scale(w / this.constructor.CANVAS_W, h / this.constructor.CANVAS_H);
    // Outcome flash lives on the local canvas only; neutralise it on the feed.
    const flash = this.outcomeFlash;
    this.outcomeFlash = 0;
    this.drawScene(ctx, view);
    this.outcomeFlash = flash;
    ctx.restore();

    this.drawLiveLabel(ctx);
  }

  startLoop() {
    let lastTime = performance.now();
    let nextMiniRender = 0;

    const loop = (currentTime) => {
      if (this.destroyed) return;

      const dt = Math.min(0.04, Math.max(0.001, (currentTime - lastTime) / 1000));
      lastTime = currentTime;
      // Cheap advance always: scene clocks + flash decay, even while hidden.
      this.globalTime += dt;
      if (this.outcomeFlash > 0) this.outcomeFlash = Math.max(0, this.outcomeFlash - dt);

      // Visibility is re-read every frame: offsetParent reads are cheap
      // enough for two canvases, and the stage swap happens mid-mission.
      if (labCanvasVisible(this.canvas)) {
        this.renderMain();
      }
      // The guide feed animates even while its OWN main canvas is hidden.
      const miniVisible = this.miniCanvas ? labCanvasVisible(this.miniCanvas) : false;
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
      // One stage runs at a time. app.js drops its force-engine reference
      // when a lab mission starts; without this teardown that engine's render
      // loop and window listeners outlived the mission.
      if (typeof window.destroyPhysicsEngine === 'function') window.destroyPhysicsEngine();
      window.addCanvas(container, canvasId, EngineClass.CANVAS_W, EngineClass.CANVAS_H);
      window.addCanvas('mini-canvas-wrapper', miniCanvasId, LAB_MINI_W, LAB_MINI_H);
      const engine = new EngineClass(canvasId, miniCanvasId, opts);
      engine.isAuthority = isAuthority !== false;
      window[slot] = engine;
      return engine;
    };
  }
}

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

window.CanvasEngine = CanvasEngine;
window.LabSimulation = LabSimulation;
