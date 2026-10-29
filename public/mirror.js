/**
 * Light & mirror engine + canvas renderer (levels 16-20). The Operator drags
 * the MIRROR's tilt; a fixed horizontal laser from the west emitter bounces
 * off it under the law of reflection and must land on the receiver PAD that
 * (in co-op) only the Guide's screen shows — the verdict math lives in
 * mirror-eval.js, the same module the co-op server require()s.
 *
 * Structure mirrors shadow.js: HiDPI canvases, one authority client (the
 * Operator) that emits ~30 FPS telemetry with change detection, a Guide feed
 * that LERPs toward the last remote packet, and a procedural scene with the
 * shared flag sprite. With a flat mirror and horizontal light, a strip tilt
 * of α° sends the beam at 2α — tilt past 45° and the light hurries WEST.
 */

// Engine constants. They are mirrored in mirror-eval.js and cross-checked in
// the constructor — the same fail-loudly contract shadow.js/physics.js have.
const MIRROR_CANVAS_W = 880;
const MIRROR_CANVAS_H = 380;
const MIRROR_GROUND_Y = 290;
const MIRROR_STRIP_LENGTH = 46;  // visual length of the mirrored strip
const MIRROR_STRIP_WIDTH = 11;   // visual thickness
const MIRROR_HANDLE_RADIUS = 15; // grabbable knob radius at the free end

// Light-lab palette: pale chalk-paper wall, the same sand ground as the
// force levels, plus the gold beam colours from shadow.js.
const MIRROR_WALL_TOP = '#F6EFE0';
const MIRROR_WALL_BOT = '#EDE2C9';
const MIRROR_INKC = '#2B3539';
const MIRROR_BEAM_IN = '#E8B949';   // incoming laser (gold)
const MIRROR_BEAM_OUT = '#E06D53';  // reflected beam (terracotta-ish kept warm)

const MIRROR_TELEMETRY_KEYS = ['angle', 'tipX', 'targetX', 'isDragging'];

function mirrorTelemetryEquals(a, b) {
  for (const k of MIRROR_TELEMETRY_KEYS) if (a[k] !== b[k]) return false;
  return true;
}

// ==================== Mirror engine ====================
class MirrorSimulation {
  constructor(canvasId, miniCanvasId = null, opts = {}) {
    this.canvasId = canvasId;
    this.miniCanvasId = miniCanvasId;
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

    this.miniCanvas = miniCanvasId ? document.getElementById(miniCanvasId) : null;
    this.miniCtx = this.miniCanvas ? this.miniCanvas.getContext('2d') : null;

    // Blind Operator build (co-op): emitter, mirror and beams still draw, but
    // the receiver pad/flag does not — only the Guide (and solo mode) sees it.
    this.showTarget = opts.showTarget !== false;

    if (window.MirrorEval) {
      const ME = window.MirrorEval;
      const drift = [];
      if (ME.GROUND_Y !== MIRROR_GROUND_Y) drift.push(`GROUND_Y ${ME.GROUND_Y}!=${MIRROR_GROUND_Y}`);
      if (ME.CANVAS_W !== MIRROR_CANVAS_W) drift.push(`CANVAS_W ${ME.CANVAS_W}!=${MIRROR_CANVAS_W}`);
      if (ME.CANVAS_H !== MIRROR_CANVAS_H) drift.push(`CANVAS_H ${ME.CANVAS_H}!=${MIRROR_CANVAS_H}`);
      if (drift.length) throw new Error('mirror-eval.js out of sync with engine: ' + drift.join(', '));
    }

    this.state = {
      emitter: { x: 70, y: 210 },
      pivot: { x: 320, y: 200 },
      angle: 12,               // strip tilt from the horizontal, degrees
      target: { x: 600, width: 70 },
      dragging: false,
      outcome: null
    };
    this.angleStart = 12;
    this.outcomeFlash = 0;

    this.globalTime = 0;
    this.isAuthority = true;
    this.lastMiniTelemetry = null;

    this.netAngle = 12;
    this.hasRemoteTelemetry = false;

    this.onMirrorUpdate = null; // 30 FPS packet sink (socket / readouts / audio)
    this.lastEmitTime = 0;
    this.lastPayload = null;

    this.rafId = null;
    this.destroyed = false;
    this.boundHandlers = [];

    this.setupHiDPI();
    this.initListeners();
    this.startLoop();
  }

