/**
 * Particle burst used on level success and on the victory screen, painted on
 * the full-window #effects-canvas overlay.
 */
class VectorEffectsCannon {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.particles = [];
    this.rings = [];
    this.isActive = false;
    this.colors = ['#E06D53', '#4A7C59', '#E8B949', '#2B3539', '#3D5A6C'];

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  burst(count = 60) {
    this.resize();
    this.particles = [];
    this.rings = [];
    const originX = window.innerWidth / 2;
    const originY = window.innerHeight / 2;

    for (let r = 0; r < 3; r++) {
      this.rings.push({
        x: originX, y: originY,
        radius: 10 + r * 15, maxRadius: 180 + r * 60,
        speed: 4 + r * 2.5,
        color: this.colors[r % this.colors.length],
        lineWidth: 3 - r * 0.5, alpha: 1
      });
    }

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3.5 + Math.random() * 8.5;
      const type = Math.random() > 0.4 ? 'star' : 'diamond';
      this.particles.push({
        type, x: originX, y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2.5,
        size: 6 + Math.random() * 8,
        points: 4 + (Math.random() > 0.5 ? 1 : 0),
        rotation: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.18,
        color: this.colors[Math.floor(Math.random() * this.colors.length)],
        opacity: 1
      });
    }

    // A burst while one is still playing (level success, then the victory
    // screen) restarts the particles in the running loop; starting a second
    // rAF chain made every particle move twice per frame.
    if (this.isActive) return;
    this.isActive = true;
    this.animate();
  }

  drawStar(ctx, cx, cy, spikes, outerRadius, innerRadius) {
    let rot = Math.PI / 2 * 3;
    const step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outerRadius);
    for (let i = 0; i < spikes; i++) {
      ctx.lineTo(cx + Math.cos(rot) * outerRadius, cy + Math.sin(rot) * outerRadius);
      rot += step;
      ctx.lineTo(cx + Math.cos(rot) * innerRadius, cy + Math.sin(rot) * innerRadius);
      rot += step;
    }
    ctx.lineTo(cx, cy - outerRadius);
    ctx.closePath();
  }

  animate() {
    if (!this.isActive || !this.ctx) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    let hasActiveElements = false;

    for (const ring of this.rings) {
      if (ring.alpha > 0.02) {
        hasActiveElements = true;
        ring.radius += ring.speed;
        ring.alpha -= 0.02;
        ctx.save();
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.lineWidth;
        ctx.globalAlpha = Math.max(0, ring.alpha);
        ctx.beginPath(); ctx.arc(ring.x, ring.y, ring.radius, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }

    for (const p of this.particles) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.2;
      p.rotation += p.vRot; p.opacity -= 0.013;
      if (p.opacity > 0) {
        hasActiveElements = true;
        ctx.save();
        ctx.translate(p.x, p.y); ctx.rotate(p.rotation);
        ctx.globalAlpha = Math.max(0, p.opacity);
        ctx.fillStyle = p.color; ctx.strokeStyle = '#2B3539'; ctx.lineWidth = 1.2;
        if (p.type === 'star') {
          this.drawStar(ctx, 0, 0, p.points, p.size, p.size * 0.45);
          ctx.fill(); ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(0, -p.size); ctx.lineTo(p.size * 0.65, 0);
          ctx.lineTo(0, p.size); ctx.lineTo(-p.size * 0.65, 0);
          ctx.closePath(); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      }
    }

    if (hasActiveElements) {
      requestAnimationFrame(() => this.animate());
    } else {
      this.isActive = false;
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }
}

window.VectorEffectsCannon = VectorEffectsCannon;
