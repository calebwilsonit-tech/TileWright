/**
 * The Tilewright scripting API, as TypeScript declarations.
 *
 * This file is shown to the code editor (Monaco) so every function has autocompletion and inline help, and the
 * script runtime implements exactly these shapes. Positions are in grid cells (the middle of a cell is x.5);
 * heights are in levels; time is in seconds.
 */

import type { Body3D, Collider3D, Joint3D, Vec3, VehicleInput3D, VehiclePreset3D, VehicleSettings3D, VehicleState3D } from '@tilewright/runtime';

/** A number, true/false, or text. */
export type ScriptValue = number | boolean | string;

/** One setting shown in the Inspector. Use a plain value for the shorthand: `{ speed: 90 }`. */
export interface ScriptSettingSpec {
  /** The starting value. Its type (number, true/false or text) decides what the Inspector shows. */
  value: ScriptValue;
  /** The name shown beside it. */
  label?: string;
  /** Small help text. */
  help?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Turns the setting into a drop-down. */
  options?: string[];
}

/** An object in the scene, as a script sees it. */
export interface ScriptEntity {
  /** Unique number while the game runs. */
  readonly id: number;
  /** The name you gave it in the editor. */
  name: string;
  /** Tags (like "enemy" or "player"). */
  readonly tags: Set<string>;
  /** Still in the game? (False after `destroy()`.) */
  readonly alive: boolean;
  /** Position in cells. Assigning moves it (use `moveTo` to also settle it on the ground). */
  x: number;
  y: number;
  /** Height above the ground floor, in levels. */
  h: number;
  /** Which way it faces: 0 east, 1 south-east, 2 south, 3 south-west, 4 west, 5 north-west, 6 north, 7 north-east. */
  facing: number;
  /** Is it drawn? */
  visible: boolean;
  /** 0 (invisible) to 1 (solid). */
  alpha: number;
  /** Colour as a number like 0xff0000, for shapes without a drawing. */
  color: number;
  /** This script's settings, as set in the Inspector. */
  readonly settings: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Anything this script wants to remember (it lives as long as the object does). */
  state: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  hasTag(tag: string): boolean;
  /** Read a part of the object by name ("sprite", "collider", "health", ...), or undefined. */
  get<T = any>(component: string): T | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Replace a part of the object. */
  set(component: string, data: unknown): void;
  /** Remove the object from the game. */
  destroy(): void;
  /** Put it somewhere (it settles onto the ground there). */
  moveTo(x: number, y: number, h?: number): void;
  /** Walk towards a point using the game's pathfinding (around walls, pits and objects). Returns true when it has arrived. Call it every update. */
  walkTo(x: number, y: number, speed: number): boolean;
  /** Distance in cells to a point or another object. */
  distanceTo(target: ScriptEntity | { x: number; y: number }): number;
  /** Turn to face a point or another object. */
  lookAt(target: ScriptEntity | { x: number; y: number }): void;
  /** Which way gravity pulls it: "-z" (down, the floor), "+z" (up, the ceiling), "-x", "+x", "-y" or "+y" (toward a wall). Assign to give it a gravity of its own. */
  gravity: string;
  /** Is its signal input on? (Signals come from wires.) */
  input(name: string): boolean;
  /** Turn one of its signal outputs on or off (wire it to other objects). */
  output(name: string, on: boolean): void;
  /** Is a signal output of this object on? */
  isOutputOn(name: string): boolean;
  /** 3D Euler rotation in degrees (for 3D scenes). */
  rx: number;
  ry: number;
  rz: number;
  /** 3D scale factors (for 3D scenes). */
  sx: number;
  sy: number;
  sz: number;
  /** Switch sprite art and optionally start a clip. Repeating the same request keeps its playback position. */
  setSprite(asset: string, clip?: string): boolean;
  /** Update an existing mesh, including its PBR material, without replacing unrelated settings. */
  mesh3d(changes: {
    visible?: boolean; w?: number; h?: number; d?: number; modelAsset?: string; modelClip?: string;
    material?: { color?: number; emissive?: number; emissiveIntensity?: number; opacity?: number; roughness?: number; metalness?: number; transparent?: boolean };
  }): boolean;
  /** Change this 3D object's PBR albedo colour (0xRRGGBB). */
  setColor3d(hex: number): void;
  /** Play one of an imported 3D model's animation clips by name ("idle", "walk"), fading across from the last. "" stands still. */
  animate(clip: string): void;
  /** Set face shapes by name, 0 to 1, like { jawOpen: 0.6, mouthSmileLeft: 1 }. Shapes left out keep their value. */
  face(weights: Record<string, number>): void;
  /**
   * Put a garment on this 3D character, by its file: "assets/garments/jacket.garment.json", or just "jacket". It takes the place of what was
   * worn in the same slot (top, legs, outer, feet). It has to be made to fit this character first.
   */
  wear(garment: string): void;
  /** Take a garment off again, by its file, its name, or its slot ("outer"). */
  takeOff(what: string): void;
  /** The garments it wears, as files. Assign a list to change the whole outfit at once; [] takes everything off. Underwear is part of the body and stays. */
  outfit: string[];

