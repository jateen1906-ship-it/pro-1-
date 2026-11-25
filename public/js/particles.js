/**
 * Particle Spark and Screen Shake FX System
 */

class ParticleEngine {
  constructor() {
    this.canvas = document.getElementById('fxCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.particles = [];
    this.animationFrame = null;

    if (this.canvas) {
      this.resize();
      window.addEventListener('resize', () => this.resize());
      this.loop();
    }
  }

  resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  // Spawn electrical sparks at client (x, y)
  createSparks(x, y, count = 35, color = '#ffcc00') {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * 8 + 2;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1,
        size: Math.random() * 3 + 1.5,
        color: Math.random() > 0.4 ? color : '#ffffff',
        alpha: 1,
        decay: Math.random() * 0.03 + 0.02,
        gravity: 0.15
      });
    }
  }

  // Screen shake effect
  shakeScreen(intensity = 15, durationMs = 600) {
    const app = document.getElementById('app');
    if (!app) return;
    const start = Date.now();

    const shakeInterval = setInterval(() => {
      const elapsed = Date.now() - start;
      if (elapsed > durationMs) {
        clearInterval(shakeInterval);
        app.style.transform = 'none';
        return;
      }
      const currentIntensity = intensity * (1 - elapsed / durationMs);
      const dx = (Math.random() - 0.5) * currentIntensity * 2;
      const dy = (Math.random() - 0.5) * currentIntensity * 2;
      app.style.transform = `translate(${dx}px, ${dy}px)`;
    }, 16);
  }

  loop() {
    if (!this.ctx) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.gravity;
      p.alpha -= p.decay;

      if (p.alpha <= 0) {
        this.particles.splice(i, 1);
        continue;
      }

      this.ctx.save();
      this.ctx.globalAlpha = p.alpha;
      this.ctx.fillStyle = p.color;
      this.ctx.shadowBlur = 8;
      this.ctx.shadowColor = p.color;
      this.ctx.beginPath();
      this.ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      this.ctx.fill();
      this.ctx.restore();
    }

    requestAnimationFrame(() => this.loop());
  }
}

export const particles = new ParticleEngine();
