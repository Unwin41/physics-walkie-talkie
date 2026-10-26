/**
 * Sun & shadow engine + canvas renderer for the operator's sky stage
 * (levels 11-13). The Operator drags the SUN anywhere in the sky; the pole's
 * shadow tip lands where the (parallel) light ray through the pole top hits
 * the ground — the verdict math lives in shadow-eval.js, the same module the
 * co-op server require()s, so the verdict must always agree with the drawing.
 *
 * Structure mirrors physics.js: HiDPI canvases, one authority client (the
 * Operator) that emits ~30 FPS telemetry with change detection, a Guide feed
 * that LERPs toward the last remote packet, and baked-render shortcuts. The
 * whole scene is procedural (no downloads except the shared flag sprite), so
 * the mini surveillance feed is the same artwork scaled down.
 */

// Engine constants. They are mirrored in shadow-eval.js and cross-checked in
// the constructor — the same fail-loudly contract physics.js has.
const SHADOW_CANVAS_W = 880;
const SHADOW_CANVAS_H = 380;
const SHADOW_GROUND_Y = 290;
const SHADOW_POLE_WIDTH = 22;    // visual width of the striped measuring post
const SHADOW_SUN_RADIUS = 19;    // draggable sun disc radius
const SHADOW_SKY_TOP = 40;       // highest sun centre
const SHADOW_SKY_BOTTOM = 260;   // lowest sun centre (stays above the ground)

// Warm dawn ↔ clear noon sky, blended by the sun's elevation like a day cycle.
const SHADOW_SKY_LOW = { top: '#F7D2A0', mid: '#FBEBD2', bot: '#FDF7EA' };
const SHADOW_SKY_HIGH = { top: '#BDE4F0', mid: '#DFF2F7', bot: '#F2FAFC' };

// Ground palette: the same sand family as the force levels, plus its ink line.
const SHADOW_GROUND_TOP = '#EFD9AA';
const SHADOW_GROUND_BODY = '#E2C496';

const SHADOW_TELEMETRY_KEYS = ['sunX', 'sunY', 'elevation', 'tipX', 'targetX', 'isDragging'];

function shadowTelemetryEquals(a, b) {
  for (const k of SHADOW_TELEMETRY_KEYS) if (a[k] !== b[k]) return false;
  return true;
}