  /** How dirty this 3D object is, 0 (clean) to 1 (caked). Shows on models that have a dirt mask. Assigning it gives the object the Dirt part if it has none. */
  dirt: number;
}

/** The game, as a script sees it. */
export interface ScriptGame {
  /** Seconds since the game started. */
  readonly time: number;
  /** Seconds per update (always 1/60). */
  readonly dt: number;
  /** Number of updates since the game started. */
  readonly tick: number;
  /** The player, or undefined. */
  readonly player: ScriptEntity | undefined;
  /** Flags, counters and text of the game (the same variables event rows use). */
  readonly vars: Record<string, ScriptValue>;
  /** What the game remembers from one play to the next, even when the player starts over: records, coins, what was unlocked. Change it with `keep`. */
  readonly kept: Readonly<Record<string, ScriptValue>>;
  /** Remember something from one play to the next. It is written down at once, apart from the saved games. */
  keep(name: string, value: ScriptValue): void;
  /** Today where the player is, like "2026-12-31", for a daily challenge. Empty in the Playbot and in tests. */
  readonly today: string;
  /**
   * Change how the 3D scene looks from now on: `{ exposure: 1, volumetricFog: { density: 0.03 } }`, with the names of the scene's 3D World Environment.
   * Wind moves hair, cloth and foliage. Use windStrength (0 calm to 2), windDirection (0..360 degrees from +X toward +Z),
   * and windTurbulence (0..1) to change it.
   * Each call replaces the last one; null puts the scene back as it was made. For a night, a storm, a new area: not every tick.
   */
  look3d(changes: Record<string, unknown> | null): void;
  /** A random number from 0 up to (not including) 1. The same every run, so replays stay identical. */
  random(): number;
  /** A random whole number from `min` to `max` (both included). */
  randomInt(min: number, max: number): number;
  /** The first object matching a reference: "player", "tag:enemy", "name:Keeper", "id:e3". ("picked" means picked, for code made from event rows.) */
  find(ref: string, picked?: ScriptEntity): ScriptEntity | undefined;
  /** Every object matching a reference. */
  findAll(ref: string, picked?: ScriptEntity): ScriptEntity[];
  /** Create a copy of a prefab. Returns undefined (and reports a problem) if there is no such prefab. */
  spawn(prefab: string, x: number, y: number, h?: number): ScriptEntity | undefined;
  /** Show a message on screen. */
  say(text: string): void;
  /** Write to the editor's Console. */
  log(...values: unknown[]): void;
  /** Hurt an object that has Health. Returns true if it took the damage. */
  damage(target: ScriptEntity, amount: number): boolean;
  /** Heal an object that has Health. */
  heal(target: ScriptEntity, amount: number): void;
  /** How many of an item the player carries. */
  itemCount(item: string): number;
  /** Give the player an item (use a negative number to take some). Returns how many were really added. */
  giveItem(item: string, amount?: number): number;
  /** Start a conversation (a dialogue from the Story panel). */
  startDialogue(name: string): boolean;
  /** Play a cutscene (from the Story panel). */
  playCutscene(name: string): boolean;
  /** Go to another scene, appearing at a named object or a point "x,y". */
  travel(scene: string, spawn?: string): void;
  /** Is a spot lit (inside a light, or in a region that is not dark)? */
  isLit(x: number, y: number): boolean;
  /** Can the player's size walk from one point to another, and how? Returns the cells to walk through, or null. */
  findPath(from: { x: number; y: number }, to: { x: number; y: number }): { x: number; y: number }[] | null;
  /** The player's buttons. Names like "interact", "attack", "move_left" (see the Controls screen). */
  readonly input: {
    pressed(action: string): boolean;
    down(action: string): boolean;
    released(action: string): boolean;
    /** How far it is pressed, 0 to 1: a stick or a trigger can be part of the way, a key is 0 or 1. */
    value(action: string): number;
  };
  /** Which way gravity pulls in the scene: "-z" (down), "+z" (up), "-x", "+x", "-y" or "+y". Assign to turn it for everything that has no gravity of its own. */
  gravity: string;
  /** Put a block in the world (the scene must allow it: Scene -> Blocks while playing). `tile` is a tile's name; `shape` is "cube", "stairs" or "ramp"; `rot` 0 to 3 is the way stairs and ramps rise (north, east, south, west). Returns false (and says why in the Console) if it could not. */
  setBlock(x: number, y: number, z: number, tile: string, shape?: string, rot?: number): boolean;
  /** Take a block out of the world. Returns false (and says why in the Console) if it could not. */
  breakBlock(x: number, y: number, z: number): boolean;
  /** The block at a place, or undefined when there is none. */
  blockAt(x: number, y: number, z: number): { tile: string; shape: string; solid: boolean } | undefined;
  /** The number of a collision layer by its name ("default", "player", "enemy", "prop", "ghost", and the layers plugins added), for a body's or collider's `layer` and `mask`. 0 when there is no such layer. */
  layer(name: string): number;
  /** Announce something that other scripts and event rows can react to ("Something happens in the game"). */
  emit(type: string, data?: Record<string, unknown>): void;
  /** Things of one type that happened during this update (like "damaged", "died", "pickup"). */
  eventsOf(type: string): Record<string, unknown>[];
  /** Do anything an event row can do ("setVariable", "giveItem", "playCutscene"...), by its id. */
  do(action: string, params?: Record<string, unknown>, picked?: ScriptEntity): void;
  /** Check anything an event row can check ("variable", "near", "hasItem"...), by its id. */
  test(condition: string, params?: Record<string, unknown>, picked?: ScriptEntity): boolean;
  /** Real-time AI face + body motion capture API (webcam tracking, blendshapes, gestures, and recorded clips). */
  readonly mocap: {
    readonly active: boolean;
    blendshape(name: string): number;
    gesture(name: string): boolean;
    gestureScore(name: string): number;
    playClip(target: ScriptEntity, clipName: string, opts?: { loop?: boolean; speed?: number; fadeDuration?: number }): boolean;
    /** Play a one-off Face + Voice monologue clip on top of whatever body animation is running! */
    playFaceVoice(target: ScriptEntity, clipName: string, opts?: { loop?: boolean; speed?: number }): boolean;
    /** Play separate Body and Face+Voice clips together on a 3D character. */
    playLayered(target: ScriptEntity, opts: { bodyClip?: string; faceClip?: string; bodyLoop?: boolean; faceLoop?: boolean; speed?: number }): boolean;
    isSpeaking(target: ScriptEntity): boolean;
    stopClip(target: ScriptEntity): void;
    startWebcam(): void;
    startDemo(): void;
    stop(): void;
  };
  /** 3D physics, gameplay raycasting, trigger queries, and rigidbody impulses. */
  readonly physics3d: {
    raycast(
      origin: Vec3,
      direction: Vec3,
      opts?: { maxDistance?: number; exclude?: ScriptEntity; tag?: string; includeTriggers?: boolean; layerMask?: number; includeVisuals?: boolean; ignoreTileMap?: boolean; ignoreTerrain?: boolean },
    ): { kind: 'entity' | 'tilemap' | 'terrain'; distance: number; point: Vec3; normal: Vec3; entity?: ScriptEntity; isTrigger?: boolean; surface?: string } | null;
    configureBody(target: ScriptEntity, settings: Partial<Body3D>): boolean;
    configureCollider(target: ScriptEntity, settings: Partial<Collider3D>): boolean;
    setJoint(target: ScriptEntity, joint: Joint3D | null): boolean;
    applyImpulse(target: ScriptEntity, x: number, y: number, z: number): boolean;
    applyImpulseAtPoint(target: ScriptEntity, impulse: Vec3, worldPoint: Vec3): boolean;
    applyTorqueImpulse(target: ScriptEntity, impulse: Vec3): boolean;
    setVelocity(target: ScriptEntity, x: number, y: number, z: number): void;
    setAngularVelocity(target: ScriptEntity, radiansPerSecond: Vec3): void;
    moveAndSlide(target: ScriptEntity, delta: Vec3, options?: { floorY?: number; stepHeight?: number }): {
      grounded: boolean; hitWall: boolean; hitCeiling: boolean; collidedEntities: number[]; groundY: number;
    } | null;
    inTrigger(trigger: ScriptEntity): ScriptEntity[];
  };
  /** Cars with raycast suspension, tyres, an engine and gears (docs/physics-3d.md). The nose points along the object's +Z. */
  readonly vehicle3d: {
    /** Make an object a vehicle: "rally", "buggy", "kart" or "truck". Sets its body and collider too. */
    attach(target: ScriptEntity, preset: VehiclePreset3D, settings?: VehicleSettings3D): boolean;
    /** Change tuning while the game runs: engine, grip per surface, brakes, anti-roll, or `bindings` for player controls. */
    configure(target: ScriptEntity, settings: VehicleSettings3D): boolean;
    /** The controls, held until you change them. A vehicle with `bindings` is driven by the player, which replaces these. */
    drive(target: ScriptEntity, input: VehicleInput3D): boolean;
    /** Speed (m/s), heading, gear, rpm and each wheel's slip and load, or null before its first update. */
    state(target: ScriptEntity): VehicleState3D | null;
    /** Stand it back on its wheels where it is. */
    reset(target: ScriptEntity): boolean;
  };
  /** 3D multi-level NavMesh pathfinding. */
  readonly nav3d: {
    rebuild(): void;
    findPath(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }): Array<{ x: number; y: number; z: number }>;
  };
  /** Mixer sound names. Omit the position for non-positional playback. */
  readonly audio: {
    play(name: string, volume?: number, at?: { x: number; y: number; near?: number; far?: number }): void;
    music(name: string): void;
  };
  readonly camera: {
    /** Aim at a grid point, or resume following the player with null. */
    focus(point: { x: number; y: number } | null): void;
    /** Zoom factor relative to player settings, or null to restore them. */
    zoom(factor: number | null): void;
    shake(pixels: number): void;
  };
  readonly particles: {
    burst(preset: string, x: number, y: number, options?: { h?: number; color?: number; count?: number }): void;
  };
  readonly ui: {
    open(screen: string): boolean;
    close(screen: string): void;
    /** Override a widget by id for this scene. Pass null to resume its normal binding. */
    setText(id: string, text: string | null): void;
    /** Highlight one ground cell for this frame. */
    mark(x: number, y: number, color: number, h?: number): void;
    /** CSS pixels from the viewport origin, or null when off camera or unavailable. */
    worldToScreen(entity: ScriptEntity, height?: number): { x: number; y: number } | null;
  };
  /** 3D spatial / positional audio engine synced to active 3D camera. */
  readonly audio3d: {
    playAt(clip: string, pos: { x: number; y: number; z: number }, opts?: { volume?: number; pitch?: number; maxDistance?: number }): void;
    stopAll(): void;
  };
  /** Active 3D play camera transform & mouse-look direction. */
  readonly camera3d: {
    readonly yaw: number;
    readonly pitch: number;
    readonly pos: { x: number; y: number; z: number };
    readonly forward: { x: number; y: number; z: number };
    readonly right: { x: number; y: number; z: number };
    readonly pointerLocked: boolean;
    /** Turn a mouse-look camera by this many degrees, as the mouse would (left and up are positive). Use it for looking around with keys or a gamepad. */
    turn(yaw: number, pitch: number): void;
  };
}

/** A script: a behaviour you write in code. Export one with `export default defineScript({ ... })`. */
export interface ScriptDef {
  /** Shown in the Add menu. Defaults to the file's name. */
  name?: string;
  /** One line about what it does. */
  description?: string;
  /** Settings shown in the Inspector. `{ speed: 90 }` is a number setting called "speed" starting at 90. */
  settings?: Record<string, ScriptValue | ScriptSettingSpec>;
  /** Signals this object can receive over wires. */
  inputs?: string[];
  /** Signals this object can send over wires. */
  outputs?: string[];
  /** When in each update it runs: "control" (default, with movement), "source" (makes signals), "actuator" (reacts to them). */
  phase?: 'control' | 'source' | 'actuator';
  /** Runs once, on the first update after the object appears. */
  start?(me: ScriptEntity, game: ScriptGame): void;
  /** Runs every update (60 times a second). */
  update?(me: ScriptEntity, game: ScriptGame): void;
  /** Runs when something happens in the game (an event type like "damaged"), for events anywhere. */
  onEvent?(type: string, data: Record<string, unknown>, me: ScriptEntity, game: ScriptGame): void;
}
