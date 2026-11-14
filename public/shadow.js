/**
 * Sun & shadow engine + canvas renderer for the operator's sky stage
 * (levels 11-15). The Operator drags the SUN anywhere in the sky; the pole's
 * shadow tip lands where the (parallel) light ray through the pole top hits
 * the ground — the verdict math lives in shadow-eval.js, the same module the
 * co-op server require()s, so the verdict must always agree with the drawing.
 *
 * Canvases, telemetry, drag and the render loop come from LabSimulation
 * (lab-engine.js): one authority client (the Operator) emits ~30 FPS
 * telemetry with change detection and the Guide feed LERPs toward the last
 * remote packet. The whole scene is procedural (no downloads except the
 * shared flag sprite), so the mini surveillance feed is the same artwork
 * scaled down.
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

// Pixel clouds drifting across the sky: start x, height and size.
const SHADOW_CLOUDS = [
  { x: 150, y: 84, s: 1.0 },
  { x: 470, y: 56, s: 0.7 },
  { x: 700, y: 104, s: 0.85 }
];

const SHADOW_TELEMETRY_KEYS = ['sunX', 'sunY', 'elevation', 'tipX', 'targetX', 'isDragging'];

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

// Canvas, telemetry, drag and render loop come from LabSimulation (lab-engine.js).
class ShadowSimulation extends LabSimulation {
  initState() {
    LabSimulation.assertEvalSync(window.ShadowEval, 'shadow-eval.js', {
      GROUND_Y: SHADOW_GROUND_Y,
      SKY_TOP: SHADOW_SKY_TOP,
      SKY_BOTTOM: SHADOW_SKY_BOTTOM
    });

    this.state = {
      sun: { x: 300, y: 70 },
      pole: { x: 400, height: 84 },
      target: { x: 640, width: 64 },
      dragging: false,
      outcome: null
    };
    this.sunStart = { x: 300, y: 70 };
    this.netSun = { x: 300, y: 70 };
    // The flag sprite is shared with physics.js: same texture loader, same asset.
    this.loadSprites({ target: FLAG_SPRITE_URL });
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
    this.resetCommon();
    this.netSun = { x: this.state.sun.x, y: this.state.sun.y };
    this.emitUpdate(true);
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
      : { x: Math.max(26, Math.min(854, x)), y: Math.max(SHADOW_SKY_TOP, Math.min(SHADOW_SKY_BOTTOM, y)) };
    this.state.sun.x = c.x;
    this.state.sun.y = c.y;
    this.emitUpdate();
    window.dispatchEvent(new CustomEvent('shadowSunMove', { detail: { sunX: c.x, sunY: c.y } }));
  }

  // ===== LabSimulation hooks =====
  telemetryPayload() {
    return {
      sunX: Math.round(this.state.sun.x * 10) / 10,
      sunY: Math.round(this.state.sun.y * 10) / 10,
      elevation: Math.round(this.elevationDeg() * 10) / 10,
      tipX: Math.round(this.shadowTipX()),
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      isDragging: this.state.dragging
    };
  }

  grabTest(pos, slop) {
    const dx = pos.x - this.state.sun.x;
    const dy = pos.y - this.state.sun.y;
    return (dx * dx + dy * dy) < (SHADOW_SUN_RADIUS + 18) * (SHADOW_SUN_RADIUS + 18) * slop;
  }

  dragTo(pos) {
    this.setSun(pos.x, pos.y);
  }

  nudge(dx, dy, big) {
    const step = big ? 20 : 4;
    this.setSun(this.state.sun.x + dx * step, this.state.sun.y + dy * step);
  }

  startRemote(telemetry) {
    this.netSun = { x: telemetry.sunX, y: telemetry.sunY };
  }

  lerpRemote(telemetry, k) {
    this.netSun.x += (telemetry.sunX - this.netSun.x) * k;
    this.netSun.y += (telemetry.sunY - this.netSun.y) * k;
    return { ...telemetry, sunX: this.netSun.x, sunY: this.netSun.y };
  }

  outcomeFocus(view) {
    return { x: Math.max(6, Math.min(SHADOW_CANVAS_W - 6, view.tipX)), y: SHADOW_GROUND_Y - 4 };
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

    this.drawCompass(ctx, 46);
    this.drawClouds(ctx);
    this.drawSandGround(ctx);

    this.drawGroundRuler(ctx, view.poleX);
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
    ctx.save();
    ctx.globalAlpha = 0.55;
    for (let i = 0; i < SHADOW_CLOUDS.length; i++) {
      const c = SHADOW_CLOUDS[i];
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

  drawTargetPad(ctx, view) {
    this.drawPadBand(ctx, view.targetX, view.targetWidth, view.zone);
    this.drawPlantedFlag(ctx, view.targetX, SHADOW_GROUND_Y, 'TARGET');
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
    ctx.strokeStyle = LAB_INK;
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
    ctx.fillStyle = LAB_INK;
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

  // The gnomon is the rocket from the mission brief, standing on its launch
  // pad. Its nose tip sits exactly at the pole top the shadow geometry uses,
  // so the drawn light ray still grazes the tip that casts the shadow.
  drawPole(ctx, view) {
    const groundY = SHADOW_GROUND_Y;
    const w = SHADOW_POLE_WIDTH;
    const cx = view.poleX;
    const x = cx - w / 2;
    const tipY = groundY - view.poleHeight;
    const padH = 6;
    const noseH = Math.min(26, view.poleHeight * 0.3);
    const bodyTop = tipY + noseH;
    const bodyBottom = groundY - padH;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = LAB_INK;
    ctx.lineWidth = 2;

    // Contact shadow + steel launch pad.
    ctx.fillStyle = 'rgba(43, 53, 57, 0.25)';
    ctx.fillRect(Math.round(x) - 14, groundY + 2, w + 28, 5);
    ctx.fillStyle = '#57656C';
    ctx.fillRect(x - 12, bodyBottom, w + 24, padH);
    ctx.strokeRect(x - 12, bodyBottom, w + 24, padH);

    // Fins behind the body.
    ctx.fillStyle = '#E06D53';
    [[x, x - 9], [x + w, x + w + 9]].forEach(([root, tip]) => {
      ctx.beginPath();
      ctx.moveTo(root, bodyBottom - 24);
      ctx.lineTo(tip, bodyBottom);
      ctx.lineTo(root, bodyBottom);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    });

    // Body, with a shaded east side and a red band.
    ctx.fillStyle = '#FAF8F4';
    ctx.fillRect(x, bodyTop, w, bodyBottom - bodyTop);
    ctx.fillStyle = 'rgba(43, 53, 57, 0.12)';
    ctx.fillRect(x + w - 6, bodyTop, 6, bodyBottom - bodyTop);
    ctx.fillStyle = '#E06D53';
    ctx.fillRect(x, bodyBottom - 12, w, 4);
    ctx.strokeRect(x, bodyTop, w, bodyBottom - bodyTop);

    // Porthole.
    ctx.fillStyle = '#BDE4F0';
    ctx.beginPath();
    ctx.arc(cx, bodyTop + 14, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Nose cone, its point on the shadow-casting tip.
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.moveTo(x, bodyTop);
    ctx.lineTo(cx, tipY);
    ctx.lineTo(x + w, bodyTop);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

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
    ctx.strokeStyle = LAB_INK;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Small highlight dot keeps the eye on the disc itself.
    ctx.fillStyle = 'rgba(255, 250, 220, 0.9)';
    ctx.beginPath();
    ctx.arc(sunX - r * 0.3, sunY - r * 0.35, r * 0.28, 0, Math.PI * 2);
    ctx.fill();

    // Sun elevation chip (same tag style as the force vector's "N" label).
    this.drawChip(ctx, `${Math.round(view.elevation)}°`, sunX, sunY - r - 8 - 22 * this.textScale);

    ctx.restore();
  }

  drawDragRing(ctx, view) {
    this.drawPulseRing(ctx, view.sunX, view.sunY, SHADOW_SUN_RADIUS + 8);
  }

  // ===== Per-frame views =====
  buildLocalView() {
    return {
      sunX: this.state.sun.x,
      sunY: this.state.sun.y,
      elevation: this.elevationDeg(),
      tipX: this.shadowTipX(),
      poleX: this.state.pole.x,
      poleHeight: this.state.pole.height,
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      zone: this.zoneForSun(),
      dragging: this.state.dragging,
      outcome: this.state.outcome
    };
  }

  buildRemoteView(telemetry) {
    const SE = window.ShadowEval;
    const pole = this.state.pole;
    const target = this.state.target;
    const sun = SE ? SE.clampSun(telemetry.sunX, telemetry.sunY) : { x: telemetry.sunX, y: telemetry.sunY };
    const zone = SE
      ? SE.zoneFor(sun.x, sun.y, pole.x, pole.height, target.x, target.width)
      : 'inside';
    const tipX = SE ? SE.shadowTip(sun.x, sun.y, pole.x, pole.height).tipX : telemetry.tipX;
    return {
      sunX: sun.x,
      sunY: sun.y,
      elevation: telemetry.elevation != null ? telemetry.elevation
        : (SE ? SE.elevationDeg(sun.x, sun.y, pole.x) : 90),
      tipX,
      poleX: pole.x,
      poleHeight: pole.height,
      targetX: target.x,
      targetWidth: target.width,
      zone,
      dragging: telemetry.isDragging,
      outcome: null
    };
  }

}
ShadowSimulation.CANVAS_W = SHADOW_CANVAS_W;
ShadowSimulation.CANVAS_H = SHADOW_CANVAS_H;
ShadowSimulation.GROUND_Y = SHADOW_GROUND_Y;
ShadowSimulation.KEY_HELP = 'Sun and shadow stage. Arrow keys move the sun, hold Shift for big steps.';
ShadowSimulation.TELEMETRY_KEYS = SHADOW_TELEMETRY_KEYS;

LabSimulation.install(ShadowSimulation, {
  name: 'Shadow',
  container: 'shadow-canvas-container',
  canvasId: 'shadow-canvas',
  miniCanvasId: 'mini-shadow-canvas'
});
