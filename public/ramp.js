/**
 * Inclined-ramp engine + canvas renderer (levels 21-25). The Operator drags
 * the release knob on the board's top end; the board tilts about its foot
 * like a lever, drawn at its true angle, and the hypothetical stopping tick
 * on the ground slides with it. In co-op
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

// Drawn ramp top at θ: the angle-true, uniformly scaled diagram from
// ramp-eval.diagramTop (true scale when the eval module is missing).
function rampDiagramTop(angleDeg, baseX, height) {
  if (window.RampEval) {
    const t = window.RampEval.diagramTop(angleDeg, { ramp_base_x: baseX, ramp_height: height });
    return { x: t.x, y: t.y };
  }
  return { x: baseX - height / Math.tan(angleDeg * Math.PI / 180), y: RAMP_GROUND_Y - height };
}

// ==================== Ramp engine ====================
// Canvas, telemetry, drag and render loop come from LabSimulation (lab-engine.js).
class RampSimulation extends LabSimulation {
  initState() {
    LabSimulation.assertEvalSync(window.RampEval, 'ramp-eval.js', {
      GROUND_Y: RAMP_GROUND_Y,
      CANVAS_W: RAMP_CANVAS_W,
      CANVAS_H: RAMP_CANVAS_H
    });

    this.state = {
      baseX: 380,          // EAST foot of the ramp triangle (the ruler zero)
      height: 150,         // ramp top height above the ground (px)
      muRamp: 0.2,
      muGround: 0.3,
      angle: 16,           // incline of the board from the ground, degrees
      target: null,        // { x, width } — Guide/solo only (setLevelData from guide payload)
      dragging: false,
      outcome: null
    };
    this.angleStart = 16;
    this.netAngle = 16;
    this.loadTextures();
  }

  // ===== Mission setup =====
  // opData carries the shared geometry (baseX/height/mu's/angle_start) and,
  // on Guide/solo seats only, the pad position + width.
  setLevelData(opData) {
    this.state.baseX = opData.ramp_base_x || 380;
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
    this.resetCommon();
    this.netAngle = this.state.angle;
    this.emitUpdate(true);
  }

  // ===== Ramp geometry (thin wrappers around the shared verdict module) =====
  angleDeg() {
    return window.RampEval ? window.RampEval.clampAngle(this.state.angle) : this.state.angle;
  }

  /** Ramp top point (base foot EAST, top leans WEST of it). */
  rampTop() {
    return rampDiagramTop(this.angleDeg(), this.state.baseX, this.state.height);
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
    this.emitUpdate();
    window.dispatchEvent(new CustomEvent('rampMove', { detail: { angle: a } }));
  }

  // ===== LabSimulation hooks =====
  // NOTE: the packet carries the cart's own ground tick; NEVER the pad
  // position — the pad stays the Guide's knowledge end to end.
  telemetryPayload() {
    return {
      angle: Math.round(this.angleDeg() * 10) / 10,
      tipX: this.hasRun() ? Math.round(this.state.baseX + this.cartRun()) : -1,
      isDragging: this.state.dragging
    };
  }

  // The grab zone hugs the release knob on the ramp top.
  grabTest(pos, slop) {
    const top = this.rampTop();
    return Math.hypot(pos.x - top.x, pos.y - top.y) < RAMP_KNOB_RADIUS + 20 * slop;
  }

  // The board is a lever hinged at the foot: it points at the pointer.
  dragTo(pos) {
    const deg = window.RampEval
      ? window.RampEval.pointerToAngle(pos.x, pos.y, this.state.baseX)
      : this.angleDeg();
    this.setAngle(deg);
  }

  startRemote(telemetry) {
    this.netAngle = telemetry.angle;
  }

  lerpRemote(telemetry, k) {
    this.netAngle += (telemetry.angle - this.netAngle) * k;
    return { ...telemetry, angle: this.netAngle };
  }

  // Verdict ring around the stopping strip, or on the cart when it never ran.
  outcomeFocus(view) {
    return view.hasRun ? { x: view.tipX, y: RAMP_GROUND_Y - 4 } : { x: view.top.x, y: view.top.y };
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

    this.drawPlantedFlag(ctx, this.state.target.x, groundY, 'LANDING PAD');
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

  // The inclined plane as the school diagram, at its true angle: a solid
  // wooden wedge whose slanted face is the board, the θ arc at the foot, the
  // cart resting on the board just below the release knob, and the chip.
  drawRampAndCart(ctx, view) {
    const top = view.top;
    const footX = this.state.baseX;
    const groundY = RAMP_GROUND_Y;
    // Unit vector down the board, from the top to the foot.
    const len = Math.hypot(footX - top.x, groundY - top.y) || 1;
    const ux = (footX - top.x) / len;
    const uy = (groundY - top.y) / len;
    const slope = Math.atan2(uy, ux);
    const wedge = () => {
      ctx.beginPath();
      ctx.moveTo(footX, groundY);
      ctx.lineTo(top.x, top.y);
      ctx.lineTo(top.x, groundY);
      ctx.closePath();
    };

    ctx.save();
    // Contact shadow on the floor.
    ctx.fillStyle = 'rgba(43, 53, 57, 0.22)';
    ctx.fillRect(top.x - 4, groundY + 2, footX - top.x + 8, 5);

    // Wedge body with horizontal grain.
    wedge();
    ctx.fillStyle = RAMP_WOOD;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(169, 129, 79, 0.55)';
    ctx.lineWidth = 2;
    for (let y = groundY - 12; y > top.y; y -= 12) {
      ctx.beginPath();
      ctx.moveTo(top.x, y);
      ctx.lineTo(footX, y);
      ctx.stroke();
    }
    ctx.restore();
    wedge();
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // The board: a darker plank on the slanted face with a lit top edge.
    ctx.lineCap = 'butt';
    ctx.strokeStyle = RAMP_WOOD_DARK;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(footX, groundY);
    ctx.stroke();
    ctx.strokeStyle = '#E2C08C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(top.x + uy * 2.5, top.y - ux * 2.5);
    ctx.lineTo(footX + uy * 2.5, groundY - ux * 2.5);
    ctx.stroke();

    // θ arc between the floor and the board, at the foot.
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(footX, groundY, Math.min(34, len * 0.45), -Math.PI, -Math.PI + slope);
    ctx.stroke();
    ctx.restore();

    this.drawCart(ctx, top, ux, uy, slope, len);

    // Release knob (the draggable handle) on the board's top end.
    ctx.save();
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.arc(top.x, top.y, RAMP_KNOB_RADIUS - 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Angle chip under the foot.
    const chipText = `${Math.round(view.angle)}°`;
    ctx.save();
    ctx.font = '9px "Press Start 2P", monospace';
    const chipW = ctx.measureText(chipText).width + 16;
    const chipX = footX - chipW / 2;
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
    ctx.fillText(chipText, footX, chipY + 11);
    ctx.restore();
  }

  // The cart, held at the top of the board: drawn in the board's own frame
  // (x down the slope, y = 0 on the board face) so its wheels sit on the plank.
  drawCart(ctx, top, ux, uy, slope, len) {
    const along = Math.min(44, len * 0.4);
    ctx.save();
    ctx.translate(top.x + ux * along, top.y + uy * along);
    ctx.rotate(slope);
    // Body
    ctx.fillStyle = '#E06D53';
    ctx.fillRect(-17, -27, 34, 16);
    ctx.fillStyle = '#C4573F';
    ctx.fillRect(-17, -27, 34, 4);
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2;
    ctx.strokeRect(-17, -27, 34, 16);
    // Wheels on the plank (the board face is 3.5 px above its centre line)
    [-10, 10].forEach((wx) => {
      ctx.fillStyle = RAMP_INKC;
      ctx.beginPath();
      ctx.arc(wx, -8, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FAF8F4';
      ctx.beginPath();
      ctx.arc(wx, -8, 1.5, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  drawDragRing(ctx, view) {
    this.drawPulseRing(ctx, view.top.x, view.top.y, RAMP_KNOB_RADIUS);
  }

  // ===== Per-frame views =====
  buildLocalView() {
    const top = this.rampTop();
    return {
      angle: this.angleDeg(),
      top,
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
    const top = rampDiagramTop(angle, this.state.baseX, this.state.height);
    let data = this.state.target
      ? this.modelData()                       // Guide feed: full verdict zone
      : { ramp_base_x: this.state.baseX, ramp_height: this.state.height, mu_ramp: this.state.muRamp, mu_ground: this.state.muGround, distance: 0, target_width: 64 };
    const hasRun = RE ? RE.runOut(angle, data) > 0 : telemetry.tipX >= 0;
    const tip = hasRun ? this.state.baseX + (RE ? RE.runOut(angle, data) : 240) : null;
    return {
      angle,
      top,
      tipX: tip,
      hasRun,
      zone: this.state.target ? (RE ? RE.zoneFor(angle, { ...data, distance: this.state.target.x - this.state.baseX, target_width: this.state.target.width }) : 'inside') : null,
      dragging: telemetry.isDragging,
      outcome: null
    };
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
  }
};

RampSimulation.CANVAS_W = RAMP_CANVAS_W;
RampSimulation.CANVAS_H = RAMP_CANVAS_H;
RampSimulation.TELEMETRY_KEYS = RAMP_TELEMETRY_KEYS;

LabSimulation.install(RampSimulation, {
  name: 'Ramp',
  container: 'ramp-canvas-container',
  canvasId: 'ramp-canvas',
  miniCanvasId: 'mini-ramp-canvas'
});
