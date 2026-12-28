import * as THREE from 'three';

/** Seconds one clip takes to hand over to the next. */
const FADE = 0.25;

/**
 * Plays the animation clips an imported model came with. Ask for a clip by name as often as you like (the renderer does,
 * every frame): it only changes when the name does, fading from the old one to the new.
 */
export class ModelAnimator {
  private readonly mixer: THREE.AnimationMixer;
  private wanted: string | undefined;
  private action: THREE.AnimationAction | undefined;

  constructor(
    root: THREE.Object3D,
    private readonly clips: THREE.AnimationClip[],
  ) {
    this.mixer = new THREE.AnimationMixer(root);
  }

  get names(): string[] {
    return this.clips.map((c) => c.name);
  }

  /** The clip playing now, or undefined when the model is at rest. */
  get playing(): string | undefined {
    return this.action?.getClip().name;
  }

  /** Play a clip by name. An empty or unknown name stops, leaving the model as it was modelled. */
  play(name: string | undefined): void {
    if (name === this.wanted) return;
    this.wanted = name;
    const clip = name ? this.clips.find((c) => c.name === name) : undefined;
    if (clip === this.action?.getClip()) return;
    const old = this.action;
    this.action = clip ? this.mixer.clipAction(clip) : undefined;
    if (this.action) {
      this.action.reset().play();
      if (old) this.action.crossFadeFrom(old, FADE, false);
    } else old?.fadeOut(FADE);
  }

  update(dt: number): void {
    this.mixer.update(dt);
  }
}