// Colour lerp helper for the day-cycle sky (hex '#RRGGBB' pairs only).
function shadowMixColor(hexA, hexB, t) {
  const pa = [
    parseInt(hexA.slice(1, 3), 16), parseInt(hexA.slice(3, 5), 16), parseInt(hexA.slice(5, 7), 16)
  ];
  const pb = [
    parseInt(hexB.slice(1, 3), 16), parseInt(hexB.slice(3, 5), 16), parseInt(hexB.slice(5, 7), 16)
  ];
  const mix = pa.map((a, i) => Math.round(a + (pb[i] - a) * t));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

class ShadowSimulation {
  constructor(canvasId, miniCanvasId = null, opts = {}) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    // Blind Operator build (co-op): sun, pole, shadow and ruler still draw,
    // but the target pad/flag does not — only the Guide (and solo mode) sees
    // it, so finding it stays a spoken-coordinates job between the two seats.
    this.showTarget = opts.showTarget !== false;

    if (window.ShadowEval) {
      const SE = window.ShadowEval;
      const drift = [];
      if (SE.GROUND_Y !== SHADOW_GROUND_Y) drift.push(`GROUND_Y ${SE.GROUND_Y}!=${SHADOW_GROUND_Y}`);
      if (SE.SKY_TOP !== SHADOW_SKY_TOP) drift.push(`SKY_TOP ${SE.SKY_TOP}!=${SHADOW_SKY_TOP}`);
      if (SE.SKY_BOTTOM !== SHADOW_SKY_BOTTOM) drift.push(`SKY_BOTTOM ${SE.SKY_BOTTOM}!=${SHADOW_SKY_BOTTOM}`);
      if (drift.length) throw new Error('shadow-eval.js out of sync with engine: ' + drift.join(', '));
    }

    this.state = {
      sun: { x: 300, y: 70 },
      pole: { x: 400, height: 84 },
      target: { x: 640, width: 64 },
      dragging: false,
      outcome: null
    };
    this.sunStart = { x: 300, y: 70 };
    this.outcomeFlash = 0;

    this.globalTime = 0;
    this.isAuthority = true;
    this.lastMiniTelemetry = null;

    this.netSun = { x: 300, y: 70 };
    this.hasRemoteTelemetry = false;

    this.onShadowUpdate = null; // 30 FPS packet sink (socket / readouts / audio)
    this.lastEmitTime = 0;
    this.lastPayload = null;

    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];

    this.setupHiDPI();
    this.initListeners();
    this.startLoop();
  }

  // ===== High-DPI / Retina crispness (same pattern as physics.js) =====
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

  // Logical (CSS-pixel) coordinate space used by ALL draw code.
  get logicalSize() {
    return {
      w: this.canvas ? (parseInt(this.canvas.dataset.logicalW, 10) || SHADOW_CANVAS_W) : SHADOW_CANVAS_W,
      h: this.canvas ? (parseInt(this.canvas.dataset.logicalH, 10) || SHADOW_CANVAS_H) : SHADOW_CANVAS_H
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
    this.onShadowUpdate = null;
  }

  // ===== Mission setup =====
  setLevelData(opData) {
    this.state.pole.x = opData.pole_x || 400;
    this.state.pole.height = opData.pole_height || 84;
    // `distance` follows the force-level convention: target centre relative to
    // the object. Negative distance = the flag sits to the WEST of the pole.
    this.state.target.x = this.state.pole.x + (opData.distance || 240);
    this.state.target.width = opData.target_width || 64;
    this.sunStart = {
      x: opData.sun_start_x != null ? opData.sun_start_x : this.state.pole.x - 60,
      y: opData.sun_start_y != null ? opData.sun_start_y : 70
    };
    this.resetSun();
  }

  resetSun() {
    this.state.sun.x = this.sunStart.x;
    this.state.sun.y = this.sunStart.y;
    this.state.dragging = false;
    this.state.outcome = null;
    this.outcomeFlash = 0;
    this.hasRemoteTelemetry = false;
    this.netSun = { x: this.state.sun.x, y: this.state.sun.y };
    if (this.canvas) this.canvas.style.cursor = 'grab';
    this.emitShadowUpdate(true);
  }

  // ===== Sun geometry (thin wrappers around the shared verdict module) =====
  elevationDeg() {
    if (!window.ShadowEval) return 90;
    return window.ShadowEval.elevationDeg(this.state.sun.x, this.state.sun.y, this.state.pole.x);
  }

  shadowLength() {
    if (!window.ShadowEval) return 0;
    return window.ShadowEval.shadowLength(this.state.sun.x, this.state.sun.y, this.state.pole.x, this.state.pole.height);
  }

  shadowTipX() {
    if (!window.ShadowEval) return this.state.pole.x;
    return window.ShadowEval.shadowTip(this.state.sun.x, this.state.sun.y, this.state.pole.x, this.state.pole.height).tipX;
  }

  /** 'short' | 'inside' | 'long' for the live HUD zone colouring. */
  zoneForSun() {
    if (!window.ShadowEval) return 'inside';
    const t = this.state.target;
    return window.ShadowEval.zoneFor(this.state.sun.x, this.state.sun.y, this.state.pole.x, this.state.pole.height, t.x, t.width);
  }

  setSun(x, y) {
    const c = window.ShadowEval
      ? window.ShadowEval.clampSun(x, y)
      : { x: Math.max(26, Math.min(854, x)), y: Math.max(40, Math.min(SHADOW_SKY_BOTTOM, y)) };
    this.state.sun.x = c.x;
    this.state.sun.y = c.y;
    this.emitShadowUpdate();
    window.dispatchEvent(new CustomEvent('shadowSunMove', { detail: { sunX: c.x, sunY: c.y } }));
  }

  /** Paint the verdict colour on the tip for a second (called after evaluation). */
  applyOutcome(outcome) {
    this.state.outcome = outcome;
    this.outcomeFlash = 1;
  }

  // ===== Telemetry (Operator → Guide feed, ~30 FPS, change-detected) =====
  emitShadowUpdate(force = false) {
    if (!this.onShadowUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < 33) return;

    const payload = {
      sunX: Math.round(this.state.sun.x * 10) / 10,
      sunY: Math.round(this.state.sun.y * 10) / 10,
      elevation: Math.round(this.elevationDeg() * 10) / 10,
      tipX: Math.round(this.shadowTipX()),
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      isDragging: this.state.dragging
    };

    const last = this.lastPayload;
    if (!force && last && shadowTelemetryEquals(last, payload)) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onShadowUpdate(payload);
  }

  // Latest Operator packet for the Guide's surveillance feed (LERP target).
  pushTelemetry(telemetry) {
    this.lastMiniTelemetry = telemetry;
  }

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
    // grabbing the sun needs a scaled capture radius, not a fixed pixel one.
    const hitSlop = () => {
      const width = this.canvas.getBoundingClientRect().width;
      return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
    };

    const onStart = (e) => {
      if (!this.isAuthority || this.destroyed) return;
      const pos = getPos(e);
      const slop = hitSlop();
      const dx = pos.x - this.state.sun.x;
      const dy = pos.y - this.state.sun.y;
      if ((dx * dx + dy * dy) < (SHADOW_SUN_RADIUS + 18) * (SHADOW_SUN_RADIUS + 18) * slop) {
        this.state.dragging = true;
        this.canvas.style.cursor = 'grabbing';
        if (e.cancelable) e.preventDefault();
        this.emitShadowUpdate(true);
      }
    };

    const onMove = (e) => {
      if (!this.state.dragging || this.destroyed) return;
      if (e.cancelable) e.preventDefault();
      const pos = getPos(e);
      this.setSun(pos.x, pos.y);
    };

    const onEnd = () => {
      if (this.state.dragging) {
        this.state.dragging = false;
        this.canvas.style.cursor = 'grab';
        this.emitShadowUpdate(true);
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

  // ===== Scene rendering (all coordinates in the 880x380 logical space) =====
  // One painter for the operator stage AND the Guide's scaled-down mini feed:
  // callers set the transform, this only knows the logical world.
  drawScene(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const elevT = Math.min(1, Math.max(0, view.elevation / 50));

    // --- sky: dawn warmth ↔ noon blue blended by the live elevation ---
    const sky = ctx.createLinearGradient(0, 0, 0, groundY);
    sky.addColorStop(0, shadowMixColor(SHADOW_SKY_LOW.top, SHADOW_SKY_HIGH.top, elevT));
    sky.addColorStop(0.65, shadowMixColor(SHADOW_SKY_LOW.mid, SHADOW_SKY_HIGH.mid, elevT));
    sky.addColorStop(1, shadowMixColor(SHADOW_SKY_LOW.bot, SHADOW_SKY_HIGH.bot, elevT));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, SHADOW_CANVAS_W, groundY);

    // Compass letters keep "east/west" orders readable on the sky.
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.5)';
    ctx.textAlign = 'left';
    ctx.fillText('E', 22, 46);
    ctx.textAlign = 'right';
    ctx.fillText('W', SHADOW_CANVAS_W - 22, 46);
    ctx.restore();

    this.drawClouds(ctx);

    // --- ground ---
    ctx.fillStyle = SHADOW_GROUND_TOP;
    ctx.fillRect(0, groundY, SHADOW_CANVAS_W, 36);
    ctx.fillStyle = SHADOW_GROUND_BODY;
    ctx.fillRect(0, groundY + 36, SHADOW_CANVAS_W, SHADOW_CANVAS_H - groundY - 36);
    ctx.fillStyle = '#2B3539';
    ctx.fillRect(0, groundY, SHADOW_CANVAS_W, 3);

    this.drawRuler(ctx, view.poleX);
    if (this.showTarget) this.drawTargetPad(ctx, view);
    this.drawShadow(ctx, view);
    this.drawBeam(ctx, view);
    this.drawPole(ctx, view);
    this.drawSun(ctx, view);
    if (view.dragging) this.drawDragRing(ctx, view);
    if (this.outcomeFlash > 0) this.drawOutcomeFlash(ctx, view);
  }

  // Pixel clouds drift slowly; pure decoration, kept flat by the notebook style.
  drawClouds(ctx) {
    const clouds = [
      { x: 150, y: 84, s: 1.0 },
      { x: 470, y: 56, s: 0.7 },
      { x: 700, y: 104, s: 0.85 }
    ];
    ctx.save();
    ctx.globalAlpha = 0.55;
    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      const cx = Math.round((c.x + this.globalTime * (4 + i * 2)) % (SHADOW_CANVAS_W + 120)) - 60;
      const cy = c.y;
      const s = c.s;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(cx, cy, 66 * s, 16 * s);
      ctx.fillRect(cx + 14 * s, cy - 10 * s, 30 * s, 12 * s);
      ctx.fillRect(cx - 10 * s, cy + 6 * s, 20 * s, 8 * s);
    }
    ctx.restore();
  }

  // Ground ruler anchored at the pole: the Guide orders distances in "steps",
  // e.g. "the flag is 240 px away", and this ruler makes them readable.
  drawRuler(ctx, poleX) {
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.45)';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.font = '6px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let d = -420; d <= 420; d += 60) {
      const x = poleX + d;
      if (x < 20 || x > SHADOW_CANVAS_W - 20) continue;
      const isZero = d === 0;
      const isMajor = d % 120 === 0;
      const len = isZero ? 13 : (isMajor ? 11 : 7);
      ctx.beginPath();
      ctx.moveTo(x, SHADOW_GROUND_Y + 5);
      ctx.lineTo(x, SHADOW_GROUND_Y + 5 + len);
      ctx.stroke();
      if (isMajor || isZero) ctx.fillText(isZero ? '0' : (d > 0 ? `+${d}` : `${d}`), x, SHADOW_GROUND_Y + 24);
    }
    ctx.restore();
  }

  drawTargetPad(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const half = view.targetWidth / 2;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;
    const zone = view.zone;

    // Zone colour: sage while the tip sits inside the band (like the force
    // levels' dial), amber while short of it, terracotta once past it.
    let fill;
    if (zone === 'inside') fill = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    else if (zone === 'long') fill = 'rgba(224, 109, 83, ' + (0.22 + pulse * 0.14) + ')';
    else fill = 'rgba(232, 185, 73, ' + (0.24 + pulse * 0.16) + ')';

    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(view.targetX - half, groundY, view.targetWidth, 22);
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 3;
    ctx.strokeRect(view.targetX - half, groundY, view.targetWidth, 22);
    ctx.restore();

    this.drawFlagSprite(ctx, view.targetX, groundY);
  }

  // The shared pixel flag sprite from the force levels keeps every mission
  // visually consistent; falls back to a drawn flag if the asset is missing.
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
      ctx.fillStyle = '#2B3539';
      ctx.fillRect(x - 1.5, groundY - 60 + bob, 3, 60);
      ctx.fillStyle = '#E8B949';
      ctx.fillRect(x + 1, groundY - 60 + bob, 20, 12);
      ctx.restore();
    }

    ctx.save();
    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = '#2B3539';
    ctx.textAlign = 'center';
    ctx.fillText('TARGET', x, groundY - 82);
    ctx.restore();
  }

  // The actual shadow: a tapered dark slab along the ground from the pole base
  // to the tip, plus a small marker triangle at the exact tip position.
  drawShadow(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const tipX = Math.max(6, Math.min(SHADOW_CANVAS_W - 6, view.tipX));
    const baseX = view.poleX;
    if (Math.abs(tipX - baseX) < 4) return;

    ctx.save();
    ctx.fillStyle = 'rgba(43, 53, 57, 0.30)';
    ctx.beginPath();
    ctx.moveTo(Math.min(baseX, tipX), groundY);
    ctx.lineTo(Math.min(baseX, tipX), groundY - 9);
    ctx.lineTo(Math.max(baseX, tipX), groundY - 3);
    ctx.lineTo(Math.max(baseX, tipX), groundY);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(43, 53, 57, 0.38)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(Math.min(baseX, tipX), groundY - 9);
    ctx.lineTo(Math.max(baseX, tipX), groundY - 3);
    ctx.stroke();

    // Tip marker: a small ink tick so the exact landing point is visible.
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(tipX, groundY - 15);
    ctx.lineTo(tipX, groundY + 1);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tipX - 5, groundY - 9);
    ctx.lineTo(tipX, groundY - 15);
    ctx.lineTo(tipX + 5, groundY - 9);
    ctx.closePath();
    ctx.fillStyle = '#2B3539';
    ctx.fill();
    ctx.restore();
  }

  // The light ray that forms the shadow: dashed line from the pole top to the
  // tip — the exact geometry the verdict uses, drawn as the school diagram.
  drawBeam(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const topX = view.poleX;
    const topY = groundY - view.poleHeight;
    const tipX = Math.max(6, Math.min(SHADOW_CANVAS_W - 6, view.tipX));
    if (Math.abs(tipX - topX) < 6) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(232, 185, 73, 0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(tipX, groundY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead partway down the ray: light travels from the sun through the
    // pole top into the ground (this line IS the shadow-forming ray).
    const len = Math.hypot(tipX - topX, groundY - topY);
    const ux = (tipX - topX) / len;
    const uy = (groundY - topY) / len;
    const aX = topX + ux * len * 0.32;
    const aY = topY + uy * len * 0.32;
    ctx.strokeStyle = 'rgba(232, 185, 73, 0.95)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(aX - uy * 5 - ux * 6, aY + ux * 5 - uy * 6);
    ctx.lineTo(aX, aY);
    ctx.lineTo(aX + uy * 5 - ux * 6, aY - ux * 5 - uy * 6);
    ctx.stroke();
    ctx.restore();
  }

  // The striped measuring post (gnomon) + ball cap, standing at `poleX`.
  drawPole(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const h = view.poleHeight;
    const w = SHADOW_POLE_WIDTH;
    const x = view.poleX - w / 2;
    const y = groundY - h;

    ctx.save();

    // Contact shadow under the post (same ink as the crate's).
    ctx.fillStyle = 'rgba(43, 53, 57, 0.25)';
    ctx.fillRect(Math.round(x) - 2, groundY + 2, w + 4, 5);

    // Striped paper body
    ctx.fillStyle = '#FAF8F4';
    ctx.fillRect(x, y, w, h);
    const seg = 14;
    for (let sy = 0; y + sy < groundY; sy += seg) {
      const idx = Math.round(sy / seg);
      ctx.fillStyle = idx % 2 === 0 ? 'rgba(192, 87, 63, 0.16)' : 'rgba(74, 124, 89, 0.10)';
      ctx.fillRect(x, y + sy, w, Math.min(seg, groundY - (y + sy)) - 2);
      ctx.fillStyle = 'rgba(43, 53, 57, 0.35)';
      ctx.fillRect(x, y + sy + seg - 2, w, 2);
    }
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);

    // Ball cap
    ctx.fillStyle = '#2B3539';
    ctx.beginPath();
    ctx.arc(view.poleX, y - 5, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.arc(view.poleX, y - 5, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  drawSun(ctx, view) {
    const sunX = view.sunX;
    const sunY = view.sunY;
    const r = SHADOW_SUN_RADIUS;

    ctx.save();

    // 9 rotating spokes: the classic child-drawing sun, kept flat.
    ctx.strokeStyle = '#E8B949';
    ctx.lineWidth = 3;
    const rot = this.globalTime * 0.35;
    for (let i = 0; i < 9; i++) {
      const a = rot + (i / 9) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(sunX + Math.cos(a) * (r + 4), sunY + Math.sin(a) * (r + 4));
      ctx.lineTo(sunX + Math.cos(a) * (r + 11), sunY + Math.sin(a) * (r + 11));
      ctx.stroke();
    }

    ctx.fillStyle = '#F4C84A';
    ctx.beginPath();
    ctx.arc(sunX, sunY, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Small highlight dot keeps the eye on the disc itself.
    ctx.fillStyle = 'rgba(255, 250, 220, 0.9)';
    ctx.beginPath();
    ctx.arc(sunX - r * 0.3, sunY - r * 0.35, r * 0.28, 0, Math.PI * 2);
    ctx.fill();

    // Sun elevation chip (same tag style as the force vector's "N" label).
    const elev = Math.round(view.elevation);
    const chipText = `${elev}°`;
    ctx.font = '9px "Press Start 2P", monospace';
    const chipW = ctx.measureText(chipText).width + 16;
    const chipX = sunX - chipW / 2;
    const chipY = sunY - r - 30;
    ctx.fillStyle = '#FAF8F4';
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(chipX, chipY, chipW, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#2B3539';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chipText, sunX, chipY + 11);

    ctx.restore();
  }

  drawDragRing(ctx, view) {
    ctx.save();
    const pulse = (Math.sin(this.globalTime * 9) + 1) / 2;
    ctx.strokeStyle = 'rgba(224, 109, 83, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(view.sunX, view.sunY, SHADOW_SUN_RADIUS + 8 + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Verdict feedback ring around the tip + a snap flash on the pad.
  drawOutcomeFlash(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const tipX = Math.max(6, Math.min(SHADOW_CANVAS_W - 6, view.tipX));
    const success = view.outcome === 'success';
    const color = success ? '#4A7C59' : '#E06D53';
    const t = 1 - this.outcomeFlash;

    ctx.save();
    ctx.globalAlpha = Math.max(0, this.outcomeFlash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(tipX, groundY - 4, 10 + t * 26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // ===== Per-frame views =====
  buildLocalView() {
    const SE = window.ShadowEval;
    const zone = this.zoneForSun();
    const tip = SE
      ? SE.shadowTip(this.state.sun.x, this.state.sun.y, this.state.pole.x, this.state.pole.height)
      : { tipX: this.state.pole.x, side: 0, length: 0 };
    return {
      sunX: this.state.sun.x,
      sunY: this.state.sun.y,
      elevation: SE ? SE.elevationDeg(this.state.sun.x, this.state.sun.y, this.state.pole.x) : 90,
      tipX: tip.tipX,
      poleX: this.state.pole.x,
      poleHeight: this.state.pole.height,
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      zone,
      dragging: this.state.dragging,
      outcome: this.state.outcome
    };
  }

  buildRemoteView(telemetry) {
    const SE = window.ShadowEval;
    const pole = this.state.pole;
    const target = this.state.target;
    const clampSunP = window.ShadowEval ? window.ShadowEval.clampSun(telemetry.sunX, telemetry.sunY) : telemetry;
    const zone = SE
      ? SE.zoneFor(clampSunP.x, clampSunP.y, pole.x, pole.height, target.x, target.width)
      : 'inside';
    const tip = SE
      ? SE.shadowTip(clampSunP.x, clampSunP.y, pole.x, pole.height)
      : { tipX: telemetry.tipX, side: 0, length: 0 };
    return {
      sunX: clampSunP.x,
      sunY: clampSunP.y,
      elevation: telemetry.elevation != null ? telemetry.elevation
        : (SE ? SE.elevationDeg(clampSunP.x, clampSunP.y, pole.x) : 90),
      tipX: tip.tipX,
      poleX: pole.x,
      poleHeight: pole.height,
      targetX: target.x,
      targetWidth: target.width,
      zone,
      dragging: telemetry.isDragging,
      outcome: null
    };
  }

  renderMain() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const { w, h } = this.logicalSize;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SHADOW_CANVAS_W, SHADOW_CANVAS_H);
    this.drawScene(ctx, this.buildLocalView());
    ctx.restore();
  }

  renderMini() {
    if (!this.miniCtx || !this.lastMiniTelemetry) return;
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;

    // 60 FPS LERP — glide toward the latest network sun position.
    if (!this.hasRemoteTelemetry) {
      this.netSun = { x: this.lastMiniTelemetry.sunX, y: this.lastMiniTelemetry.sunY };
      this.hasRemoteTelemetry = true;
    }
    this.netSun.x += (this.lastMiniTelemetry.sunX - this.netSun.x) * 0.2;
    this.netSun.y += (this.lastMiniTelemetry.sunY - this.netSun.y) * 0.2;
    const view = this.buildRemoteView({ ...this.lastMiniTelemetry, sunX: this.netSun.x, sunY: this.netSun.y });

    ctx.save();
    // Same non-uniform squash the force feed uses: full scene, scaled down.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.scale((w / SHADOW_CANVAS_W), (h / SHADOW_CANVAS_H));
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
    let mainVisible = true;
    let miniVisible = false;

    const isCanvasVisible = (canvas) => {
      if (!canvas || document.hidden === true || canvas.isConnected === false) return false;
      return canvas.offsetParent !== null;
    };

    const loop = (currentTime) => {
      if (this.destroyed) return;

      const dt = Math.min(0.04, Math.max(0.001, (currentTime - lastTime) / 1000));
      lastTime = currentTime;
      // Cheap advance always: cloud drift + flash decay, even while hidden.
      this.globalTime += dt;
      if (this.outcomeFlash > 0) this.outcomeFlash = Math.max(0, this.outcomeFlash - dt);

      // Visibility is re-read every frame here: offsetParent reads are cheap
      // enough for one canvas, and the stage swap happens mid-mission.
      mainVisible = isCanvasVisible(this.canvas);
      miniVisible = this.miniCanvas ? isCanvasVisible(this.miniCanvas) : false;

      if (mainVisible) {
        this.renderMain();
      }
      // The guide feed animates even while its OWN main canvas is hidden.
      if (miniVisible && this.lastMiniTelemetry && currentTime >= nextMiniRender) {
        nextMiniRender = currentTime + 33;
        this.renderMini();
      }

      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }
}

// The flag sprite is shared with physics.js: same texture loader, same asset.
ShadowSimulation.prototype.loadTextures = function () {
  this.textures = {};
  if (typeof getTextureImage === 'function' && typeof onTextureReady === 'function' && window.TEXTURE_ASSETS) {
    onTextureReady(getTextureImage(window.TEXTURE_ASSETS.target), (img) => {
      if (this.destroyed) return;
      this.textures.target = img;
    });
  }
};
ShadowSimulation.prototype.loadTextures();

window.ShadowSimulation = ShadowSimulation;

/** Clean teardown for shadow ↔ physics ↔ quiz level switches. */
window.destroyShadowEngine = function () {
  if (window.__shadowEngine) {
    window.__shadowEngine.destroy();
    window.__shadowEngine = null;
  }
};

window.createShadowEngine = function (isAuthority, opts = {}) {
  if (window.__shadowEngine) {
    window.__shadowEngine.destroy();
    window.__shadowEngine = null;
  }
  window.addCanvas('shadow-canvas-container', 'shadow-canvas', SHADOW_CANVAS_W, SHADOW_CANVAS_H);
  window.addCanvas('mini-canvas-wrapper', 'mini-shadow-canvas', 600, 280);
  const engine = new ShadowSimulation('shadow-canvas', 'mini-shadow-canvas', opts);
  engine.isAuthority = isAuthority !== false;
  window.__shadowEngine = engine;
  return engine;
};
