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

export interface QuatFilterOptions {
  /** Base smoothing 0 (raw) .. 1 (heavy). */
  smoothing: number;
  /** Anti-jitter stability 0..1 (controls micro-deadzone & single-frame spike rejection). */
  stability?: number;
  /** Landmark confidence 0..1 (< 0.32 holds last good pose to prevent occlusion snaps). */
  confidence?: number;
}

/**
 * Anti-Jitter Adaptive Quaternion Smoother for webcam AI mocap:
 * - Hemisphere shortest-arc alignment (prevents 350° spin glitches)
 * - Confidence gating (holds steady when joints are occluded instead of teleporting)
 * - 1-frame outlier spike rejection (ignores sudden AI confusion glitches!)
 * - Micro-jitter deadzone when holding still + angular speed limiter
 */
export class QuatSmoother {
  private prev: THREE.Quaternion | null = null;
  private prevT: number | null = null;
  private pendingSpike: THREE.Quaternion | null = null;

  reset(): void {
    this.prev = null;
    this.prevT = null;
    this.pendingSpike = null;
  }

  get current(): THREE.Quaternion | null {
    return this.prev;
  }

  filter(qIn: THREE.Quaternion, t: number, optsOrSmoothing: number | QuatFilterOptions): THREE.Quaternion {
    const opts: QuatFilterOptions =
      typeof optsOrSmoothing === 'number'
        ? { smoothing: optsOrSmoothing, stability: 0.6, confidence: 1 }
        : optsOrSmoothing;
    const smoothing = opts.smoothing;
    const stability = Math.max(0, Math.min(1, opts.stability ?? 0.6));
    const confidence = Math.max(0, Math.min(1, opts.confidence ?? 1));

    const q = qIn.clone().normalize();
    if (!this.prev || this.prevT === null) {
      this.prev = q.clone();
      this.prevT = t;
      return q;
    }

    // Hold last stable pose when joint confidence drops (e.g. hand crossing torso or occluded behind wrist)
    if (confidence < 0.32) {
      this.prevT = t;
      return this.prev.clone();
    }

    if (smoothing <= 0.001 && stability <= 0.001) {
      this.prev.copy(q);
      this.prevT = t;
      return q;
    }

    // Enforce shortest-arc quaternion hemisphere so SLERP never spins the long way around!
    if (this.prev.dot(q) < 0) {
      q.set(-q.x, -q.y, -q.z, -q.w);
    }

    const dt = Math.max(1 / 240, Math.min(0.15, t - this.prevT));
    this.prevT = t;
    const angle = this.prev.angleTo(q);

    // 1. Single-frame AI confusion / spike rejection:
    // If a bone jumps > ~55° in a single frame, require a second consecutive confirming frame before accepting!
    const spikeThreshold = 1.65 - stability * 0.72; // ~0.93 rad (53°) at stability=1, ~1.22 rad (70°) at 0.6
    if (stability > 0.15 && angle > spikeThreshold) {
      if (this.pendingSpike && this.pendingSpike.angleTo(q) < 0.55) {
        // Confirmed real fast motion (2 frames agree) -> allow through with velocity clamp
        this.pendingSpike = null;
      } else {
        this.pendingSpike = q.clone();
        return this.prev.clone();
      }
    } else {
      this.pendingSpike = null;
    }

    // 2. Micro-jitter deadzone when user holds a pose steady
    const deadzone = stability * 0.026; // up to ~1.5° deadzone at stability=1
    if (angle < deadzone) {
      // Very gentle drift toward target so slow intentional motion still tracks without static wobble
      this.prev.slerp(q, 0.06);
      return this.prev.clone();
    }

    // 3. Confidence-weighted adaptive SLERP with max angular velocity cap
    const confWeight = confidence < 0.85 ? 0.25 + ((confidence - 0.32) / 0.53) * 0.75 : 1;
    const baseSpeed = 24 * (1 - Math.min(0.92, smoothing)) + 3.0;
    let alpha = Math.min(1, (1 - Math.exp(-(baseSpeed + angle * 8) * dt)) * confWeight);

    // Cap maximum rotation step per frame to prevent violent visual snaps
    const maxRadPerSec = 14 - stability * 5.5; // ~8.5..14 rad/s
    const maxStep = maxRadPerSec * dt;
    if (angle * alpha > maxStep && angle > 1e-4) {
      alpha = maxStep / angle;
    }

    this.prev.slerp(q, Math.max(0.02, Math.min(1, alpha)));
    return this.prev.clone();
  }
}
