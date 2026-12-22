// Apache-2.0 AND MIT (optical wiper-arc & wind-smear droplet design inspired by Plotwide/rally-simulator)
// Lightweight zero-WebGPU-stall cockpit windshield rain + speed-smear + oscillating wiper-arc overlay.
// Mirrors UE 5.8's OpenGridWindshieldRain.ush + rs::ue5::CockpitImmersionIntegrator so WebGPU cockpit
// view in rain has refractive side-glass water beads, airflow trails, and live wiper clearing.

interface Drop {
  x: number; // 0..1 normalized screen X
  y: number; // 0..1 normalized screen Y
  r: number; // base radius px
  age: number;
  seed: number;
}

export class WindshieldRainOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private drops: Drop[] = [];
  private wiperPhase = 0;
  private visible = false;
  private w = 0;
  private h = 0;

  constructor() {
    const c = document.createElement('canvas');
    c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:12;display:none;';
    document.body.appendChild(c);
    this.canvas = c;
    this.ctx = c.getContext('2d')!;
    // Pre-allocate fixed drop pool (zero GC pressure per frame)
    for (let i = 0; i < 110; i++) {
      this.drops.push({
        x: Math.random(),
        y: Math.random() * 0.82,
        r: 1.6 + Math.pow(Math.random(), 2) * 5.2,
        age: Math.random() * 2.5,
        seed: Math.random() * 100,
      });
    }
  }

  private resize() {
    const nw = Math.max(320, Math.floor(innerWidth * 0.65));
    const nh = Math.max(180, Math.floor(innerHeight * 0.65));
    if (nw !== this.w || nh !== this.h) {
      this.w = nw;
      this.h = nh;
      this.canvas.width = nw;
      this.canvas.height = nh;
    }
  }

  update(dt: number, active: boolean, rainIntensity01: number, speedKmh: number) {
    const show = active && rainIntensity01 > 0.03;
    if (!show) {
      if (this.visible) {
        this.canvas.style.display = 'none';
        this.visible = false;
      }
      return;
    }
    if (!this.visible) {
      this.canvas.style.display = 'block';
      this.visible = true;
    }
    this.resize();
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    ctx.clearRect(0, 0, w, h);

    // Wiper sweep cycle (matches rs::ue5::CockpitImmersionIntegrator: faster period in heavy rain)
    const periodS = Math.max(0.72, Math.min(1.85, 1.85 - 1.05 * rainIntensity01));
    this.wiperPhase = (this.wiperPhase + Math.min(dt, 0.05) / periodS) % 1;
    const swing = 0.5 - 0.5 * Math.cos(this.wiperPhase * Math.PI * 2); // 0..1..0
    const pivX = w * 0.62;
    const pivY = h * 0.96;
    const armR = Math.min(w * 0.58, h * 0.86);
    const a0 = -Math.PI * 0.14;
    const a1 = -Math.PI * 0.86;
    const bladeAng = a0 + (a1 - a0) * swing;
    const speedNorm = Math.min(1.4, Math.abs(speedKmh) / 130);

    // Draw subtle wet glass vignette outside wiper arc
    ctx.save();
    ctx.strokeStyle = `rgba(185, 215, 235, ${0.06 * rainIntensity01})`;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(pivX, pivY, armR, a1, a0);
    ctx.stroke();

    // Update & render raindrops + outward wind-smear trails
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      const px = d.x * w;
      const py = d.y * h;
      const dx = px - pivX;
      const dy = py - pivY;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const inArc = dist > armR * 0.18 && dist < armR * 0.99 && ang >= a1 && ang <= a0;

      // Clear drops freshly swept by the blade
      if (inArc && Math.abs(ang - bladeAng) < 0.095) {
        d.age = 0;
      } else {
        d.age += dt * (0.6 + 1.4 * rainIntensity01);
      }

      // Airflow smears un-wiped drops radially upward/outward at speed
      if (!inArc) {
        const flow = (0.04 + 0.36 * speedNorm * speedNorm) * dt * (0.4 + 0.6 * (d.r / 6.8));
        d.y -= flow;
        d.x += (d.x - 0.5) * flow * 0.65;
        if (d.y < -0.02 || d.x < -0.02 || d.x > 1.02) {
          d.x = Math.random();
          d.y = 0.15 + Math.random() * 0.72;
          d.age = 1.2;
        }
      }

      const alpha = Math.min(1, d.age * 0.75) * (inArc ? 0.32 : 0.68) * rainIntensity01;
      if (alpha < 0.04) continue;

      const rad = d.r * Math.min(1, 0.35 + d.age * 0.65);
      // Speed smear trail on un-wiped side glass
      if (!inArc && speedNorm > 0.18) {
        const tailLen = (6 + 24 * speedNorm * speedNorm) * (rad / 4.5);
        ctx.strokeStyle = `rgba(210, 232, 248, ${alpha * 0.42})`;
        ctx.lineWidth = Math.max(0.9, rad * 0.52);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - (d.x - 0.5) * tailLen * 0.45, py + tailLen);
        ctx.stroke();
      }
      // Glossy bead highlight + dark refractive rim
      ctx.fillStyle = `rgba(225, 240, 255, ${alpha * 0.58})`;
      ctx.beginPath();
      ctx.ellipse(px, py, rad * 0.82, rad * (1 + (inArc ? 0 : speedNorm * 0.85)), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(18, 28, 38, ${alpha * 0.48})`;
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Draw moving dark rubber wiper blade across lower windshield
    const bx0 = pivX + Math.cos(bladeAng) * (armR * 0.22);
    const by0 = pivY + Math.sin(bladeAng) * (armR * 0.22);
    const bx1 = pivX + Math.cos(bladeAng) * armR;
    const by1 = pivY + Math.sin(bladeAng) * armR;
    ctx.strokeStyle = 'rgba(18, 20, 24, 0.88)';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx0, by0);
    ctx.lineTo(bx1, by1);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(120, 140, 155, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bx0, by0);
    ctx.lineTo(bx1, by1);
    ctx.stroke();
    ctx.restore();
  }

  dispose() {
    this.canvas.remove();
  }
}
