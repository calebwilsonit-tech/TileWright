import type { Vec3 } from './physics3d';
import type { AudioSource3D } from './types';

export type SpatialAudioResolver = (clipPath: string) => Promise<ArrayBuffer | string | null>;

interface ActiveSpatialVoice {
  source: AudioBufferSourceNode;
  panner: PannerNode;
  gain: GainNode;
  entityId?: number;
}

/**
 * Web Audio 3D Spatial / Positional Audio Engine.
 * Syncs `AudioContext.listener` every frame to the active Three.js 3D camera position, forward, and up vectors,
 * and renders HRTF distance-attenuated 3D sound sources via `PannerNode`.
 */
export class SpatialAudio3D {
  private ctx: AudioContext | null = null;
  private resolver: SpatialAudioResolver | null = null;
  private readonly bufferCache = new Map<string, AudioBuffer>();
  private readonly entityVoices = new Map<number, ActiveSpatialVoice>();
  private readonly oneShots = new Set<ActiveSpatialVoice>();
  private masterVolume = 1;
  private listenerPos: Vec3 = { x: 0, y: 0, z: 0 };
  private listenerFwd: Vec3 = { x: 0, y: 0, z: -1 };
  private listenerUp: Vec3 = { x: 0, y: 1, z: 0 };

  setResolver(resolver: SpatialAudioResolver | null): void {
    this.resolver = resolver;
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(2, vol));
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => undefined);
      }
      return this.ctx;
    }
    const Ctor =
      typeof window !== 'undefined'
        ? (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      this.applyListener();
      return this.ctx;
    } catch {
      return null;
    }
  }

  /** Sync listener transform from the active 3D camera. */
  setListener(pos: Vec3, forward: Vec3, up: Vec3 = { x: 0, y: 1, z: 0 }): void {
    this.listenerPos = { ...pos };
    this.listenerFwd = { ...forward };
    this.listenerUp = { ...up };
    this.applyListener();
  }

  getListenerState(): { position: Vec3; forward: Vec3; up: Vec3 } {
    return {
      position: { ...this.listenerPos },
      forward: { ...this.listenerFwd },
      up: { ...this.listenerUp },
    };
  }

  private applyListener(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const l = ctx.listener;
    const t = ctx.currentTime;
    if ('positionX' in l && l.positionX) {
      l.positionX.setValueAtTime(this.listenerPos.x, t);
      l.positionY.setValueAtTime(this.listenerPos.y, t);
      l.positionZ.setValueAtTime(this.listenerPos.z, t);
      l.forwardX.setValueAtTime(this.listenerFwd.x, t);
      l.forwardY.setValueAtTime(this.listenerFwd.y, t);
      l.forwardZ.setValueAtTime(this.listenerFwd.z, t);
      l.upX.setValueAtTime(this.listenerUp.x, t);
      l.upY.setValueAtTime(this.listenerUp.y, t);
      l.upZ.setValueAtTime(this.listenerUp.z, t);
    } else if (typeof (l as unknown as { setPosition?: (...a: number[]) => void }).setPosition === 'function') {
      (l as unknown as { setPosition: (...a: number[]) => void }).setPosition(
        this.listenerPos.x,
        this.listenerPos.y,
        this.listenerPos.z,
      );
      (l as unknown as { setOrientation: (...a: number[]) => void }).setOrientation(
        this.listenerFwd.x,
        this.listenerFwd.y,
        this.listenerFwd.z,
        this.listenerUp.x,
        this.listenerUp.y,
        this.listenerUp.z,
      );
    }
  }

  private async decodeClip(clip: string): Promise<AudioBuffer | null> {
    if (!clip) return null;
    const cached = this.bufferCache.get(clip);
    if (cached) return cached;
    const ctx = this.ensureContext();
    if (!ctx || !this.resolver) return null;
    try {
      const resolved = await this.resolver(clip);
      if (!resolved) return null;
      let raw: ArrayBuffer;
      if (typeof resolved === 'string') {
        const res = await fetch(resolved);
        if (!res.ok) return null;
        raw = await res.arrayBuffer();
      } else {
        raw = resolved.slice(0);
      }
      const decoded = await ctx.decodeAudioData(raw);
      this.bufferCache.set(clip, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  /** Compute analytical inverse-distance attenuation factor (useful for headless testing & fallback gain). */
  static computeAttenuation(listener: Vec3, source: Vec3, refDistance = 2.5, maxDistance = 35, rolloff = 1.2): number {
    const dist = Math.hypot(source.x - listener.x, source.y - listener.y, source.z - listener.z);
    if (dist >= maxDistance) return 0;
    const d = Math.max(refDistance, dist);
    return refDistance / (refDistance + rolloff * (d - refDistance));
  }

  /** Play a spatial sound bound to an entity (stops any previous voice on that entity). */
  async playEntity(entityId: number, cfg: AudioSource3D, pos: Vec3): Promise<boolean> {
    this.stopEntity(entityId);
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const buf = await this.decodeClip(cfg.clip);
    if (!buf) return false;

    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.loop = Boolean(cfg.loop);
    source.playbackRate.value = Math.max(0.25, Math.min(4, cfg.pitch || 1));

    const panner = ctx.createPanner();
    panner.panningModel = cfg.spatial ? 'HRTF' : 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = Math.max(0.1, cfg.refDistance || 2.5);
    panner.maxDistance = Math.max(1, cfg.maxDistance || 35);
    panner.rolloffFactor = cfg.spatial ? Math.max(0, cfg.rolloffFactor ?? 1.2) : 0;
    this.setPannerPos(panner, pos, ctx.currentTime);

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(2, cfg.volume ?? 1)) * this.masterVolume;

    source.connect(panner);
    panner.connect(gain);
    gain.connect(ctx.destination);

    const voice: ActiveSpatialVoice = { source, panner, gain, entityId };
    this.entityVoices.set(entityId, voice);
    source.onended = () => {
      if (this.entityVoices.get(entityId) === voice) {
        this.entityVoices.delete(entityId);
      }
      try {
        source.disconnect();
        panner.disconnect();
        gain.disconnect();
      } catch {
        /* ignore */
      }
    };
    source.start();
    return true;
  }

  /** Update the 3D position of an active entity voice as the entity moves. */
  updateEntityPosition(entityId: number, pos: Vec3): void {
    const v = this.entityVoices.get(entityId);
    if (!v || !this.ctx) return;
    this.setPannerPos(v.panner, pos, this.ctx.currentTime);
  }

  /** Play a one-shot 3D positional sound at world coordinates `pos`. */
  async playAt(
    clip: string,
    pos: Vec3,
    opts: { volume?: number; pitch?: number; refDistance?: number; maxDistance?: number; rolloffFactor?: number } = {},
  ): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const buf = await this.decodeClip(clip);
    if (!buf) return false;

    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.playbackRate.value = Math.max(0.25, Math.min(4, opts.pitch ?? 1));

    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = Math.max(0.1, opts.refDistance ?? 2.5);
    panner.maxDistance = Math.max(1, opts.maxDistance ?? 35);
    panner.rolloffFactor = Math.max(0, opts.rolloffFactor ?? 1.2);
    this.setPannerPos(panner, pos, ctx.currentTime);

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(2, opts.volume ?? 1)) * this.masterVolume;

    source.connect(panner);
    panner.connect(gain);
    gain.connect(ctx.destination);

    const voice: ActiveSpatialVoice = { source, panner, gain };
    this.oneShots.add(voice);
    source.onended = () => {
      this.oneShots.delete(voice);
      try {
        source.disconnect();
        panner.disconnect();
        gain.disconnect();
      } catch {
        /* ignore */
      }
    };
    source.start();
    return true;
  }

  private setPannerPos(panner: PannerNode, pos: Vec3, t: number): void {
    if ('positionX' in panner && panner.positionX) {
      panner.positionX.setValueAtTime(pos.x, t);
      panner.positionY.setValueAtTime(pos.y, t);
      panner.positionZ.setValueAtTime(pos.z, t);
    } else if (typeof (panner as unknown as { setPosition?: (...a: number[]) => void }).setPosition === 'function') {
      (panner as unknown as { setPosition: (...a: number[]) => void }).setPosition(pos.x, pos.y, pos.z);
    }
  }

  isEntityPlaying(entityId: number): boolean {
    return this.entityVoices.has(entityId);
  }

  stopEntity(entityId: number): void {
    const v = this.entityVoices.get(entityId);
    if (!v) return;
    this.entityVoices.delete(entityId);
    try {
      v.source.stop();
      v.source.disconnect();
      v.panner.disconnect();
      v.gain.disconnect();
    } catch {
      /* ignore */
    }
  }

  stopAll(): void {
    for (const id of [...this.entityVoices.keys()]) this.stopEntity(id);
    for (const v of [...this.oneShots]) {
      try {
        v.source.stop();
        v.source.disconnect();
      } catch {
        /* ignore */
      }
    }
    this.oneShots.clear();
  }
}

export const spatialAudio3d = new SpatialAudio3D();
