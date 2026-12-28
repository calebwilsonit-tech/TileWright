import type * as THREE from 'three';
import type { Face3D } from './types';

/** Seconds a blink takes, and how far apart blinks come. */
const BLINK = 0.18;
const BLINK_EVERY = 3.6;

/** How shut the lids are at `time` for a blinking face. `seed` keeps two characters from blinking together. */
export function blinkAt(time: number, seed: number): number {
  const at = (time + (seed * 1.37) % BLINK_EVERY) % BLINK_EVERY;
  return at < BLINK ? Math.sin((at / BLINK) * Math.PI) : 0;
}

/**
 * The face shapes of one object, set from its `face3d` component. Names are the model's own morph target names (ARKit's
 * jawOpen, eyeBlinkLeft and so on for the engine's characters). A name taken out of the component goes back to zero.
 */
export class ModelFace {
  private readonly held = new Set<string>();

  weights(face: Face3D | undefined, time: number, seed: number): Record<string, number> | undefined {
    if (!face && this.held.size === 0) return undefined;
    const out: Record<string, number> = {};
    for (const name of this.held) out[name] = 0;
    this.held.clear();
    for (const [name, value] of Object.entries(face?.weights ?? {})) {
      if (!Number.isFinite(value)) continue;
      out[name] = Math.min(1, Math.max(0, value));
      this.held.add(name);
    }
    if (face?.autoBlink) {
      const shut = blinkAt(time, seed);
      for (const name of ['eyeBlinkLeft', 'eyeBlinkRight']) {
        out[name] = Math.max(out[name] ?? 0, shut);
        this.held.add(name);
      }
    }
    return out;
  }
}

/** Put weights on every mesh under `root` that has a shape of that name. */
export function setMorphs(root: THREE.Object3D, weights: Record<string, number>): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const names = mesh.morphTargetDictionary;
    const values = mesh.morphTargetInfluences;
    if (!mesh.isMesh || !names || !values) return;
    for (const [name, value] of Object.entries(weights)) {
      const i = names[name];
      if (i !== undefined) values[i] = value;
    }
  });
}
