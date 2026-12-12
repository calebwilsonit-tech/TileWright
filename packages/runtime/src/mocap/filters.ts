import * as THREE from 'three';

/**
 * One-Euro Filter (Casiez et al., CHI 2012) — adaptive low-pass filter for real-time motion capture.
 * Removes webcam landmark jitter during slow/still poses while preserving low-latency responsiveness
 * during fast movements (waves, punches, head shakes, blinks).
 */
export class OneEuroFilter {
  private prevX: number | null = null;
  private prevDx = 0;
  private prevT: number | null = null;

  constructor(
    public minCutoff = 1.4,
    public beta = 0.08,
    public dCutoff = 1.0,
  ) {}

  reset(): void {
    this.prevX = null;
    this.prevDx = 0;
    this.prevT = null;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1.0 / (2 * Math.PI * Math.max(0.001, cutoff));
    return 1.0 / (1.0 + tau / Math.max(1e-4, dt));
  }

  filter(x: number, tSeconds: number): number {
    if (this.prevX === null || this.prevT === null) {
      this.prevX = x;
      this.prevT = tSeconds;
      this.prevDx = 0;
      return x;
    }
    const dt = Math.max(1 / 240, tSeconds - this.prevT);
    this.prevT = tSeconds;

    const dx = (x - this.prevX) / dt;
    const ad = this.alpha(this.dCutoff, dt);
    const edx = ad * dx + (1 - ad) * this.prevDx;
    this.prevDx = edx;

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(cutoff, dt);
    const out = a * x + (1 - a) * this.prevX;
    this.prevX = out;
    return out;
  }
}

export class Vec3Filter {
  private readonly fx: OneEuroFilter;
  private readonly fy: OneEuroFilter;
  private readonly fz: OneEuroFilter;

  constructor(minCutoff = 1.5, beta = 0.12) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
    this.fz = new OneEuroFilter(minCutoff, beta);
  }

  setParams(minCutoff: number, beta: number): void {
    this.fx.minCutoff = this.fy.minCutoff = this.fz.minCutoff = minCutoff;
    this.fx.beta = this.fy.beta = this.fz.beta = beta;
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }

  filter(v: THREE.Vector3, t: number, target = new THREE.Vector3()): THREE.Vector3 {
    return target.set(this.fx.filter(v.x, t), this.fy.filter(v.y, t), this.fz.filter(v.z, t));
  }
}

/** Adaptive quaternion smoother using SLERP with velocity-aware smoothing. */
export class QuatSmoother {
  private prev: THREE.Quaternion | null = null;
  private prevT: number | null = null;

  reset(): void {
    this.prev = null;
    this.prevT = null;
  }

  filter(q: THREE.Quaternion, t: number, smoothing: number): THREE.Quaternion {
    if (!this.prev || this.prevT === null || smoothing <= 0.001) {
      this.prev = q.clone();
      this.prevT = t;
      return q.clone();
    }
    const dt = Math.max(1 / 240, Math.min(0.2, t - this.prevT));
    this.prevT = t;
    // Map smoothing 0..1 to exponential time constant
    const speed = 28 * (1 - Math.min(0.95, smoothing)) + 2.5;
    const angle = this.prev.angleTo(q);
    // Boost responsiveness when moving quickly
    const adaptive = Math.min(1, 1 - Math.exp(-(speed + angle * 10) * dt));
    this.prev.slerp(q, adaptive);
    return this.prev.clone();
  }
}
