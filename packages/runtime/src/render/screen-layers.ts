import type { Container, Renderer } from 'pixi.js';
import type { IsoConfig } from '../iso/math';

/**
 * A layer drawn over the finished world picture (darkness and light, weather, a colour grade...). The renderer knows nothing about
 * what a layer shows: it hands each one the frame (the renderer, where the world sits on screen) and the data the game
 * keeps for it, and the layer draws or hides itself. Plugins add them (`api.screenLayer`).
 */
export interface ScreenLayerFrame {
  renderer: Renderer;
  iso: IsoConfig;
  /** Where the world sits on screen: the position of the world container and its zoom. */
  view: { x: number; y: number; zoom: number };
  width: number;
  height: number;
  /** What the game keeps for this layer this tick (`runtime.plugin[id]`); it may be anything the plugin put there. */
  data: unknown;
}

export interface ScreenLayer {
  /** What it puts on the stage, bottom first. */
  objects: Container[];
  update(frame: ScreenLayerFrame): void;
  /** Nothing to draw this frame (the game keeps no data for it). */
  hide(): void;
  /** A few words about what it drew, for the profiler line ("3 lights"). */
  stat?(): string;
  destroy?(): void;
  /**
   * Bend the view of the whole world this frame (asked after update): a screen-space matrix [a, b, c, d, tx, ty] applied
   * on top of the camera, and how opaque the world is. For tilts, turns and transitions that move the real scene rather
   * than a picture of it. Null (or no such method) leaves the world as the camera puts it. The first layer that bends wins.
   */
  worldView?(): { matrix: [number, number, number, number, number, number]; alpha?: number } | null;
}

export interface ScreenLayerFactory {
  id: string;
  create(): ScreenLayer;
  /** Draw under the world instead of over it (a battle-map picture the tiles and objects stand on). */
  under?: boolean;
}
