/**
 * Inclined-ramp engine + canvas renderer (levels 21-25). The Operator drags
 * the release knob on the board's top end; the board tilts about its foot
 * like a lever, drawn at its true angle, and the hypothetical stopping tick
 * on the ground slides with it. In co-op
 * the landing PAD exists only on the Guide's screen — the blind Operator
 * steers by feel — and the verdict math lives in ramp-eval.js, the same
 * module the co-op server require()s.
 *
 * Structure mirrors mirror.js: LabSimulation (lab-engine.js) supplies the
 * canvases, the ~30 FPS change-detected telemetry and the Guide feed that
 * LERPs toward the last remote packet; the pad carries the shared pixel flag.
 * School model: taller θ (steeper board) beats surface friction better, so
 * the run grows with θ until the ground-friction ceiling H / mu_ground.
 */

// Engine constants, mirrored in ramp-eval.js and cross-checked in the
// constructor (fail-loudly contract with the other engines).
const RAMP_CANVAS_W = 880;
const RAMP_CANVAS_H = 380;
const RAMP_GROUND_Y = 290;
const RAMP_KNOB_RADIUS = 16;

// Lab palette — the shared paper wall and sand ground (lab-engine.js), plus
// the board's wood.
const RAMP_INKC = LAB_INK;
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
      target: null,        // { x, width } — Guide only (setLevelData from guide payload)
      dragging: false,
      outcome: null
    };
    this.angleStart = 16;
    this.netAngle = 16;
    // The flag sprite is shared with the rest of the game: same texture loader.
    this.loadSprites({ target: FLAG_SPRITE_URL });
  }

  // ===== Mission setup =====
  // opData carries the shared geometry (baseX/height/mu's/angle_start) and,
  // on the Guide seat only, the pad position + width.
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

  // Right/Up steepen the board, Left/Down flatten it.
  nudge(dx, dy, big) {
    this.setAngle(this.state.angle + (dx || -dy) * (big ? 5 : 0.5));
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
    // --- chalk wall + faint rules, lesson captions + compass letters (same
    // wallpaper language as the light lab), then the sand floor ---
    this.drawChalkWall(ctx, ['HIGHER SLOPE, LONGER COAST', 'FRICTION FIGHTS GRAVITY']);
    this.drawCompass(ctx, 58);
    this.drawSandGround(ctx);

    // Ground ruler anchored at the ramp FOOT — the Guide orders "the pad is
    // 240 steps from the foot" and this ruler makes the order readable.
    this.drawGroundRuler(ctx, this.state.baseX, 0);
    // Guide only: the pad needs BOTH a target and permission to show it.
    if (this.showTarget && this.state.target) this.drawTargetPad(ctx, view);
    this.drawRunTick(ctx, view);
    this.drawRampAndCart(ctx, view);
    if (view.dragging) this.drawDragRing(ctx, view);
    if (this.outcomeFlash > 0) this.drawOutcomeFlash(ctx, view);
  }

  drawTargetPad(ctx, view) {
    const target = this.state.target;
    this.drawPadBand(ctx, target.x, target.width, view.zone);
    this.drawPlantedFlag(ctx, target.x, RAMP_GROUND_Y, 'LANDING PAD');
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
    ctx.arc(top.x, top.y, (RAMP_KNOB_RADIUS - 7) * this.handleScale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = RAMP_INKC;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Angle chip under the foot.
    this.drawChip(ctx, `${Math.round(view.angle)}°`, footX, groundY + 8);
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
      hasRun: this.hasRun() && this.cartRun() < RAMP_CANVAS_W,
      zone: this.zoneForRun(),
      dragging: this.state.dragging,
      outcome: this.state.outcome
    };
  }

  buildRemoteView(telemetry) {
    const RE = window.RampEval;
    const angle = RE ? RE.clampAngle(telemetry.angle) : telemetry.angle;
    const top = rampDiagramTop(angle, this.state.baseX, this.state.height);
    const data = this.modelData(); // pad fields only matter on the Guide's feed
    const run = RE ? RE.runOut(angle, data) : 0;
    const hasRun = RE ? run > 0 : telemetry.tipX >= 0;
    const tip = hasRun ? this.state.baseX + (RE ? run : 240) : null;
    return {
      angle,
      top,
      tipX: tip,
      hasRun,
      zone: this.state.target ? (RE ? RE.zoneFor(angle, data) : 'inside') : null,
      dragging: telemetry.isDragging,
      outcome: null
    };
  }

}

RampSimulation.CANVAS_W = RAMP_CANVAS_W;
RampSimulation.CANVAS_H = RAMP_CANVAS_H;
RampSimulation.GROUND_Y = RAMP_GROUND_Y;
RampSimulation.KEY_HELP = 'Ramp stage. Arrow keys tilt the board, Right or Up steepens it, hold Shift for big steps.';
RampSimulation.TELEMETRY_KEYS = RAMP_TELEMETRY_KEYS;

LabSimulation.install(RampSimulation, {
  name: 'Ramp',
  container: 'ramp-canvas-container',
  canvasId: 'ramp-canvas',
  miniCanvasId: 'mini-ramp-canvas'
});
