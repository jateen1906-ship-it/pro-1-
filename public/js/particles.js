/**
 * Particle sparks, confetti, explosion flash and screen shake.
 * The render loop sleeps when there is nothing to draw (saves battery on mobile).
 */

const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

class ParticleEngine {
  constructor() {
    this.canvas = document.getElementById('fxCanvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.particles = [];
    this.running = false;
    this.dpr = 1;

    if (this.canvas) {
      this.resize();
      window.addEventListener('resize', () => this.resize(), { passive: true });
    }
  }

  resize() {
    if (!this.canvas) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  start() {
    if (this.running || !this.ctx) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame((t) => this.loop(t));
  }

  createSparks(x, y, count = 35, color = '#ffcc00') {
    if (!this.ctx) return;
    const n = reduceMotion ? Math.ceil(count / 3) : count;
    for (let i = 0; i < n; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * 8 + 2;
      this.particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1,
        size: Math.random() * 3 + 1.5,
        color: Math.random() > 0.4 ? color : '#ffffff',
        alpha: 1,
        decay: Math.random() * 0.03 + 0.02,
        gravity: 0.15,
        shape: 'dot'
      });
    }
    this.start();
  }

  confetti() {
    if (!this.ctx || reduceMotion) return;
    const colors = ['#d4f93d', '#9d77ff', '#22c55e', '#fafafa', '#f59e0b'];
    const w = window.innerWidth;
    for (let i = 0; i < 140; i++) {
      this.particles.push({
        x: Math.random() * w,
        y: -20 - Math.random() * 200,
        vx: (Math.random() - 0.5) * 3,
        vy: Math.random() * 3 + 2,
        size: Math.random() * 6 + 4,
        color: colors[i % colors.length],
        alpha: 1,
        decay: 0.004 + Math.random() * 0.004,
        gravity: 0.04,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        shape: 'rect'
      });
    }
    this.start();
  }

  explode() {
    const flash = document.createElement('div');
    flash.className = 'explosion-flash';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), 900);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    this.createSparks(cx, cy, 90, '#ff6a00');
    this.createSparks(cx, cy, 40, '#ff2200');
  }

  shakeScreen(intensity = 15, durationMs = 600) {
    const app = document.getElementById('app');
    if (!app || reduceMotion) return;
    const start = performance.now();
    const step = (now) => {
      const elapsed = now - start;
      if (elapsed > durationMs) {
        app.style.transform = '';
        return;
      }
      const k = intensity * (1 - elapsed / durationMs);
      app.style.transform = `translate(${(Math.random() - 0.5) * k * 2}px, ${(Math.random() - 0.5) * k * 2}px)`;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  loop(now) {
    // Normalise to 60fps steps so motion speed is the same on 120Hz screens
    const dt = Math.min(3, (now - this.last) / 16.67);
    this.last = now;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += p.gravity * dt;
      p.alpha -= p.decay * dt;

      if (p.alpha <= 0 || p.y > window.innerHeight + 40) {
        this.particles.splice(i, 1);
        continue;
      }

      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      if (p.shape === 'rect') {
        p.rot += p.vr * dt;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    if (this.particles.length > 0) {
      requestAnimationFrame((t) => this.loop(t));
    } else {
      this.running = false;
    }
  }
}

export const particles = new ParticleEngine();
