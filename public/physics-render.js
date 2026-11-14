/**
 * Canvas painter for the crate (force) stage: the Operator's 880x380 stage
 * and the Guide's scaled-down surveillance feed.
 *
 * PhysicsRenderer holds every draw method; PhysicsSimulation (physics.js,
 * loaded next) extends it with the crate simulation, input and telemetry and
 * owns the state these methods read (this.state, this.groundY, this.startX,
 * this.dragHandle, the trail/dust lists). Canvases, HiDPI and teardown come
 * from CanvasEngine (lab-engine.js).
 */

// Force vector scale, shared with the simulation in physics.js: the arrow
// grows FORCE_ARROW_PX_PER_N px per newton and the handle stops at FORCE_MAX_N.
const FORCE_ARROW_PX_PER_N = 5.6;
const FORCE_MAX_N = 45;
// The striped hazard wall stands this far in from the stage's east edge; the
// sliding crate stops against it.
const HAZARD_WALL_INSET = 24;

// Pixel-art sprites (Kenney "Pixel Platformer", CC0). Ground tiles are
// recoloured per surface; the crate is a wooden block sprite.
const TEXTURE_ASSETS = {
  sky_ice: 'assets/pixel/sky_ice.png',
  sky_sand: 'assets/pixel/sky_sand.png',
  sky_wood: 'assets/pixel/sky_wood.png',
  crate: 'assets/pixel/crate.png',
  target: FLAG_SPRITE_URL,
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

// Force-vector colour bands: calm green below 15 N, amber below 28 N,
// terracotta above — the gradient, its glow and the halo behind the shaft.
const FORCE_BANDS = [
  { below: 15, from: '#4A7C59', to: '#82B366', glow: 'rgba(74,124,89,0.4)', halo: 'rgba(74, 124, 89, 0.35)' },
  { below: 28, from: '#82B366', to: '#E8B949', glow: 'rgba(232,185,73,0.4)', halo: 'rgba(232, 185, 73, 0.35)' },
  { below: Infinity, from: '#E8B949', to: '#E06D53', glow: 'rgba(224,109,83,0.4)', halo: 'rgba(224, 109, 83, 0.4)' }
];

// Static scenery (dot grid, surface texture, distance ruler) is baked into an
// offscreen layer once per surface/size/DPR instead of being re-pathed per frame.
const sceneryCache = new Map();
const SCENERY_CACHE_MAX = 12; // bound memory on resize

class PhysicsRenderer extends CanvasEngine {
  loadTextures() {
    for (const [key, url] of Object.entries(TEXTURE_ASSETS)) {
      onTextureReady(getTextureImage(url), (img) => {
        if (this.destroyed) return;
        this.textures[key] = img;
        // The baked scenery layer may already include the old (untextured)
        // ground, so drop it and let it rebuild with the pixel sprite.
        sceneryCache.clear();
      });
    }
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
    const dpr = labDevicePixelRatio();
    // The ruler's numbers follow textScale, so a layer baked before the
    // stage was measured (or before a phone rotated) must not be reused.
    const key = `${this.state.surface.type}|${w}x${h}@${dpr}|${this.textScale}`;
    const cached = sceneryCache.get(key);
    if (cached) return cached;

    if (sceneryCache.size > SCENERY_CACHE_MAX) sceneryCache.clear();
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
    this.useCanvasScale('main');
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

    this.drawSky(ctx, w, this.groundY);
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

  // ===== Guide's surveillance feed =====
  // The Guide sees the SAME scene the Operator sees, scaled down: the pixel
  // landscape, the ground tiles and the real crate/target sprites.
  renderMini(telemetry) {
    if (!this.miniCtx) return;
    this.useCanvasScale('mini');
    const ctx = this.miniCtx;
    const { w, h } = this.miniLogicalSize;
    // Network coords arrive in the Operator's 880-wide world; map into this feed
    const worldToMini = w / CanvasEngine.CANVAS_W;
    const yScale = h / CanvasEngine.CANVAS_H;

    this.lastMiniTelemetry = telemetry;

    // 60 FPS LERP - glide toward the latest network position instead of snapping
    if (!this.hasRemoteTelemetry) {
      this.netCrateX = telemetry.x;
      this.hasRemoteTelemetry = true;
    }
    this.netCrateX += (telemetry.x - this.netCrateX) * LAB_FEED_LERP;
    const smoothX = this.netCrateX;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);

    const groundY = Math.round(this.groundY * yScale);
    this.drawSky(ctx, w, groundY);
    this.drawMiniGround(ctx, w, h, groundY, PIXEL_TILE * worldToMini);
    this.stepMiniTrail(telemetry, smoothX);

    const crate = {
      x: smoothX * worldToMini,
      w: this.state.crate.width * worldToMini,
      h: this.state.crate.height * yScale
    };
    crate.y = groundY - crate.h;

    this.drawMiniTrail(ctx, crate, worldToMini);
    this.drawMiniTarget(ctx, (telemetry.targetX || this.state.target.x) * worldToMini, groundY, worldToMini);
    this.drawGhostVector(ctx, crate, worldToMini);
    this.drawMiniCrate(ctx, crate);
    if (telemetry.appliedForce > 0) this.drawMiniForce(ctx, crate, telemetry.appliedForce * FORCE_ARROW_PX_PER_N * worldToMini);

    this.drawLiveLabel(ctx);
  }

  drawMiniGround(ctx, w, h, groundY, tile) {
    const groundImg = this.textures['ground_' + this.state.surface.type];
    if (groundImg) {
      ctx.imageSmoothingEnabled = false;
      for (let x = 0; x < w; x += tile) ctx.drawImage(groundImg, x, groundY, tile, tile);
    }
    ctx.fillStyle = SURFACE_BODY[this.state.surface.type] || SURFACE_BODY.ice;
    ctx.fillRect(0, groundY + tile, w, Math.max(0, h - groundY - tile));
    ctx.fillStyle = '#2B3539';
    ctx.fillRect(0, groundY, w, 2);
  }

  // Motion trail: a ghost of the crate per frame while it slides, fading out.
  stepMiniTrail(telemetry, smoothX) {
    if (telemetry.isSimulating && telemetry.vx > 0.05) {
      this.miniTrail.push({ x: smoothX, alpha: 0.35 });
      if (this.miniTrail.length > 26) this.miniTrail.shift();
    }
    for (let i = this.miniTrail.length - 1; i >= 0; i--) {
      this.miniTrail[i].alpha -= 0.018;
      if (this.miniTrail[i].alpha <= 0) this.miniTrail.splice(i, 1);
    }
  }

  drawMiniTrail(ctx, crate, worldToMini) {
    for (const t of this.miniTrail) {
      ctx.globalAlpha = Math.max(0, t.alpha);
      ctx.fillStyle = '#C49258';
      ctx.fillRect(t.x * worldToMini, crate.y, crate.w, crate.h);
    }
    ctx.globalAlpha = 1;
  }

  // Target pad + downloaded marker sprite
  drawMiniTarget(ctx, targetX, groundY, worldToMini) {
    const targetW = this.state.target.width * worldToMini;
    ctx.fillStyle = 'rgba(74, 124, 89, 0.4)';
    ctx.fillRect(targetX - targetW / 2, groundY - 12, targetW, 12);
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.strokeRect(targetX - targetW / 2, groundY - 12, targetW, 12);
    const targetImg = this.textures.target;
    const tSize = Math.round(26 * worldToMini + 14);
    if (targetImg) {
      // The sprite's pole fills its left third; centre that pole on the pad.
      ctx.drawImage(targetImg, Math.round(targetX - tSize / 6), Math.round(groundY - 12 - tSize), tSize, tSize);
    }
  }

  // Ghost vector: the Operator's pre-shot intent (fades after ~1s idle)
  drawGhostVector(ctx, crate, worldToMini) {
    if (!this.ghostVector) return;
    const ghostAge = performance.now() - this.ghostVector.receivedAt;
    if (ghostAge > 1000) {
      this.ghostVector = null;
      return;
    }
    const ghostAlpha = Math.max(0, 0.7 * (1 - ghostAge / 1000));
    const gHandleX = (this.ghostVector.dragHandleX != null
      ? this.ghostVector.dragHandleX
      : this.ghostVector.x + this.state.crate.width + this.ghostVector.appliedForce * FORCE_ARROW_PX_PER_N) * worldToMini;
    const gHandleY = Math.round(crate.y + crate.h / 2);
    ctx.save();
    ctx.globalAlpha = ghostAlpha;
    ctx.strokeStyle = '#4A7C59';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(crate.x + crate.w, gHandleY);
    ctx.lineTo(gHandleX, gHandleY);
    ctx.stroke();
    ctx.restore();
  }

  // The crate itself, drawn from the downloaded sprite
  drawMiniCrate(ctx, crate) {
    const crateImg = this.textures.crate;
    if (crateImg) {
      ctx.drawImage(crateImg, Math.round(crate.x), Math.round(crate.y), Math.round(crate.w), Math.round(crate.h));
    } else {
      ctx.fillStyle = '#C49258';
      ctx.fillRect(crate.x, crate.y, crate.w, crate.h);
      ctx.strokeStyle = '#2B3539';
      ctx.lineWidth = 2;
      ctx.strokeRect(crate.x, crate.y, crate.w, crate.h);
    }
  }

  // Force vector (terracotta, no glow)
  drawMiniForce(ctx, crate, arrowLen) {
    const startX = crate.x + crate.w;
    const ay = Math.round(crate.y + crate.h / 2);
    ctx.strokeStyle = '#C4573F';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(startX, ay);
    ctx.lineTo(startX + arrowLen, ay);
    ctx.stroke();
    ctx.fillStyle = '#C4573F';
    ctx.beginPath();
    ctx.moveTo(startX + arrowLen + 5, ay);
    ctx.lineTo(startX + arrowLen - 1, ay - 4);
    ctx.lineTo(startX + arrowLen - 1, ay + 4);
    ctx.fill();
  }

  // ===== Operator stage =====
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

  drawSky(ctx, w, groundY) {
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
    ctx.font = this.font(6);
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
    const maxX = w - HAZARD_WALL_INSET;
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

    ctx.restore();

    // Planted at the pad's centre: the exact target force stops the crate's
    // centre right on the pole.
    this.drawPlantedFlag(ctx, t.x, groundY, 'TARGET');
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

  // The force the Operator is dialling in: a spring from the crate's face to
  // the drag handle, and above it the force arrow with its newton ticks.
  drawVectorArrow(ctx) {
    const crate = this.state.crate;
    const appliedF = this.state.appliedForce;
    const v = {
      originX: crate.x + crate.width,
      originY: this.groundY - crate.height / 2,
      targetX: this.dragHandle.x,
      targetY: this.dragHandle.y,
      appliedF,
      band: FORCE_BANDS.find((b) => appliedF < b.below),
      shaftY: this.groundY - crate.height / 2 - 18
    };

    ctx.save();
    this.drawSpring(ctx, v);
    this.drawForceShaft(ctx, v);
    this.drawChip(ctx, `${appliedF.toFixed(1)} N`, (v.originX + v.targetX) / 2 + 8, v.originY - 34 - 11 * this.textScale);
    this.drawForceHandle(ctx, v);
    ctx.restore();
  }

  drawSpring(ctx, v) {
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(v.originX, v.originY);
    const coils = 6;
    const length = v.targetX - v.originX;
    const coilW = length / (coils * 2);
    for (let i = 0; i < coils * 2; i++) {
      ctx.lineTo(v.originX + (i + 1) * coilW, v.originY + (i % 2 === 0 ? -6 : 6));
    }
    ctx.lineTo(v.targetX, v.targetY);
    ctx.stroke();
  }

  // Gradient shaft, one tick per 5 N (major every 10 N), soft halo, arrowhead.
  drawForceShaft(ctx, v) {
    const { originX, targetX, appliedF, band, shaftY } = v;
    const arrowGrad = ctx.createLinearGradient(originX, shaftY, targetX, shaftY);
    arrowGrad.addColorStop(0, band.from);
    arrowGrad.addColorStop(1, band.to);

    const vectorWidth = Math.min(8.5, Math.max(3.2, 3.2 + (appliedF / FORCE_MAX_N) * 5.3));
    ctx.shadowBlur = 8;
    ctx.shadowColor = band.glow;

    ctx.strokeStyle = arrowGrad;
    ctx.lineWidth = vectorWidth;
    ctx.beginPath();
    ctx.moveTo(originX + 8, shaftY);
    ctx.lineTo(targetX + 6, shaftY);
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = 'rgba(43, 53, 57, 0.55)';
    ctx.lineWidth = 1.4;
    const shaftLen = (targetX + 6) - (originX + 8);
    for (let n = 5; n < FORCE_MAX_N; n += 5) {
      if (n > appliedF) break;
      const tx = originX + 8 + n * FORCE_ARROW_PX_PER_N;
      if (tx > targetX + 2) break;
      const isMajor = n % 10 === 0;
      ctx.beginPath();
      ctx.moveTo(tx, shaftY - (isMajor ? 6 : 3.5));
      ctx.lineTo(tx, shaftY + (isMajor ? 6 : 3.5));
      ctx.stroke();
    }

    if (shaftLen > 8) {
      const haloGrad = ctx.createLinearGradient(originX, shaftY, targetX, shaftY);
      haloGrad.addColorStop(0, 'rgba(232, 185, 73, 0)');
      haloGrad.addColorStop(1, band.halo);
      ctx.strokeStyle = haloGrad;
      ctx.lineWidth = vectorWidth + 7;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(originX + 8, shaftY);
      ctx.lineTo(targetX + 4, shaftY);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const headSize = Math.min(18, Math.max(10, 8 + (appliedF / FORCE_MAX_N) * 8));
    ctx.fillStyle = arrowGrad;
    ctx.strokeStyle = '#2B3539';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(targetX + headSize, shaftY);
    ctx.lineTo(targetX + 2, shaftY - headSize * 0.65);
    ctx.lineTo(targetX + 2, shaftY + headSize * 0.65);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }

  // The grabbable knob at the spring's end, with a pulse after each change.
  drawForceHandle(ctx, v) {
    const { targetX, targetY } = v;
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
    ctx.beginPath(); ctx.arc(targetX, targetY, this.dragHandle.radius * this.handleScale, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 2; ctx.stroke();

    ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(targetX - 4, targetY - 5); ctx.lineTo(targetX - 4, targetY + 5);
    ctx.moveTo(targetX, targetY - 5); ctx.lineTo(targetX, targetY + 5);
    ctx.moveTo(targetX + 4, targetY - 5); ctx.lineTo(targetX + 4, targetY + 5);
    ctx.stroke();
  }
}
