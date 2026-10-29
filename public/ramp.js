/**
 * Inclined-ramp engine + canvas renderer (levels 21-25). The Operator drags
 * the CART's release knob along the top edge of the ramp; the ramp steepens
 * and the hypothetical stopping tick on the ground slides with it. In co-op
 * the landing PAD exists only on the Guide's screen — the blind Operator
 * steers by feel — and the verdict math lives in ramp-eval.js, the same
 * module the co-op server require()s.
 *
 * Structure mirrors mirror.js: HiDPI canvases, one authority client (the
 * Operator) emitting ~30 FPS telemetry with change detection, a Guide feed
 * that LERPs toward the last remote packet, and the shared pixel flag sprite.
 * School model: taller θ (steeper board) beats surface friction better, so
 * the run grows with θ until the ground-friction ceiling H / mu_ground.
 */

// Engine constants, mirrored in ramp-eval.js and cross-checked in the
// constructor (fail-loudly contract with the other engines).
const RAMP_CANVAS_W = 880;
const RAMP_CANVAS_H = 380;
const RAMP_GROUND_Y = 290;
const RAMP_KNOB_RADIUS = 16;

// Lab palette — the wet-board look: cool sky band, paper wall, sand ground.
const RAMP_WALL_TOP = '#F6EFE0';
const RAMP_WALL_BOT = '#EDE2C9';
const RAMP_INKC = '#2B3539';
const RAMP_WOOD = '#C9A16B';
const RAMP_WOOD_DARK = '#A9814F';

const RAMP_TELEMETRY_KEYS = ['angle', 'tipX', 'isDragging'];

function rampTelemetryEquals(a, b) {
  for (const k of RAMP_TELEMETRY_KEYS) if (a[k] !== b[k]) return false;
  return true;
}

// ==================== Ramp engine ====================
class RampSimulation {
  constructor(canvasId, miniCanvasId = null, opts = {}) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    // Blind Operator build (co-op): ramp, cart, ground tick still draw, but
    // the landing pad/flag does not — only the Guide (and solo) sees it.
    this.showTarget = opts.showTarget !== false;

    if (window.RampEval) {
      const RE = window.RampEval;
      const drift = [];
      if (RE.GROUND_Y !== RAMP_GROUND_Y) drift.push(`GROUND_Y ${RE.GROUND_Y}!=${RAMP_GROUND_Y}`);
      if (RE.CANVAS_W !== RAMP_CANVAS_W) drift.push(`CANVAS_W ${RE.CANVAS_W}!=${RAMP_CANVAS_W}`);
      if (RE.CANVAS_H !== RAMP_CANVAS_H) drift.push(`CANVAS_H ${RE.CANVAS_H}!=${RAMP_CANVAS_H}`);
      if (drift.length) throw new Error('ramp-eval.js out of sync with engine: ' + drift.join(', '));
    }

    this.state = {
      baseX: 120,          // WEST foot of the ramp triangle
      height: 150,         // ramp top height above the ground (px)
      muRamp: 0.2,
      muGround: 0.3,
      angle: 16,           // incline of the board from the ground, degrees
      target: null,        // { x, width } — Guide/solo only (setLevelData from guide payload)
      dragging: false,
      outcome: null
    };
    this.angleStart = 16;
    this.outcomeFlash = 0;

    this.globalTime = 0;
    this.isAuthority = true;
    this.lastMiniTelemetry = null;

    this.netAngle = 16;
    this.hasRemoteTelemetry = false;