  // ===== High-DPI / Retina crispness (same pattern as shadow.js) =====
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
      w: this.canvas ? (parseInt(this.canvas.dataset.logicalW, 10) || MIRROR_CANVAS_W) : MIRROR_CANVAS_W,
      h: this.canvas ? (parseInt(this.canvas.dataset.logicalH, 10) || MIRROR_CANVAS_H) : MIRROR_CANVAS_H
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
    this.onMirrorUpdate = null;
  }

  // ===== Mission setup =====
  setLevelData(opData) {
    this.state.emitter.x = opData.emitter_x || 70;
    this.state.emitter.y = opData.emitter_y || 210;
    this.state.pivot.x = opData.pivot_x || 320;
    this.state.pivot.y = opData.pivot_y || 200;
    // `distance` follows the campaign convention: pad centre relative to the
    // mirror pivot. Negative distance = the pad sits to the WEST of the mirror.
    this.state.target.x = this.state.pivot.x + (opData.distance || 280);
    this.state.target.width = opData.target_width || 70;
    this.angleStart = opData.angle_start != null ? opData.angle_start : 12;
    this.resetMirror();
  }

  resetMirror() {
    this.state.angle = this.angleStart;
    this.state.dragging = false;
    this.state.outcome = null;
    this.outcomeFlash = 0;
    this.hasRemoteTelemetry = false;
    this.netAngle = this.state.angle;
    if (this.canvas) this.canvas.style.cursor = 'grab';
    this.emitMirrorUpdate(true);
  }

  // ===== Beam geometry (thin wrappers around the shared verdict module) =====
  angleDeg() {
    return window.MirrorEval ? window.MirrorEval.clampAngle(this.state.angle) : this.state.angle;
  }

  beamTip() {
    if (!window.MirrorEval) return { landed: true, tipX: this.state.pivot.x + 300 };
    return window.MirrorEval.beamTip(this.state.pivot.x, this.state.pivot.y, this.angleDeg());
  }

  beamReach() {
    if (!window.MirrorEval) return 0;
    return window.MirrorEval.beamReach(this.state.pivot.x, this.state.pivot.y, this.angleDeg());
  }

  /** 'short' | 'inside' | 'long' for the live HUD zone colouring. */
  zoneForBeam() {
    if (!window.MirrorEval) return 'inside';
    const t = this.state.target;
    return window.MirrorEval.zoneFor(this.angleDeg(), this.state.pivot.x, this.state.pivot.y, t.x, t.width);
  }

  setAngle(angleDeg) {
    const a = window.MirrorEval
      ? window.MirrorEval.clampAngle(angleDeg)
      : Math.max(-84, Math.min(84, angleDeg || 0));
    this.state.angle = a;
    this.emitMirrorUpdate();
    window.dispatchEvent(new CustomEvent('mirrorMove', { detail: { angle: a } }));
  }

  /** Paint the verdict colour around the landing point for a second. */
  applyOutcome(outcome) {
    this.state.outcome = outcome;
    this.outcomeFlash = 1;
  }

  // Where the outgoing beam segment ends on the canvas: ground tip when it
  // lands, otherwise the stage edge (beam leaving through the sky/edge).
  beamEndPoint() {
    const p = this.state.pivot;
    const tip = this.beamTip();
    if (tip.landed) return { x: tip.tipX, y: MIRROR_GROUND_Y, landed: true };
    const rad = window.MirrorEval
      ? window.MirrorEval.outgoingAngleRad(this.angleDeg())
      : 2 * this.angleDeg() * Math.PI / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    let t = Infinity;
    if (dy < -0.0001) t = Math.min(t, (6 - p.y) / dy);
    if (dx > 0.0001) t = Math.min(t, (MIRROR_CANVAS_W - 6 - p.x) / dx);
    if (dx < -0.0001) t = Math.min(t, (6 - p.x) / dx);
    if (!isFinite(t)) return { x: p.x + dx * 400, y: p.y + dy * 400, landed: false };
    return { x: p.x + dx * t, y: p.y + dy * t, landed: false };
  }

  // ===== Telemetry (Operator → Guide feed, ~30 FPS, change-detected) =====
  emitMirrorUpdate(force = false) {
    if (!this.onMirrorUpdate) return;
    const now = Date.now();
    if (!force && now - this.lastEmitTime < 33) return;

    const tip = this.beamTip();
    const payload = {
      angle: Math.round(this.angleDeg() * 10) / 10,
      tipX: tip.landed ? Math.round(tip.tipX) : -1,
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      isDragging: this.state.dragging
    };

    const last = this.lastPayload;
    if (!force && last && mirrorTelemetryEquals(last, payload)) return;

    this.lastEmitTime = now;
    this.lastPayload = payload;
    this.onMirrorUpdate(payload);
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

    // Same hit-slop trick as the shadow drag: the stage shrinks on phones, so
    // grabbing the strip needs a scaled capture margin.
    const hitSlop = () => {
      const width = this.canvas.getBoundingClientRect().width;
      return Math.min(2.2, Math.max(1, this.logicalSize.w / (width || this.logicalSize.w)));
    };

    // Point -> segment distance against the current strip line.
    const distToStrip = (pos) => {
      const rad = this.angleDeg() * Math.PI / 180;
      const half = MIRROR_STRIP_LENGTH / 2;
      const p = this.state.pivot;
      const x1 = p.x - Math.cos(rad) * half;
      const y1 = p.y - Math.sin(rad) * half;
      const x2 = p.x + Math.cos(rad) * half;
      const y2 = p.y + Math.sin(rad) * half;
      const lenSq = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1) || 1;
      let t = ((pos.x - x1) * (x2 - x1) + (pos.y - y1) * (y2 - y1)) / lenSq;
      t = Math.max(0, Math.min(1, t));
      const cx = x1 + t * (x2 - x1);
      const cy = y1 + t * (y2 - y1);
      return Math.hypot(pos.x - cx, pos.y - cy);
    };

    const onStart = (e) => {
      if (!this.isAuthority || this.destroyed) return;
      if (distToStrip(getPos(e)) < MIRROR_HANDLE_RADIUS + 16 * hitSlop()) {
        this.state.dragging = true;
        this.canvas.style.cursor = 'grabbing';
        if (e.cancelable) e.preventDefault();
        this.emitMirrorUpdate(true);
      }
    };

    const onMove = (e) => {
      if (!this.state.dragging || this.destroyed) return;
      if (e.cancelable) e.preventDefault();
      const pos = getPos(e);
      const p = this.state.pivot;
      const deg = window.MirrorEval
        ? window.MirrorEval.pointerToAngle(pos.x, pos.y, p.x, p.y)
        : Math.atan2(Math.abs(pos.y - p.y), Math.abs(pos.x - p.x)) * 180 / Math.PI * Math.sign(pos.y - p.y || 1);
      this.setAngle(deg);
    };

    const onEnd = () => {
      if (this.state.dragging) {
        this.state.dragging = false;
        this.canvas.style.cursor = 'grab';
        this.emitMirrorUpdate(true);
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
    const groundY = MIRROR_GROUND_Y;

    // --- light-lab wall + faint chalk rules ---
    const wall = ctx.createLinearGradient(0, 0, 0, groundY);
    wall.addColorStop(0, MIRROR_WALL_TOP);
    wall.addColorStop(1, MIRROR_WALL_BOT);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, MIRROR_CANVAS_W, groundY);
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.06)';
    ctx.lineWidth = 1;
    for (let y = 26; y < groundY - 8; y += 26) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(MIRROR_CANVAS_W, y);
      ctx.stroke();
    }

    // Kid-readable lesson caption painted faintly into the wallpaper.
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.16)';
    ctx.textAlign = 'center';
    ctx.fillText('ANGLE BOUNCED IN = ANGLE BOUNCED OUT', MIRROR_CANVAS_W / 2, 24);
    ctx.fillText('LIGHT TRAVELS IN STRAIGHT LINES', MIRROR_CANVAS_W / 2, 40);
    ctx.restore();

    // Compass letters keep "east/west" orders readable on the wall.
    ctx.save();
    ctx.font = '8px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.5)';
    ctx.textAlign = 'left';
    ctx.fillText('W', 22, 58);
    ctx.textAlign = 'right';
    ctx.fillText('E', MIRROR_CANVAS_W - 22, 58);
    ctx.restore();

    // --- ground ---
    ctx.fillStyle = '#EFD9AA';
    ctx.fillRect(0, groundY, MIRROR_CANVAS_W, 36);
    ctx.fillStyle = '#E2C496';
    ctx.fillRect(0, groundY + 36, MIRROR_CANVAS_W, MIRROR_CANVAS_H - groundY - 36);
    ctx.fillStyle = MIRROR_INKC;
    ctx.fillRect(0, groundY, MIRROR_CANVAS_W, 3);

    this.drawRuler(ctx, view.pivotX);
    if (this.showTarget) this.drawTargetPad(ctx, view);
    this.drawBeam(ctx, view);
    this.drawEmitter(ctx, view);
    this.drawMirror(ctx, view);
    if (view.dragging) this.drawDragRing(ctx, view);
    if (this.outcomeFlash > 0) this.drawOutcomeFlash(ctx, view);
  }

  // Ground ruler anchored at the mirror pivot: the Guide orders "distances",
  // e.g. "the pad is 340 px away" — this ruler makes them readable.
  drawRuler(ctx, pivotX) {
    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.45)';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.font = '6px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let d = -420; d <= 420; d += 60) {
      const x = pivotX + d;
      if (x < 20 || x > MIRROR_CANVAS_W - 20) continue;
      const isZero = d === 0;
      const isMajor = d % 120 === 0;
      const len = isZero ? 13 : (isMajor ? 11 : 7);
      ctx.beginPath();
      ctx.moveTo(x, MIRROR_GROUND_Y + 5);
      ctx.lineTo(x, MIRROR_GROUND_Y + 5 + len);
      ctx.stroke();
      if (isMajor || isZero) ctx.fillText(isZero ? '0' : (d > 0 ? `+${d}` : `${d}`), x, MIRROR_GROUND_Y + 24);
    }
    ctx.restore();
  }

  drawTargetPad(ctx, view) {
    const groundY = MIRROR_GROUND_Y;
    const half = view.targetWidth / 2;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;
    const zone = view.zone;

    // Zone colour: sage while the spot sits inside the band, amber short,
    // terracotta long — the same state language the shadow pad uses.
    let fill;
    if (zone === 'inside') fill = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    else if (zone === 'long') fill = 'rgba(224, 109, 83, ' + (0.22 + pulse * 0.14) + ')';
    else fill = 'rgba(232, 185, 73, ' + (0.24 + pulse * 0.16) + ')';

    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(view.targetX - half, groundY, view.targetWidth, 22);
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 3;
    ctx.strokeRect(view.targetX - half, groundY, view.targetWidth, 22);
    ctx.restore();

    this.drawFlagSprite(ctx, view.targetX, groundY);
  }

  // The shared pixel flag sprite from the other missions keeps every target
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
      ctx.fillStyle = MIRROR_INKC;
      ctx.fillRect(x - 1.5, groundY - 60 + bob, 3, 60);
      ctx.fillStyle = '#E8B949';
      ctx.fillRect(x + 1, groundY - 60 + bob, 20, 12);
      ctx.restore();
    }
    ctx.save();
    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = MIRROR_INKC;
    ctx.textAlign = 'center';
    ctx.fillText('RECEIVER', x, groundY - 82);
    ctx.restore();
  }

  // The two light paths: the fixed incoming laser and the tilted reflection.
  drawBeam(ctx, view) {
    const p = this.state.pivot;
    const end = view.beamEnd;

    // Incoming: solid laser from the emitter box to the mirror centre.
    ctx.save();
    ctx.strokeStyle = 'rgba(232, 185, 73, 0.95)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(view.emitterX, view.emitterY);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();

    // Outgoing: dashed reflected ray with a matching arrowhead.
    if (!(Math.abs(end.x - p.x) < 6 && Math.abs(end.y - p.y) < 6)) {
      ctx.strokeStyle = 'rgba(224, 109, 83, 0.95)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const len = Math.hypot(end.x - p.x, end.y - p.y);
      const ux = (end.x - p.x) / len;
      const uy = (end.y - p.y) / len;
      const aX = p.x + ux * len * 0.38;
      const aY = p.y + uy * len * 0.38;
      ctx.beginPath();
      ctx.moveTo(aX - uy * 5.5 - ux * 6, aY + ux * 5.5 - uy * 6);
      ctx.lineTo(aX, aY);
      ctx.lineTo(aX + uy * 5.5 - ux * 6, aY - ux * 5.5 - uy * 6);
      ctx.stroke();
    }
    ctx.restore();

    // Landing spot: a glowing pool where the light meets the ground.
    if (view.tipLanded) {
      ctx.save();
      ctx.fillStyle = 'rgba(224, 109, 83, ' + (0.28 + (Math.sin(this.globalTime * 5) + 1) / 2 * 0.18) + ')';
      ctx.beginPath();
      ctx.ellipse(view.tipX, groundPlaneY(), 13, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Tip marker: ink tick so the exact landing point stays readable.
      ctx.strokeStyle = MIRROR_INKC;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(view.tipX, groundPlaneY() - 15);
      ctx.lineTo(view.tipX, groundPlaneY() + 1);
      ctx.stroke();
      ctx.restore();
    }
  }

  // The laser emitter device on the west wall.
  drawEmitter(ctx, view) {
    const ex = view.emitterX;
    const ey = view.emitterY;

    ctx.save();
    // Wall bracket
    ctx.fillStyle = MIRROR_INKC;
    ctx.fillRect(ex - 20, ey - 4, 14, 8);

    // Box body with a warm lens
    ctx.fillStyle = '#FAF8F4';
    ctx.fillRect(ex - 12, ey - 13, 24, 26);
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 2;
    ctx.strokeRect(ex - 12, ey - 13, 24, 26);
    ctx.fillStyle = '#E8B949';
    ctx.beginPath();
    ctx.arc(ex + 12, ey, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = MIRROR_INKC;
    ctx.stroke();

    // Label
    ctx.font = '6px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.6)';
    ctx.textAlign = 'left';
    ctx.fillText('LASER SOURCE', ex - 14, ey + 36);
    ctx.restore();
  }

  // The striped mirror strip rotating around the pivot pin, plus an angle chip.
  drawMirror(ctx, view) {
    const p = this.state.pivot;
    const rad = view.angle * Math.PI / 180;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(rad);

    // Paper body with alternating tints (reads as a thin mirrored slab).
    const half = MIRROR_STRIP_LENGTH / 2;
    ctx.fillStyle = '#FAF8F4';
    ctx.fillRect(-half, -MIRROR_STRIP_WIDTH / 2, MIRROR_STRIP_LENGTH, MIRROR_STRIP_WIDTH);
    const seg = 9;
    for (let sx = -half, i = 0; sx < half; sx += seg, i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(192, 87, 63, 0.20)' : 'rgba(74, 124, 89, 0.16)';
      ctx.fillRect(sx, -MIRROR_STRIP_WIDTH / 2, Math.min(seg, MIRROR_STRIP_LENGTH - (sx + half)), MIRROR_STRIP_WIDTH);
      ctx.fillStyle = 'rgba(43, 53, 57, 0.35)';
      ctx.fillRect(sx + seg - 2, -MIRROR_STRIP_WIDTH / 2, 2, MIRROR_STRIP_WIDTH);
    }
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 2;
    ctx.strokeRect(-half, -MIRROR_STRIP_WIDTH / 2, MIRROR_STRIP_LENGTH, MIRROR_STRIP_WIDTH);

    // Grab knob on the free (east) end so the draggable end reads clearly.
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.arc(half, 0, MIRROR_HANDLE_RADIUS - 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Pivot pin on top of the strip
    ctx.save();
    ctx.fillStyle = MIRROR_INKC;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FAF8F4';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Angle chip (same tag style as the sun's elevation chip).
    const chipText = `${Math.round(view.angle)}°`;
    ctx.save();
    ctx.font = '9px "Press Start 2P", monospace';
    const chipW = ctx.measureText(chipText).width + 16;
    const chipX = p.x - chipW / 2;
    const chipY = p.y + MIRROR_HANDLE_RADIUS + 12;
    ctx.fillStyle = '#FAF8F4';
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(chipX, chipY, chipW, 22, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = MIRROR_INKC;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chipText, p.x, chipY + 11);
    ctx.restore();
  }

  drawDragRing(ctx, view) {
    const rad = view.angle * Math.PI / 180;
    const half = MIRROR_STRIP_LENGTH / 2;
    const hx = view.pivotX + Math.cos(rad) * half;
    const hy = view.pivotY + Math.sin(rad) * half;
    ctx.save();
    const pulse = (Math.sin(this.globalTime * 9) + 1) / 2;
    ctx.strokeStyle = 'rgba(224, 109, 83, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(hx, hy, MIRROR_HANDLE_RADIUS + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Verdict feedback ring around the landing point + snap flash.
  drawOutcomeFlash(ctx, view) {
    const success = view.outcome === 'success';
    const color = success ? '#4A7C59' : '#E06D53';
    const t = 1 - this.outcomeFlash;
    const focus = view.tipLanded
      ? { x: view.tipX, y: groundPlaneY() - 4 }
      : { x: view.pivotX, y: view.pivotY };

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
    const ME = window.MirrorEval;
    const zone = this.zoneForBeam();
    const tip = this.beamTip();
    const beamEnd = this.beamEndPoint();
    return {
      angle: this.angleDeg(),
      emitterX: this.state.emitter.x,
      emitterY: this.state.emitter.y,
      pivotX: this.state.pivot.x,
      pivotY: this.state.pivot.y,
      tipX: tip.landed ? tip.tipX : null,
      tipLanded: tip.landed,
      beamEnd,
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      zone,
      dragging: this.state.dragging,
      outcome: this.state.outcome
    };
  }

  buildRemoteView(telemetry) {
    const ME = window.MirrorEval;
    const pivot = this.state.pivot;
    const target = this.state.target;
    const angle = ME ? ME.clampAngle(telemetry.angle) : telemetry.angle;
    const zone = ME
      ? ME.zoneFor(angle, pivot.x, pivot.y, target.x, target.width)
      : 'inside';
    const tip = ME
      ? ME.beamTip(pivot.x, pivot.y, angle)
      : { landed: telemetry.tipX >= 0, tipX: telemetry.tipX };
    const rad = ME ? ME.outgoingAngleRad(angle) : 2 * angle * Math.PI / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    const beamEnd = tip.landed
      ? { x: tip.tipX, y: MIRROR_GROUND_Y, landed: true }
      : { x: pivot.x + dx * 200, y: pivot.y + dy * 200, landed: false };
    return {
      angle,
      emitterX: this.state.emitter.x,
      emitterY: this.state.emitter.y,
      pivotX: pivot.x,
      pivotY: pivot.y,
      tipX: tip.landed ? tip.tipX : null,
      tipLanded: tip.landed,
      beamEnd,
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
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, MIRROR_CANVAS_W, MIRROR_CANVAS_H);
    this.drawScene(ctx, this.buildLocalView());
    ctx.restore();
  }

  renderMini() {
    if (!this.miniCtx || !this.lastMiniTelemetry) return;
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;

    // 60 FPS LERP — glide toward the latest network mirror angle.
    if (!this.hasRemoteTelemetry) {
      this.netAngle = this.lastMiniTelemetry.angle;
      this.hasRemoteTelemetry = true;
    }
    this.netAngle += (this.lastMiniTelemetry.angle - this.netAngle) * 0.2;
    const view = this.buildRemoteView({ ...this.lastMiniTelemetry, angle: this.netAngle });

    ctx.save();
    // Same non-uniform squash the force feed uses: full scene, scaled down.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.scale((w / MIRROR_CANVAS_W), (h / MIRROR_CANVAS_H));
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
      // Cheap advance always: flash decay, even while hidden.
      this.globalTime += dt;
      if (this.outcomeFlash > 0) this.outcomeFlash = Math.max(0, this.outcomeFlash - dt);

      const mainVisible = isCanvasVisible(this.canvas);
      const miniVisible = this.miniCanvas ? isCanvasVisible(this.miniCanvas) : false;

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

// The ground line helper keeps beam spot draws consistent.
function groundPlaneY() {
  return MIRROR_GROUND_Y;
}

// The flag sprite is shared with physics.js: same texture loader, same asset.
MirrorSimulation.prototype.loadTextures = function () {
  this.textures = {};
  if (typeof getTextureImage === 'function' && typeof onTextureReady === 'function' && window.TEXTURE_ASSETS) {
    onTextureReady(getTextureImage(window.TEXTURE_ASSETS.target), (img) => {
      if (this.destroyed) return;
      this.textures.target = img;
    });
  }
};
MirrorSimulation.prototype.loadTextures();

window.MirrorSimulation = MirrorSimulation;

/** Clean teardown for mirror ↔ shadow ↔ physics ↔ quiz level switches. */
window.destroyMirrorEngine = function () {
  if (window.__mirrorEngine) {
    window.__mirrorEngine.destroy();
    window.__mirrorEngine = null;
  }
};

window.createMirrorEngine = function (isAuthority, opts = {}) {
  if (window.__mirrorEngine) {
    window.__mirrorEngine.destroy();
    window.__mirrorEngine = null;
  }
  window.addCanvas('mirror-canvas-container', 'mirror-canvas', MIRROR_CANVAS_W, MIRROR_CANVAS_H);
  window.addCanvas('mini-canvas-wrapper', 'mini-mirror-canvas', 600, 280);
  const engine = new MirrorSimulation('mirror-canvas', 'mini-mirror-canvas', opts);
  engine.isAuthority = isAuthority !== false;
  window.__mirrorEngine = engine;
  return engine;
};
