/**
 * Light & mirror engine + canvas renderer (levels 16-20). The Operator drags
 * the MIRROR's tilt; a fixed horizontal laser from the west emitter bounces
 * off it under the law of reflection and must land on the receiver PAD that
 * (in co-op) only the Guide's screen shows — the verdict math lives in
 * mirror-eval.js, the same module the co-op server require()s.
 *
 * Structure mirrors shadow.js: HiDPI canvases, one authority client (the
 * Operator) that emits ~30 FPS telemetry with change detection, a Guide feed
 * that LERPs toward the last remote packet, and a pixel-art lab scene
 * (laser and mirror on stands, a photocell receiver set into the floor). With a flat mirror and horizontal light, a strip tilt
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
// One laser, one colour: the incoming and the reflected ray are the same
// light, so they share a red core and a soft glow (no dashed "preview" look).
const MIRROR_LASER = 'rgba(255, 70, 52, 0.95)';
const MIRROR_LASER_GLOW = 'rgba(255, 96, 72, 0.22)';
const MIRROR_SPRITE_SCALE = 2;      // lab sprites are drawn at 2x (3x for the laser)

// Original pixel-art lab props (Kenney-style palette, drawn for this project).
const MIRROR_SPRITES = {
  laser: 'assets/pixel/lab_laser.png',
  standBase: 'assets/pixel/lab_stand_base.png',
  mirror: 'assets/pixel/lab_mirror.png',
  lampOn: 'assets/pixel/lab_lamp_on.png',
  lampOff: 'assets/pixel/lab_lamp_off.png',
  cell: 'assets/pixel/lab_cell.png'
};

const MIRROR_TELEMETRY_KEYS = ['angle', 'tipX', 'targetX', 'isDragging'];

// ==================== Mirror engine ====================
// Canvas, telemetry, drag and render loop come from LabSimulation (lab-engine.js).
class MirrorSimulation extends LabSimulation {
  initState() {
    LabSimulation.assertEvalSync(window.MirrorEval, 'mirror-eval.js', {
      GROUND_Y: MIRROR_GROUND_Y,
      CANVAS_W: MIRROR_CANVAS_W,
      CANVAS_H: MIRROR_CANVAS_H
    });

    this.state = {
      emitter: { x: 70, y: 210 },
      pivot: { x: 320, y: 200 },
      angle: 12,               // strip tilt from the horizontal, degrees
      target: { x: 600, width: 70 },
      dragging: false,
      outcome: null
    };
    this.angleStart = 12;
    this.netAngle = 12;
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
    this.resetCommon();
    this.netAngle = this.state.angle;
    this.emitUpdate(true);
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
    this.emitUpdate();
    window.dispatchEvent(new CustomEvent('mirrorMove', { detail: { angle: a } }));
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

  // ===== LabSimulation hooks =====
  telemetryPayload() {
    const tip = this.beamTip();
    return {
      angle: Math.round(this.angleDeg() * 10) / 10,
      tipX: tip.landed ? Math.round(tip.tipX) : -1,
      targetX: this.state.target.x,
      targetWidth: this.state.target.width,
      isDragging: this.state.dragging
    };
  }

  // Grab anywhere near the strip: point -> segment distance against the
  // current strip line, with the phone hit-slop scaling the margin.
  grabTest(pos, slop) {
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
    return Math.hypot(pos.x - cx, pos.y - cy) < MIRROR_HANDLE_RADIUS + 16 * slop;
  }

  dragTo(pos) {
    const p = this.state.pivot;
    const deg = window.MirrorEval
      ? window.MirrorEval.pointerToAngle(pos.x, pos.y, p.x, p.y)
      : Math.atan2(Math.abs(pos.y - p.y), Math.abs(pos.x - p.x)) * 180 / Math.PI * Math.sign(pos.y - p.y || 1);
    this.setAngle(deg);
  }

  startRemote(telemetry) {
    this.netAngle = telemetry.angle;
  }

  lerpRemote(telemetry, k) {
    this.netAngle += (telemetry.angle - this.netAngle) * k;
    return { ...telemetry, angle: this.netAngle };
  }

  // Verdict ring at the landing point, or on the mirror when the beam flew off.
  outcomeFocus(view) {
    return view.tipLanded
      ? { x: view.tipX, y: groundPlaneY() - 4 }
      : { x: view.pivotX, y: view.pivotY };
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
    this.drawStands(ctx, view);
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

  // The receiver is a photocell plate set into the floor (the success band)
  // with an indicator lamp that lights while the spot sits on the cells.
  drawTargetPad(ctx, view) {
    const groundY = MIRROR_GROUND_Y;
    const half = view.targetWidth / 2;
    const left = view.targetX - half;
    const pulse = (Math.sin(this.globalTime * 3) + 1) / 2;
    const zone = view.zone;
    const lit = zone === 'inside';

    // Zone colour under the plate: sage while the spot sits inside the band,
    // amber short, terracotta long — the same state language the shadow pad uses.
    let fill;
    if (lit) fill = 'rgba(74, 124, 89, ' + (0.30 + pulse * 0.22) + ')';
    else if (zone === 'long') fill = 'rgba(224, 109, 83, ' + (0.22 + pulse * 0.14) + ')';
    else fill = 'rgba(232, 185, 73, ' + (0.24 + pulse * 0.16) + ')';

    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(left, groundY, view.targetWidth, 22);
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 3;
    ctx.strokeRect(left, groundY, view.targetWidth, 22);

    // Photocell plate flush with the floor, tiled across the band.
    const cell = this.sprite('cell');
    ctx.imageSmoothingEnabled = false;
    if (cell) {
      const tw = cell.width * MIRROR_SPRITE_SCALE;
      const th = cell.height * MIRROR_SPRITE_SCALE;
      ctx.beginPath();
      ctx.rect(left, groundY - 3, view.targetWidth, th);
      ctx.clip();
      for (let x = left; x < left + view.targetWidth; x += tw) ctx.drawImage(cell, x, groundY - 3, tw, th);
    } else {
      ctx.fillStyle = '#344878';
      ctx.fillRect(left, groundY - 3, view.targetWidth, 10);
    }
    ctx.restore();

    // Indicator lamp just east of the plate, glowing on a hit.
    const lamp = this.sprite(lit ? 'lampOn' : 'lampOff');
    const lx = left + view.targetWidth + 4;
    if (lamp) {
      const w = lamp.width * MIRROR_SPRITE_SCALE;
      const h = lamp.height * MIRROR_SPRITE_SCALE;
      if (lit) {
        ctx.save();
        ctx.fillStyle = 'rgba(255, 214, 80, ' + (0.25 + pulse * 0.2) + ')';
        ctx.beginPath();
        ctx.arc(lx + w / 2, groundY - h + 6, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(lamp, Math.round(lx), groundY - h, w, h);
      ctx.restore();
    }

    ctx.save();
    ctx.font = '700 11px "Press Start 2P", monospace';
    ctx.fillStyle = MIRROR_INKC;
    ctx.textAlign = 'center';
    ctx.fillText('RECEIVER', view.targetX, groundY - 34);
    ctx.restore();
  }

  /** A loaded lab sprite, or null while it is still on its way. */
  sprite(key) {
    return (this.textures && this.textures[key]) || null;
  }

  // A pixel post from `topY` down to the floor with the tripod base sprite.
  drawStand(ctx, x, topY) {
    const base = this.sprite('standBase');
    const baseH = base ? base.height * 3 : 12;
    const groundY = MIRROR_GROUND_Y;
    const postBottom = groundY - baseH + 2;
    ctx.save();
    ctx.fillStyle = MIRROR_INKC;
    ctx.fillRect(Math.round(x) - 4, topY, 8, postBottom - topY);
    ctx.fillStyle = '#959AB1';
    ctx.fillRect(Math.round(x) - 2, topY, 4, postBottom - topY);
    ctx.fillStyle = '#DCE1E7';
    ctx.fillRect(Math.round(x) - 2, topY, 2, postBottom - topY);
    if (base) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(base, Math.round(x - base.width * 1.5), groundY - baseH, base.width * 3, baseH);
    }
    ctx.restore();
  }

  // One laser path: a glowing core plus bright photons sliding along it, so
  // the direction of travel reads without arrowheads or dashes.
  strokeLaser(ctx, points) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = MIRROR_LASER_GLOW;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
    ctx.strokeStyle = MIRROR_LASER;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    const spacing = 34;
    let offset = (this.globalTime * 140) % spacing;
    ctx.fillStyle = 'rgba(255, 236, 220, 0.95)';
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let d = offset; d < len; d += spacing) {
        const t = d / len;
        ctx.fillRect(Math.round(a.x + (b.x - a.x) * t) - 1.5, Math.round(a.y + (b.y - a.y) * t) - 1.5, 3, 3);
      }
      offset = (offset - len % spacing + spacing) % spacing;
    }
    ctx.restore();
  }

  // The light path. The laser always reaches the mirror; it only reflects
  // when it meets the silvered GLASS face (tilt > 0). At 0 or below it hits
  // the wooden back and stops there — the verdict calls that 'wrong_side'.
  drawBeam(ctx, view) {
    const p = this.state.pivot;
    const start = { x: view.emitterX + 14, y: view.emitterY };
    const hitsGlass = view.angle > 0;

    if (hitsGlass) {
      this.strokeLaser(ctx, [start, { x: p.x, y: p.y }, { x: view.beamEnd.x, y: view.beamEnd.y }]);
      this.drawNormal(ctx, view);
    } else {
      this.strokeLaser(ctx, [start, { x: p.x, y: p.y }]);
      // Blocked: a small scorch where the light dies on the backing.
      ctx.save();
      ctx.fillStyle = 'rgba(255, 96, 72, ' + (0.35 + (Math.sin(this.globalTime * 12) + 1) * 0.15) + ')';
      ctx.beginPath();
      ctx.arc(p.x - 3, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Landing spot: a glowing pool where the light meets the floor.
    if (hitsGlass && view.tipLanded) {
      ctx.save();
      const glow = 0.35 + (Math.sin(this.globalTime * 5) + 1) / 2 * 0.2;
      ctx.fillStyle = 'rgba(255, 70, 52, ' + glow + ')';
      ctx.beginPath();
      ctx.ellipse(view.tipX, groundPlaneY(), 14, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 236, 220, 0.9)';
      ctx.fillRect(Math.round(view.tipX) - 2, groundPlaneY() - 2, 4, 3);

      // Tip marker: ink tick so the exact landing point stays readable.
      ctx.strokeStyle = MIRROR_INKC;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(view.tipX, groundPlaneY() - 14);
      ctx.lineTo(view.tipX, groundPlaneY() - 6);
      ctx.stroke();
      ctx.restore();
    }
  }

  // The law of reflection drawn on the spot: the dashed normal to the glass
  // and the two equal angles, i (in) and r (out), measured from it.
  drawNormal(ctx, view) {
    const p = this.state.pivot;
    const a = view.angle * Math.PI / 180;
    const n = { x: -Math.sin(a), y: Math.cos(a) };   // glass-side normal
    const aIn = Math.PI;                              // back toward the laser
    const aN = Math.atan2(n.y, n.x);
    const aOut = 2 * a;                               // reflected ray
    const incidence = Math.round(90 - view.angle);

    ctx.save();
    ctx.strokeStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + n.x * 58, p.y + n.y * 58);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(232, 185, 73, 0.95)';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 30, aN, aIn);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(74, 124, 89, 0.95)';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 24, aOut, aN);
    ctx.stroke();

    ctx.font = '7px "Press Start 2P", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const mid = (from, to, r) => ({ x: p.x + Math.cos((from + to) / 2) * r, y: p.y + Math.sin((from + to) / 2) * r });
    const iPos = mid(aN, aIn, 40);
    const rPos = mid(aOut, aN, 34);
    ctx.fillStyle = '#B8862B';
    ctx.fillText('i', iPos.x, iPos.y);
    ctx.fillStyle = '#4A7C59';
    ctx.fillText('r', rPos.x, rPos.y);

    // Live reading of the law, tucked under the normal.
    const label = `i = r = ${incidence}°`;
    ctx.font = '7px "Press Start 2P", monospace';
    const w = ctx.measureText(label).width + 10;
    const lx = p.x + n.x * 58 - w / 2;
    const ly = Math.min(MIRROR_GROUND_Y - 30, p.y + n.y * 58 + 4);
    ctx.fillStyle = 'rgba(250, 248, 244, 0.9)';
    ctx.fillRect(lx, ly, w, 14);
    ctx.fillStyle = MIRROR_INKC;
    ctx.fillText(label, lx + w / 2, ly + 7.5);
    ctx.restore();
  }

  // Both stands go down first so the beam, the normal and the props sit on
  // top of them: the laser's under its body, the mirror's under the pivot.
  drawStands(ctx, view) {
    const img = this.sprite('laser');
    const h = img ? img.height * 3 : 27;
    const w = img ? img.width * 3 : 48;
    this.drawStand(ctx, view.emitterX + 14 - w / 2, view.emitterY + h / 2 - 3);
    this.drawStand(ctx, view.pivotX, view.pivotY);
  }

  // The laser on its stand at the west end of the bench.
  drawEmitter(ctx, view) {
    const ex = view.emitterX;
    const ey = view.emitterY;
    const img = this.sprite('laser');
    const s = 3;
    const w = img ? img.width * s : 48;
    const h = img ? img.height * s : 27;
    const left = ex + 14 - w;               // lens tip sits at ex + 14
    const top = ey - h / 2;

    ctx.save();
    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, Math.round(left), Math.round(top), w, h);
    } else {
      ctx.fillStyle = '#DCE1E7';
      ctx.fillRect(left, top, w, h);
      ctx.strokeStyle = MIRROR_INKC;
      ctx.lineWidth = 2;
      ctx.strokeRect(left, top, w, h);
    }

    ctx.font = '6px "Press Start 2P", monospace';
    ctx.fillStyle = 'rgba(43, 53, 57, 0.6)';
    ctx.textAlign = 'center';
    ctx.fillText('LASER', left + w / 2, top - 8);
    ctx.restore();
  }

  // The mirror on its stand: silvered glass face down/toward the laser,
  // wooden back up, pivoting on the pin; a knob on the east end to drag.
  drawMirror(ctx, view) {
    const p = this.state.pivot;
    const rad = view.angle * Math.PI / 180;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(rad);

    const half = MIRROR_STRIP_LENGTH / 2;
    const img = this.sprite('mirror');
    if (img) {
      // The sprite's bottom edge is the reflecting surface: put it on the
      // pivot line, exactly where the beam is reflected.
      const w = img.width * MIRROR_SPRITE_SCALE;
      const h = img.height * MIRROR_SPRITE_SCALE;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, -w / 2, -h, w, h);
    } else {
      ctx.fillStyle = '#9F5A52';
      ctx.fillRect(-half, -MIRROR_STRIP_WIDTH, MIRROR_STRIP_LENGTH, MIRROR_STRIP_WIDTH / 2);
      ctx.fillStyle = '#BEDEF1';
      ctx.fillRect(-half, -MIRROR_STRIP_WIDTH / 2, MIRROR_STRIP_LENGTH, MIRROR_STRIP_WIDTH / 2);
    }

    // Grab knob on the free (east) end so the draggable end reads clearly.
    ctx.fillStyle = '#E06D53';
    ctx.beginPath();
    ctx.arc(half + 2, -5, MIRROR_HANDLE_RADIUS - 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = MIRROR_INKC;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Pivot pin on top of the strip
    ctx.save();
    ctx.fillStyle = MIRROR_INKC;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#DCE1E7';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Angle chip (same tag style as the sun's elevation chip), parked west
    // of the stand so it never covers the normal or the reflected ray.
    const chipText = `${Math.round(view.angle)}°`;
    ctx.save();
    ctx.font = '9px "Press Start 2P", monospace';
    const chipW = ctx.measureText(chipText).width + 16;
    const chipX = p.x - chipW - 34;
    const chipY = p.y - 40;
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
    ctx.fillText(chipText, chipX + chipW / 2, chipY + 11);
    ctx.restore();
  }

  drawDragRing(ctx, view) {
    const rad = view.angle * Math.PI / 180;
    // Same spot as the knob: (half + 2, -5) in the strip's own frame.
    const kx = MIRROR_STRIP_LENGTH / 2 + 2;
    const ky = -5;
    const hx = view.pivotX + Math.cos(rad) * kx - Math.sin(rad) * ky;
    const hy = view.pivotY + Math.sin(rad) * kx + Math.cos(rad) * ky;
    this.drawPulseRing(ctx, hx, hy, MIRROR_HANDLE_RADIUS);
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

}

// The ground line helper keeps beam spot draws consistent.
function groundPlaneY() {
  return MIRROR_GROUND_Y;
}

// Lab sprites go through physics.js's shared texture loader (one Image per
// URL), loaded once onto the prototype so every engine instance shares them.
MirrorSimulation.prototype.loadTextures = function () {
  this.textures = {};
  if (typeof getTextureImage !== 'function' || typeof onTextureReady !== 'function') return;
  Object.keys(MIRROR_SPRITES).forEach((key) => {
    onTextureReady(getTextureImage(MIRROR_SPRITES[key]), (img) => {
      this.textures[key] = img;
    });
  });
};
MirrorSimulation.prototype.loadTextures();

MirrorSimulation.CANVAS_W = MIRROR_CANVAS_W;
MirrorSimulation.CANVAS_H = MIRROR_CANVAS_H;
MirrorSimulation.TELEMETRY_KEYS = MIRROR_TELEMETRY_KEYS;

LabSimulation.install(MirrorSimulation, {
  name: 'Mirror',
  container: 'mirror-canvas-container',
  canvasId: 'mirror-canvas',
  miniCanvasId: 'mini-mirror-canvas'
});