    this.onRampUpdate = null; // 30 FPS packet sink (socket / readouts / audio)
    this.lastEmitTime = 0;
    this.lastPayload = null;

    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];

    this.setupHiDPI();
    this.loadTextures();
    this.initListeners();
    this.startLoop();
  }

  // ===== High-DPI / Retina crispness (same pattern as mirror.js) =====
  setupHiDPI() {
    const applyDpi = (canvas, ctx) => {
      if (!canvas || !ctx) return;
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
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

  get logicalSize() {
    return {
      w: this.canvas ? (parseInt(this.canvas.dataset.logicalW, 10) || RAMP_CANVAS_W) : RAMP_CANVAS_W,
      h: this.canvas ? (parseInt(this.canvas.dataset.logicalH, 10) || RAMP_CANVAS_H) : RAMP_CANVAS_H
    };
  }

  get miniLogicalSize() {
    return {
      w: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalW, 10) || 600) : 600,
      h: this.miniCanvas ? (parseInt(this.miniCanvas.dataset.logicalH, 10) || 280) : 280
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
    this.onRampUpdate = null;
  }

  // ===== Mission setup =====
  // opData carries the shared geometry (baseX/height/mu's/angle_start) and,
  // on Guide/solo seats only, the pad position + width.
  setLevelData(opData) {
    this.state.baseX = opData.ramp_base_x || 120;
    this.state.height = opData.ramp_height || 150;
    this.state.muRamp = Number.isFinite(+opData.mu_ramp) ? +opData.mu_ramp : 0.2;
    this.state.muGround = Number.isFinite(+opData.mu_ground) ? +opData.mu_ground : 0.3;
    this.angleStart = opData.angle_start != null ? opData.angle_start : 16;
    if (opData.distance != null) {
      this.state.target = {
        x: this.state.baseX + opData.distance,
        width: opData.target_width || 64
      };
    } else {
      this.state.target = null; // blind Operator: no pad exists on their screen
    }
    this.resetRamp();
  }

  modelData() {
    return {
      ramp_base_x: this.state.baseX,
      ramp_height: this.state.height,
      mu_ramp: this.state.muRamp,
      mu_ground: this.state.muGround,
      distance: this.state.target ? this.state.target.x - this.state.baseX : 0,
      target_width: this.state.target ? this.state.target.width : 64
    };
  }

  resetRamp() {
    this.state.angle = this.angleStart;
    this.state.dragging = false;
    this.state.outcome = null;
    this.outcomeFlash = 0;
    this.hasRemoteTelemetry = false;
    this.netAngle = this.state.angle;
    if (this.canvas) this.canvas.style.cursor = 'grab';
    this.emitRampUpdate(true);
  }

  // ===== Ramp geometry (thin wrappers around the shared verdict module) =====
  angleDeg() {
    return window.RampEval ? window.RampEval.clampAngle(this.state.angle) : this.state.angle;
  }

  /** Ramp top point (base foot EAST, top leans WEST of it). */
  rampTop() {
    // Squeezed diagram run (ramp-eval.drawnRun): keeps the knob and the cart
    // on-canvas at every playable tilt; the chip and readouts stay true.
    const run = window.RampEval
      ? window.RampEval.drawnRun(this.angleDeg(), this.modelData())
      : Math.min(RAMP_CANVAS_W - 30, this.state.height / Math.tan(this.angleDeg() * Math.PI / 180));
    return { x: this.state.baseX - run, y: RAMP_GROUND_Y - this.state.height };
  }

  cartRun() {
    if (!window.RampEval) return 0;
    return window.RampEval.runOut(this.angleDeg(), this.modelData());
  }

  hasRun() {
    return this.cartRun() > 0;
  }

  /** 'short' | 'inside' | 'long' | null for the live HUD zone colouring. */
  zoneForRun() {
    if (!this.state.target) return null; // Operator's blind canvas: no zone
    if (!window.RampEval) return 'inside';
    return window.RampEval.zoneFor(this.angleDeg(), this.modelData());
  }

  setAngle(angleDeg) {
    const a = window.RampEval
      ? window.RampEval.clampAngle(angleDeg)
      : Math.max(8, Math.min(58, angleDeg || 0));
    this.state.angle = a;
    this.emitRampUpdate();
    window.dispatchEvent(new CustomEvent('rampMove', { detail: { angle: a } }));
  }

  /** Paint the verdict colour around the stopping point for a second. */
  applyOutcome(outcome) {
    this.state.outcome = outcome;
    this.outcomeFlash = 1;
  }

  // ===== Telemetry (Operator → Guide feed, ~30 FPS, change-detected) =====
  // NOTE: the packet carries the cart's own ground tick; NEVER the pad
  // position — the pad stays the Guide's knowledge end to end.
  emitRampUpdate(force = false) {
    if (!this.onRampUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < 33) return;

    const payload = {
      angle: Math.round(this.angleDeg() * 10) / 10,
      tipX: this.hasRun() ? Math.round(this.state.baseX + this.cartRun()) : -1,
      isDragging: this.state.dragging
    };

    const last = this.lastPayload;
    if (!force && last && rampTelemetryEquals(last, payload)) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onRampUpdate(payload);
  }

  /** Latest Operator packet for the Guide's surveillance feed (LERP target). */
  pushTelemetry(telemetry) {
    this.lastMiniTelemetry = telemetry;
  }

  initListeners() {
    if (!this.canvas) return;

    const getPos = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const scaleX = this.logicalSize.w / rect.width;
      const scaleY = this.logicalSize.h / rect.height;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
    };

    const hitSlop = () => {
      const width = this.canvas.getBoundingClientRect().width;
      return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
    };

    // The grab zone hugs the cart knob on the ramp top.
    const onStart = (e) => {
      if (!this.isAuthority || this.destroyed) return;
      const top = this.rampTop();
      const pos = getPos(e);
      if (Math.hypot(pos.x - top.x, pos.y - top.y) < RAMP_KNOB_RADIUS + 20 * hitSlop()) {
        this.state.dragging = true;
        this.canvas.style.cursor = 'grabbing';
        if (e.cancelable) e.preventDefault();
        this.emitRampUpdate(true);
      }
    };

    const onMove = (e) => {
      if (!this.state.dragging || this.destroyed) return;
      if (e.cancelable) e.preventDefault();
      const pos = getPos(e);
      const deg = window.RampEval
        ? window.RampEval.pointerToAngle(pos.x, this.state.baseX, this.state.height)
        : this.angleDeg();
      this.setAngle(deg);
    };

    const onEnd = () => {
      if (this.state.dragging) {
        this.state.dragging = false;
        this.canvas.style.cursor = 'grab';
        this.emitRampUpdate(true);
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

  // ===== Scene rendering (880x380 logical space) =====
  drawScene(ctx, view) {
    const groundY = RAMP_GROUND_Y;

    // --- chalk wall + faint rules ---
    const wall = ctx.createLinearGradient(0, 0, 0, groundY);
    wall.addColorStop(0, RAMP_WALL_TOP);
    wall.addColorStop(1, RAMP_WALL_BOT);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, RAMP_CANVAS_W, groundY);
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.06)';
    ctx.lineWidth = 1;
    for (let y = 26; y < groundY - 8; y += 26) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(RAMP_CANVAS_W, y);
      ctx.stroke();
    }

    // Lesson captions + compass letters (same wallpaper language as the lab).
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.16)';
    ctx.textAlign = 'center';
    ctx.fillText('HIGHER SLOPE, LONGER COAST', RAMP_CANVAS_W / 2, 24);
    ctx.fillText('FRICTION FIGHTS GRAVITY', RAMP_CANVAS_W / 2, 40);
    ctx.restore();

    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.5)';
    ctx.textAlign = 'left';
    ctx.fillText('W', 22, 58);
    ctx.textAlign = 'right';
    ctx.fillText('E', RAMP_CANVAS_W - 22, 58);
    ctx.restore();

    // --- ground ---
    ctx.fillStyle = '#EFD9AA';
    ctx.fillRect(0, groundY, RAMP_CANVAS_W, 36);
    ctx.fillStyle = '#E2C496';
    ctx.fillRect(0, groundY + 36, RAMP_CANVAS_W, RAMP_CANVAS_H - groundY - 36);
    ctx.fillStyle = RAMP_INKC;
    ctx.fillRect(0, groundY, RAMP_CANVAS_W, 3);

    this.drawRuler(ctx);
    if (showTargetGuard(this, view)) this.drawTargetPad(ctx, view);
    this.drawRunTick(ctx, view);
    this.drawRampAndCart(ctx, view);
    if (view.dragging) this.drawDragRing(ctx, view);
    if (this.outcomeFlash > 0) this.drawOutcomeFlash(ctx, view);
  }

  // Ground ruler anchored at the ramp FOOT — the Guide orders "the pad is
  // 240 steps from the foot" and this ruler makes the order readable.
  drawRuler(ctx) {
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.45)';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.font = '6px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let d = 0; d <= 460; d += 60) {
      const x = this.state.baseX + d;
      if (x > RAMP_CANVAS_W - 20) continue;
      const isZero = d === 0;
      const isMajor = d % 120 === 0;
      const len = isZero ? 13 : (isMajor ? 11 : 7);
      ctx.beginPath();
      ctx.moveTo(x, RAMP_GROUND_Y + 5);
      ctx.lineTo(x, RAMP_GROUND_Y + 5 + len);
      ctx.stroke();
      if (isMajor || isZero) ctx.fillText(isZero ? '0' : `+${d}`, x, RAMP_GROUND_Y + 24);
    }
    ctx.restore();
  }

  drawTargetPad(ctx, view) {
    if (!this.state.target) return;
    const groundY = RAMP_GROUND_Y;
    const half = this.state.target.width / 2;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;
    const zone = view.zone;

    let fill;
    if (!zone || zone === 'inside') fill = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    else if (zone === 'long') fill = 'rgba(224, 109, 83, ' + (0.22 + pulse * 0.14) + ')';
    else fill = 'rgba(232, 185, 73, ' + (0.24 + pulse * 0.16) + ')';

    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(this.state.target.x - half, groundY, this.state.target.width, 22);
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 3;
    ctx.strokeRect(this.state.target.x - half, groundY, this.state.target.width, 22);
    ctx.restore();

    this.drawFlagSprite(ctx, this.state.target.x, groundY);
  }

  drawFlagSprite(ctx, x, groundY) {
    const img = this.textures && this.textures.target;
    const size = 36;
    const bob = Math.round(Math.sin(this.globalTime * 4) * 3);
    if (img) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, Math.round(x - size / 2), Math.round(groundY - 76 + bob), size, size);
      ctx.restore();
    } else {
      ctx.save();
      ctx.fillStyle = RAMP_INKC;
      ctx.fillRect(x - 1.5, groundY - 60 + bob, 3, 60);
      ctx.fillStyle = '#E8B949';
      ctx.fillRect(x + 1, groundY - 60 + bob, 20, 12);
      ctx.restore();
    }
    ctx.save();
    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = RAMP_INKC;
    ctx.textAlign = 'center';
    ctx.fillText('LANDING PAD', x, groundY - 82);
    ctx.restore();
  }

  // The hypothetical stopping tick: grounded ink marker at the cart's would-be
  // park point — only when the cart can actually start (too-shallow shows none).
  drawRunTick(ctx, view) {
    if (!view.hasRun) return;
    ctx.save();
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(view.tipX, RAMP_GROUND_Y - 15);
    ctx.lineTo(view.tipX, RAMP_GROUND_Y + 1);
    ctx.stroke();

    ctx.fillStyle = 'rgba(224, 109, 83, ' + (0.24 + (Math.sin(this.globalTime * 5) + 1) / 2 * 0.16) + ')';
    ctx.beginPath();
    ctx.ellipse(view.tipX, RAMP_GROUND_Y, 12, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // The wooden ramp triangle with its cart parked at the top edge.
  drawRampAndCart(ctx, view) {
    const top = view.top;
    const baseX = this.state.baseX;
    const groundY = RAMP_GROUND_Y;

    // Board face (thick plank from foot to top)
    ctx.save();
    ctx.strokeStyle = RAMP_WOOD_DARK;
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(baseX, groundY);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();
    ctx.strokeStyle = RAMP_WOOD;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(baseX, groundY - 1);
    ctx.lineTo(top.x, top.y + 1);
    ctx.stroke();
    ctx.restore();

    // Vertical support leg + the base wedge
    ctx.save();
    ctx.fillStyle = RAMP_INKC;
    ctx.fillRect(baseX - 3, top.y, 6, groundY - top.y);
    ctx.restore();

    // Cart: use the shared crate sprite; fall back to a drawn cart.
    const cart = view.cartPos;
    this.drawCartSprite(ctx, cart.x, cart.y);

    // Release knob (the draggable handle) — same circle language as the strip.
    ctx.save();
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.arc(top.x, top.y - 26, RAMP_KNOB_RADIUS - 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(top.x, top.y - 6);
    ctx.lineTo(top.x, top.y - 20);
    ctx.stroke();
    ctx.restore();

    // Angle chip under the foot.
    const chipText = `${Math.round(view.angle)}°`;
    ctx.save();
    ctx.font = '9px "Press Start 2P", monospace';
    const chipW = ctx.measureText(chipText).width + 16;
    const chipX = baseX - chipW / 2;
    const chipY = groundY + 8;
    ctx.fillStyle = '#FAF8F4';
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(chipX, chipY, chipW, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = RAMP_INKC;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chipText, baseX, chipY + 11);
    ctx.restore();
  }

  drawCartSprite(ctx, x, y) {
    const img = this.textures && this.textures.crate;
    if (img) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      const w = 46;
      const h = Math.round(w * (img.height / img.width) * 0.9) || 40;
      ctx.drawImage(img, Math.round(x - w / 2), Math.round(y - h - 22), w, h);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.fillStyle = '#C4573F';
    ctx.fillRect(x - 20, y - 62, 40, 40);
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 20, y - 62, 40, 40);
    ctx.restore();
  }

  drawDragRing(ctx, view) {
    const top = view.top;
    ctx.save();
    const pulse = (Math.sin(this.globalTime * 9) + 1) / 2;
    ctx.strokeStyle = 'rgba(224, 109, 83, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(top.x, top.y - 26, RAMP_KNOB_RADIUS + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Verdict feedback ring around the stopping strip.
  drawOutcomeFlash(ctx, view) {
    const success = view.outcome === 'success';
    const color = success ? '#4A7C59' : '#E06D53';
    const t = 1 - this.outcomeFlash;
    const focus = view.hasRun ? { x: view.tipX, y: RAMP_GROUND_Y - 4 } : { x: view.top.x, y: view.top.y };

    ctx.save();
    ctx.globalAlpha = Math.max(0, this.outcomeFlash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(focus.x, focus.y, 10 + t * 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ===== Per-frame views =====
  buildLocalView() {
    const top = this.rampTop();
    return {
      angle: this.angleDeg(),
      top,
      cartPos: { x: top.x, y: top.y },
      tipX: this.hasRun() ? this.state.baseX + this.cartRun() : null,
      hasRun: this.hasRun() > 0 && this.cartRun() < RAMP_CANVAS_W,
      zone: this.zoneForRun(),
      dragging: this.state.dragging,
      outcome: this.state.outcome
    };
  }

  buildRemoteView(telemetry) {
    const RE = window.RampEval;
    const angle = RE ? RE.clampAngle(telemetry.angle) : telemetry.angle;
    const run = RE
      ? RE.drawnRun(angle, { ramp_base_x: this.state.baseX, ramp_height: this.state.height })
      : Math.min(RAMP_CANVAS_W - 30, this.state.height / Math.tan(angle * Math.PI / 180));
    const top = { x: this.state.baseX - run, y: RAMP_GROUND_Y - this.state.height };
    let data = this.state.target
      ? this.modelData()                       // Guide feed: full verdict zone
      : { ramp_base_x: this.state.baseX, ramp_height: this.state.height, mu_ramp: this.state.muRamp, mu_ground: this.state.muGround, distance: 0, target_width: 64 };
    const hasRun = RE ? RE.runOut(angle, data) > 0 : telemetry.tipX >= 0;
    const tip = hasRun ? this.state.baseX + (RE ? RE.runOut(angle, data) : 240) : null;
    return {
      angle,
      top,
      cartPos: top,
      tipX: tip,
      hasRun,
      zone: this.state.target ? (RE ? RE.zoneFor(angle, { ...data, distance: this.state.target.x - this.state.baseX, target_width: this.state.target.width }) : 'inside') : null,
      dragging: telemetry.isDragging,
      outcome: null
    };
  }

  renderMain() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, RAMP_CANVAS_W, RAMP_CANVAS_H);
    this.drawScene(ctx, this.buildLocalView());
    ctx.restore();
  }

  renderMini() {
    if (!this.miniCtx || !this.lastMiniTelemetry) return;
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;

    // 60 FPS LERP — glide toward the latest network ramp angle.
    if (!this.hasRemoteTelemetry) {
      this.netAngle = this.lastMiniTelemetry.angle;
      this.hasRemoteTelemetry = true;
    }
    this.netAngle += (this.lastMiniTelemetry.angle - this.netAngle) * 0.2;
    const view = this.buildRemoteView({ ...this.lastMiniTelemetry, angle: this.netAngle });

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.scale((w / RAMP_CANVAS_W), (h / RAMP_CANVAS_H));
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
      this.globalTime += dt;
      if (this.outcomeFlash > 0) this.outcomeFlash = Math.max(0, this.outcomeFlash - dt);

      const mainVisible = isCanvasVisible(this.canvas);
      const miniVisible = this.miniCanvas ? isCanvasVisible(this.miniCanvas) : false;

      if (mainVisible) {
        this.renderMain();
      }
      if (miniVisible && this.lastMiniTelemetry && currentTime >= nextMiniRender) {
        nextMiniRender = currentTime + 33;
        this.renderMini();
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }
}

// "Guide/solo only" guard: the pad block needs BOTH a target and permission.
function showTargetGuard(engine, view) {
  return !!(engine.showTarget && engine.state.target && view && view.angle !== undefined);
}

// The sprites are shared with the rest of the game: same texture loader.
RampSimulation.prototype.loadTextures = function () {
  this.textures = {};
  if (typeof getTextureImage === 'function' && typeof onTextureReady === 'function' && window.TEXTURE_ASSETS) {
    onTextureReady(getTextureImage(window.TEXTURE_ASSETS.target), (img) => {
      if (this.destroyed) return;
      this.textures.target = img;
    });
    onTextureReady(getTextureImage(window.TEXTURE_ASSETS.crate), (img) => {
      if (this.destroyed) return;
      this.textures.crate = img;
    });
  }
};

window.RampSimulation = RampSimulation;

/** Clean teardown for ramp ↔ mirror ↔ shadow ↔ physics ↔ quiz switches. */
window.destroyRampEngine = function () {
  if (window.__rampEngine) {
    window.__rampEngine.destroy();
    window.__rampEngine = null;
  }
};

window.createRampEngine = function (isAuthority, opts = {}) {
  if (window.__rampEngine) {
    window.__rampEngine.destroy();
    window.__rampEngine = null;
  }
  window.addCanvas('ramp-canvas-container', 'ramp-canvas', RAMP_CANVAS_W, RAMP_CANVAS_H);
  window.addCanvas('mini-canvas-wrapper', 'mini-ramp-canvas', 600, 280);
  const engine = new RampSimulation('ramp-canvas', 'mini-ramp-canvas', opts);
  engine.isAuthority = isAuthority !== false;
  window.__rampEngine = engine;
  return engine;
};
