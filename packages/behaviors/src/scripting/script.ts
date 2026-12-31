import {
  C,
  C3D,
  ANIMATOR,
  makeAnimator,
  makeMaterial3D,
  type Animator,
  emitFx,
  addImpact,
  openScreen,
  closeScreen,
  projectEntity,
  DIRT3D,
  makeDirt3D,
  type Dirt3D,
  applyImpulse3D,
  applyImpulseAtPoint3D,
  applyTorqueImpulse3D,
  attachVehicle3D,
  configureVehicle3D,
  resetVehicle3D,
  setVehicleInput3D,
  vehicleState3D,
  camera3dState,
  facingOfGridDir,
  findPath,
  isGravityDir,
  makeTransform3D,
  makeBody3D,
  makeCollider3D,
  moveAndSlide3D,
  garmentFile,
  mocapHub,
  nav3dHub,
  entitiesInTrigger3D,
  raycast3D,
  sceneLook3d,
  spatialAudio3d,
  teleportBody,
  wearing,
  without,
  type Body,
  type Body3D,
  type Collider3D,
  type Entity,
  type Face3D,
  type Mesh3D,
  type MocapGestureName,
  type SimContext,
  type Sprite,
  type Transform3D,
  type TransformIso,
  type VariableValue,
} from '@tilewright/runtime';
import { actionDef, conditionDef, resolveRef } from '../events/sheet';
import { defineBehavior, getBehavior, behaviorList, stateOf, undefineBehavior, type BehaviorDef, type FieldSpec, type Phase, type SignalSpec } from '../framework';
import { blockAtCell, breakBlock, placeBlock } from '../builtins/blocks';
import { newNav, steerTo, type NavState } from '../nav';
import { input as signalInput, output as signalOutput, setOutput } from '../signals';
import { spawnPrefabAt } from '../builtins/world';
import { host } from '../plugins/host';
import { layerNamed } from '../plugins/layers';
import type { ScriptDef, ScriptEntity, ScriptGame, ScriptSettingSpec, ScriptValue } from './api';

/** Where a script's messages and breakpoint hits go (the editor's Console and debugger, or a game's log). */
export interface ScriptHooks {
  log(kind: 'log' | 'warn' | 'error', text: string): void;
  /** A line with a breakpoint was reached. */
  onBreak?(hit: { script: string; file: string; line: number; me: ScriptEntity; game: ScriptGame }): void;
  /** Turn a line number in the running (transpiled) code into the line in the author's source. */
  mapLine?(file: string, line: number): number;
}

export const SCRIPT_PREFIX = 'script_';

export function scriptId(name: string): string {
  return SCRIPT_PREFIX + name.replace(/[^A-Za-z0-9_]/g, '_');
}

function specOf(v: ScriptValue | ScriptSettingSpec): ScriptSettingSpec {
  return typeof v === 'object' && v !== null ? v : { value: v };
}

const titleOf = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** The Inspector's view of a script's settings. */
export function settingFields(settings: ScriptDef['settings']): { fields: FieldSpec[]; defaults: Record<string, ScriptValue> } {
  const fields: FieldSpec[] = [];
  const defaults: Record<string, ScriptValue> = {};
  for (const [key, raw] of Object.entries(settings ?? {})) {
    const s = specOf(raw);
    defaults[key] = s.value;
    const base = { key, label: s.label ?? titleOf(key), help: s.help };
    if (s.options && s.options.length > 0) fields.push({ ...base, type: 'select', options: s.options.map((o) => ({ value: o, label: o })) });
    else if (typeof s.value === 'number') fields.push({ ...base, type: 'number', min: s.min, max: s.max, step: s.step ?? (Number.isInteger(s.value) ? 1 : 0.1) });
    else if (typeof s.value === 'boolean') fields.push({ ...base, type: 'boolean' });
    else fields.push({ ...base, type: 'text' });
  }
  return { fields, defaults };
}

// ---------- the object, as a script sees it ----------

class EntityView implements ScriptEntity {
  constructor(
    readonly entity: Entity,
    private readonly ctx: SimContext,
    private readonly behaviourId: string,
    private readonly settingsObj: Record<string, unknown>,
    private readonly stateObj: Record<string, unknown>,
  ) {}

  get id(): number {
    return this.entity.id;
  }
  get name(): string {
    return this.entity.name;
  }
  set name(v: string) {
    this.entity.name = v;
  }
  get tags(): Set<string> {
    return this.entity.tags;
  }
  get alive(): boolean {
    return this.entity.alive;
  }
  private get t(): TransformIso {
    return this.entity.require<TransformIso>(C.Transform);
  }
  get x(): number {
    return this.t.x;
  }
  set x(v: number) {
    this.t.x = v;
  }
  get y(): number {
    return this.t.y;
  }
  set y(v: number) {
    this.t.y = v;
  }
  get h(): number {
    return this.t.h;
  }
  set h(v: number) {
    this.t.h = v;
  }
  get facing(): number {
    return this.t.facing;
  }
  set facing(v: number) {
    this.t.facing = ((Math.round(v) % 8) + 8) % 8;
  }
  private get sprite(): Sprite | undefined {
    return this.entity.get<Sprite>(C.Sprite);
  }
  get visible(): boolean {
    return this.sprite?.visible ?? false;
  }
  set visible(v: boolean) {
    if (this.sprite) this.sprite.visible = v;
  }
  get alpha(): number {
    return this.sprite?.alpha ?? 1;
  }
  set alpha(v: number) {
    if (this.sprite) this.sprite.alpha = v;
  }
  get color(): number {
    return this.sprite?.color ?? 0;
  }
  set color(v: number) {
    if (this.sprite) this.sprite.color = v;
  }
  get settings(): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.settingsObj;
  }
  get state(): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.stateObj;
  }
  hasTag(tag: string): boolean {
    return this.entity.tags.has(tag);
  }
  get<T = unknown>(component: string): T | undefined {
    return this.entity.get<T>(component);
  }
  set(component: string, data: unknown): void {
    this.entity.set(component, data);
  }
  destroy(): void {
    this.ctx.world.destroy(this.entity);
  }
  moveTo(x: number, y: number, h?: number): void {
    teleportBody(this.ctx, this.entity, x, y, h);
  }
  walkTo(x: number, y: number, speed: number): boolean {
    const nav = (this.stateObj.__nav ??= newNav()) as NavState;
    return steerTo(this.ctx, this.entity, { x, y }, speed, nav, 0.15) === 'arrived';
  }
  distanceTo(target: ScriptEntity | { x: number; y: number }): number {
    return Math.hypot(target.x - this.x, target.y - this.y);
  }
  lookAt(target: ScriptEntity | { x: number; y: number }): void {
    this.t.facing = facingOfGridDir(target.x - this.x, target.y - this.y);
  }
  get gravity(): string {
    const b = this.entity.get<Body>(C.Body);
    return b?.g ?? b?.gdir ?? this.ctx.runtime.gravity;
  }
  set gravity(dir: string) {
    const b = this.entity.get<Body>(C.Body);
    // (said as a problem, like the event rows that turn gravity: the Problems panel and the console show it)
    const say = (text: string): void => void this.ctx.events.emit('problem', { text });
    if (!isGravityDir(dir)) {
      say(`A script set gravity to "${dir}", which does nothing: use one of -z, +z, -x, +x, -y, +y.`);
      return;
    }
    if (!b) {
      say(`A script set gravity for "${this.entity.name}", which has no Body for it to pull.`);
      return;
    }
    b.gdir = dir; // (kept either way, so reading it back gives what was set)
    if (!this.ctx.compat.blockPhysics) say('A script set gravity, which does nothing here: this project plays with the older physics, where gravity only points down. Turn on "Bodies collide with every block" in Project settings -> Compatibility to use gravity in other directions.');
  }
  input(name: string): boolean {
    return signalInput(this.entity, name);
  }
  output(name: string, on: boolean): void {
    setOutput(this.entity, name, on);
  }
  isOutputOn(name: string): boolean {
    return signalOutput(this.entity, name);
  }
  private ensureT3(): Transform3D {
    let t3 = this.entity.get<Transform3D>(C3D.Transform3D);
    if (!t3) {
      t3 = makeTransform3D({ x: this.t.x, y: this.t.h, z: this.t.y });
      this.entity.set(C3D.Transform3D, t3);
    }
    return t3;
  }
  get rx(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.rx ?? 0;
  }
  set rx(v: number) {
    this.ensureT3().rx = v;
  }
  get ry(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.ry ?? 0;
  }
  set ry(v: number) {
    this.ensureT3().ry = v;
  }
  get rz(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.rz ?? 0;
  }
  set rz(v: number) {
    this.ensureT3().rz = v;
  }
  get sx(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.sx ?? 1;
  }
  set sx(v: number) {
    this.ensureT3().sx = v;
  }
  get sy(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.sy ?? 1;
  }
  set sy(v: number) {
    this.ensureT3().sy = v;
  }
  get sz(): number {
    return this.entity.get<Transform3D>(C3D.Transform3D)?.sz ?? 1;
  }
  set sz(v: number) {
    this.ensureT3().sz = v;
  }
  setSprite(asset: string, clip?: string): boolean {
    if (!this.sprite) return false;
    this.sprite.asset = asset;
    const current = this.entity.get<Animator>(ANIMATOR);
    if (clip !== undefined && (current?.clip !== clip || current.asset !== asset || current.controller)) {
      this.entity.set(ANIMATOR, makeAnimator({ asset, clip, follow: true }));
    } else if (current && current.asset !== asset) {
      current.asset = asset;
      current.time = current.frame = current.pos = 0;
      current.done = false;
    }
    return true;
  }
  mesh3d(changes: Parameters<ScriptEntity['mesh3d']>[0]): boolean {
    const mesh = this.entity.get<Mesh3D>(C3D.Mesh3D);
    if (!mesh) return false;
    const { material, ...properties } = changes;
    Object.assign(mesh, properties);
    if (material) Object.assign(mesh.material ??= makeMaterial3D(), material);
    return true;
  }
  setColor3d(hex: number): void {
    this.mesh3d({ material: { color: hex } });
  }
  animate(clip: string): void {
    const m = this.entity.get<Mesh3D>(C3D.Mesh3D);
    if (m) m.modelClip = clip || undefined;
  }
  face(weights: Record<string, number>): void {
    const now = this.entity.get<Face3D>(C3D.Face3D);
    this.entity.set(C3D.Face3D, { ...now, weights: { ...now?.weights, ...weights } });
  }
  wear(garment: string): void {
    const m = this.entity.get<Mesh3D>(C3D.Mesh3D);
    if (m) m.outfit = wearing(m.outfit, garmentFile(garment));
  }
  takeOff(what: string): void {
    const m = this.entity.get<Mesh3D>(C3D.Mesh3D);
    if (m) m.outfit = without(m.outfit, String(what));
  }
  get outfit(): string[] {
    return [...(this.entity.get<Mesh3D>(C3D.Mesh3D)?.outfit ?? [])];
  }
  set outfit(list: string[]) {
    const m = this.entity.get<Mesh3D>(C3D.Mesh3D);
    if (m && Array.isArray(list)) m.outfit = list.map(garmentFile);
  }
  get dirt(): number {
    return this.entity.get<Dirt3D>(DIRT3D)?.amount ?? 0;
  }
  set dirt(v: number) {
    if (!Number.isFinite(v)) return;
    const amount = Math.min(1, Math.max(0, v));
    const d = this.entity.get<Dirt3D>(DIRT3D);
    if (d) d.amount = amount;
    else this.entity.set(DIRT3D, makeDirt3D({ amount }));
  }
  /** Used for errors: which script this is. */
  get script(): string {
    return this.behaviourId;
  }
}

// ---------- the game, as a script sees it ----------

class GameView implements ScriptGame {
  private readonly views = new Map<Entity, EntityView>();

  constructor(
    private readonly ctx: SimContext,
    private readonly current: Entity,
    private readonly hooks: ScriptHooks,
  ) {}

  /** A script-side object for any entity (the same object each time within one update). */
  view(e: Entity): ScriptEntity {
    let v = this.views.get(e);
    if (!v) {
      v = new EntityView(e, this.ctx, '', {}, stateOf<Record<string, unknown>>(e, 'scriptScratch', () => ({})));
      this.views.set(e, v);
    }
    return v;
  }

  registerView(e: Entity, v: EntityView): void {
    this.views.set(e, v);
  }

  get time(): number {
    return this.ctx.tick * this.ctx.dt;
  }
  get dt(): number {
    return this.ctx.dt;
  }
  get tick(): number {
    return this.ctx.tick;
  }
  get player(): ScriptEntity | undefined {
    const p = this.ctx.world.withTag('player')[0];
    return p ? this.view(p) : undefined;
  }
  get vars(): Record<string, VariableValue> {
    return this.ctx.runtime.vars;
  }
  get kept(): ScriptGame['kept'] {
    return this.ctx.runtime.kept;
  }
  keep(name: string, value: ScriptValue): void {
    if (this.ctx.runtime.kept[name] === value) return;
    this.ctx.runtime.kept[name] = value;
    this.ctx.events.emit('keep', { name });
  }
  get today(): string {
    return this.ctx.runtime.today;
  }
  look3d(changes: Record<string, unknown> | null): void {
    sceneLook3d.set(changes);
  }
  random(): number {
    return this.ctx.rng.next();
  }
  randomInt(min: number, max: number): number {
    return this.ctx.rng.int(min, max);
  }
  find(ref: string, picked?: ScriptEntity): ScriptEntity | undefined {
    return this.findAll(ref, picked)[0];
  }
  findAll(ref: string, picked?: ScriptEntity): ScriptEntity[] {
    return resolveRef(this.ctx, ref, picked ? this.entityOf(picked) : undefined).map((e) => this.view(e));
  }
  spawn(prefab: string, x: number, y: number, h = 0): ScriptEntity | undefined {
    const e = spawnPrefabAt(this.ctx, this.current, prefab, x, y, h, `script${this.ctx.tick}`);
    return e ? this.view(e) : undefined;
  }
  say(text: string): void {
    this.ctx.events.emit('message', { text });
  }
  log(...values: unknown[]): void {
    this.hooks.log('log', values.map((v) => (typeof v === 'string' ? v : safeJson(v))).join(' '));
  }
  private entityOf(t: ScriptEntity): Entity | undefined {
    return this.ctx.world.get(t.id);
  }
  /** Call a method a plugin gives scripts; when no plugin gives it (the plugin is off in this project) the script is told and gets the fallback. */
  private viaPlugin<T>(name: string, args: unknown[], fallback: T): T {
    const def = host.ext.scriptMethods.get(name);
    if (!def) {
      this.hooks.log('warn', `${name}() does nothing here: no plugin that is turned on in this project provides it.`);
      return fallback;
    }
    return def.run(this.ctx, this.current, args) as T;
  }
  damage(target: ScriptEntity, amount: number): boolean {
    return this.viaPlugin('damage', [this.entityOf(target), amount], false);
  }
  heal(target: ScriptEntity, amount: number): void {
    this.viaPlugin('heal', [this.entityOf(target), amount], undefined);
  }
  itemCount(item: string): number {
    return this.viaPlugin('itemCount', [item], 0);
  }
  giveItem(item: string, amount = 1): number {
    return this.viaPlugin('giveItem', [item, amount], 0);
  }
  startDialogue(name: string): boolean {
    return this.viaPlugin('startDialogue', [name], false);
  }
  playCutscene(name: string): boolean {
    return this.viaPlugin('playCutscene', [name], false);
  }
  travel(scene: string, spawn = ''): void {
    if (!this.ctx.runtime.travel) this.ctx.runtime.travel = { scene: scene || this.ctx.runtime.scene, spawn };
  }
  isLit(x: number, y: number): boolean {
    return this.viaPlugin('isLit', [x, y], true);
  }
  findPath(from: { x: number; y: number }, to: { x: number; y: number }): { x: number; y: number }[] | null {
    const map = this.ctx.map;
    return map ? findPath(map, from, to, { maxNodes: 6000 }) : null;
  }
  get input(): ScriptGame['input'] {
    const i = this.ctx.input;
    return { pressed: (a) => i.pressed(a), down: (a) => i.down(a), released: (a) => i.released(a), value: (a) => i.value(a) };
  }
  get gravity(): string {
    return this.ctx.runtime.gravity;
  }
  set gravity(dir: string) {
    if (isGravityDir(dir)) this.ctx.runtime.gravity = dir;
  }
  setBlock(x: number, y: number, z: number, tile: string, shape = 'cube', rot = 0): boolean {
    const r = placeBlock(this.ctx, { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), tile, shape: shape === 'stairs' || shape === 'ramp' ? shape : 'cube', rot: (Math.floor(rot) & 3) as 0 | 1 | 2 | 3 });
    if (!r.ok) this.hooks.log('warn', r.why);
    return r.ok;
  }
  breakBlock(x: number, y: number, z: number): boolean {
    const r = breakBlock(this.ctx, Math.floor(x), Math.floor(y), Math.floor(z));
    if (!r.ok) this.hooks.log('warn', r.why);
    return r.ok;
  }
  layer(name: string): number {
    return layerNamed(name) ?? 0;
  }
  blockAt(x: number, y: number, z: number): { tile: string; shape: string; solid: boolean } | undefined {
    const b = blockAtCell(this.ctx, Math.floor(x), Math.floor(y), Math.floor(z));
    return b ? { tile: b.name, shape: b.shape ?? 'cube', solid: b.solid !== false } : undefined;
  }
  emit(type: string, data: Record<string, unknown> = {}): void {
    this.ctx.events.emit(type, data);
  }
  eventsOf(type: string): Record<string, unknown>[] {
    return this.ctx.events.of(type);
  }
  do(action: string, params: Record<string, unknown> = {}, picked?: ScriptEntity): void {
    const def = actionDef(action);
    if (!def) throw new Error(`There is no event action called "${action}".`);
    const full = { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...params };
    def.run(this.ctx, full, { picked: picked ? this.entityOf(picked) : this.current });
  }
  test(condition: string, params: Record<string, unknown> = {}, picked?: ScriptEntity): boolean {
    const def = conditionDef(condition);
    if (!def) throw new Error(`There is no event condition called "${condition}".`);
    const full = { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...params };
    return def.test(this.ctx, full, { picked: picked ? this.entityOf(picked) : this.current });
  }
  get mocap(): ScriptGame['mocap'] {
    return {
      get active() {
        return mocapHub.isTracking;
      },
      blendshape: (name: string) => mocapHub.getBlendshape(name),
      gesture: (name: string) => mocapHub.isGestureActive(name as MocapGestureName),
      gestureScore: (name: string) => mocapHub.getGestureScore(name as MocapGestureName),
      playClip: (target: ScriptEntity, clipName: string, opts?: { loop?: boolean; speed?: number; fadeDuration?: number }) => mocapHub.playClipOnEntity(target.id, clipName, opts),
      playFaceVoice: (target: ScriptEntity, clipName: string, opts?: { loop?: boolean; speed?: number }) => mocapHub.playFaceVoiceOnEntity(target.id, clipName, opts),
      playLayered: (target: ScriptEntity, opts: { bodyClip?: string; faceClip?: string; bodyLoop?: boolean; faceLoop?: boolean; speed?: number }) => mocapHub.playLayeredOnEntity(target.id, opts),
      isSpeaking: (target: ScriptEntity) => mocapHub.isFaceVoicePlaying(target.id),
      stopClip: (target: ScriptEntity) => mocapHub.stopClipOnEntity(target.id),
      startWebcam: () => {
        void mocapHub.tracker.startWebcam().catch(() => undefined);
      },
      startDemo: () => mocapHub.tracker.startDemoMode(),
      stop: () => mocapHub.tracker.stop(),
    };
  }
  get physics3d(): ScriptGame['physics3d'] {
    const ctx = { world: this.ctx.world, map: this.ctx.map, terrain: this.ctx.runtime.terrain3d, compat: this.ctx.compat };
    return {
      raycast: (origin, direction, opts) => {
        const hit = raycast3D(
          ctx,
          origin,
          direction,
          {
            ...opts,
            excludeEntityId: opts?.exclude?.id,
            includeVisuals: opts?.includeVisuals ?? (!this.ctx.compat.raycast3DCollidersOnly || !!opts?.tag),
          },
        );
        if (!hit) return null;
        return {
          kind: hit.kind,
          distance: hit.distance,
          point: hit.point,
          normal: hit.normal,
          isTrigger: hit.isTrigger,
          surface: hit.surface,
          entity: hit.entity ? this.view(hit.entity) : undefined,
        };
      },
      configureBody: (target, settings) => {
        const entity = this.entityOf(target);
        if (!entity) return false;
        entity.set(C3D.Body3D, makeBody3D({ ...entity.get<Body3D>(C3D.Body3D), ...settings }));
        return true;
      },
      configureCollider: (target, settings) => {
        const entity = this.entityOf(target);
        if (!entity) return false;
        entity.set(C3D.Collider3D, makeCollider3D(structuredClone({ ...entity.get<Collider3D>(C3D.Collider3D), ...settings })));
        return true;
      },
      setJoint: (target, joint) => {
        const entity = this.entityOf(target);
        if (!entity) return false;
        if (joint) entity.set(C3D.Joint3D, structuredClone(joint));
        else entity.remove(C3D.Joint3D);
        return true;
      },
      applyImpulseAtPoint: (target, impulse, point) => {
        const entity = this.entityOf(target);
        return !!entity && applyImpulseAtPoint3D(entity, impulse, point);
      },
      applyTorqueImpulse: (target, impulse) => {
        const entity = this.entityOf(target);
        return !!entity && applyTorqueImpulse3D(entity, impulse);
      },
      moveAndSlide: (target, delta, options) => {
        const entity = this.entityOf(target);
        return entity ? moveAndSlide3D(ctx, entity, delta.x, delta.y, delta.z, options) : null;
      },
      setAngularVelocity: (target, velocity) => {
        const body = this.entityOf(target)?.get<Body3D>(C3D.Body3D);
        if (body) Object.assign(body, { wx: velocity.x, wy: velocity.y, wz: velocity.z });
      },
      applyImpulse: (target, x, y, z) => {
        const ent = this.entityOf(target);
        return ent ? applyImpulse3D(ent, x, y, z) : false;
      },
      setVelocity: (target, x, y, z) => {
        const ent = this.entityOf(target);
        const b = ent?.get<Body3D>(C3D.Body3D);
        if (b) {
          b.vx = x;
          b.vy = y;
          b.vz = z;
        }
      },
      inTrigger: (trigger) => {
        const ids = entitiesInTrigger3D(this.ctx.world, trigger.id);
        const out: ScriptEntity[] = [];
        for (const id of ids) {
          const ent = this.ctx.world.get(id);
          if (ent) out.push(this.view(ent));
        }
        return out;
      },
    };
  }
  get vehicle3d(): ScriptGame['vehicle3d'] {
    const on = <T>(target: ScriptEntity, run: (e: Entity) => T, missing: T): T => {
      const e = this.entityOf(target);
      return e ? run(e) : missing;
    };
    return {
      attach: (target, preset, settings) => on(target, (e) => {
        if (!e.has(C3D.Transform3D)) return false;
        attachVehicle3D(e, preset, settings);
        return true;
      }, false),
      configure: (target, settings) => on(target, (e) => configureVehicle3D(e, settings), false),
      drive: (target, input) => on(target, (e) => setVehicleInput3D(e, input), false),
      state: (target) => on(target, vehicleState3D, null),
      reset: (target) => on(target, resetVehicle3D, false),
    };
  }
  get nav3d(): ScriptGame['nav3d'] {
    return {
      rebuild: () => {
        nav3dHub.build(this.ctx.world, this.ctx.map, this.ctx.runtime.terrain3d);
      },
      findPath: (from, to) => {
        if (!nav3dHub.mesh) nav3dHub.build(this.ctx.world, this.ctx.map, this.ctx.runtime.terrain3d);
        return nav3dHub.findPath(from, to);
      },
    };
  }
  get audio(): ScriptGame['audio'] {
    const { runtime } = this.ctx;
    return {
      play: (name, volume = 1, at) => emitFx(runtime, { kind: 'sound', name, volume, ...(at ? { at: { x: at.x, y: at.y, near: at.near ?? 2, far: at.far ?? 16 } } : {}) }),
      music: (name) => emitFx(runtime, { kind: 'music', name }),
    };
  }
  get camera(): ScriptGame['camera'] {
    const { runtime } = this.ctx;
    return {
      focus: (point) => { runtime.view.cameraTarget = point && { x: point.x, y: point.y }; },
      zoom: (factor) => { if (factor === null || (Number.isFinite(factor) && factor > 0)) runtime.view.cameraZoom = factor; },
      shake: (pixels) => addImpact(runtime, pixels),
    };
  }
  get particles(): ScriptGame['particles'] {
    return {
      burst: (preset, x, y, options) => emitFx(this.ctx.runtime, { kind: 'burst', preset, x, y, h: options?.h ?? 0, color: options?.color, count: options?.count }),
    };
  }
  get ui(): ScriptGame['ui'] {
    const { runtime } = this.ctx;
    return {
      open: (name) => openScreen(this.ctx, name),
      close: (name) => closeScreen(this.ctx, name),
      setText: (id, text) => {
        if (text === null) runtime.scratch.delete('ui.text.' + id);
        else runtime.scratch.set('ui.text.' + id, text);
      },
      mark: (x, y, color, h = 0) => { runtime.view.cells.push({ x, y, color, h }); },
      worldToScreen: (target, height = 0) => {
        const entity = this.entityOf(target);
        return entity ? projectEntity(this.ctx, entity, height) : null;
      },
    };
  }
  get audio3d(): ScriptGame['audio3d'] {
    return {
      playAt: (clip, pos, opts) => {
        void spatialAudio3d.playAt(clip, pos, opts);
      },
      stopAll: () => spatialAudio3d.stopAll(),
    };
  }
  get camera3d(): ScriptGame['camera3d'] {
    return {
      get yaw() {
        return camera3dState.yaw;
      },
      get pitch() {
        return camera3dState.pitch;
      },
      get pos() {
        return { ...camera3dState.pos };
      },
      get forward() {
        return { ...camera3dState.forward };
      },
      get right() {
        return { ...camera3dState.right };
      },
      get pointerLocked() {
        return camera3dState.pointerLocked;
      },
      turn(yaw: number, pitch: number) {
        camera3dState.addMouseLook(-yaw, -pitch, Math.PI / 180);
      },
    };
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

/** A script-side game object for use outside a behaviour (the debugger's watch window, tests). */
export function gameViewOf(ctx: SimContext, current: Entity, hooks: ScriptHooks): ScriptGame & { view(e: Entity): ScriptEntity } {
  return new GameView(ctx, current, hooks);
}

// ---------- turning a script into a behaviour ----------

interface ScriptState {
  started: boolean;
  data: Record<string, unknown>;
  seenEvents: number;
  seenTick: number;
}

/** The script that is running right now, for breakpoints and the debugger. */
export const running: { current: { script: string; file: string; me: ScriptEntity; game: ScriptGame; hooks: ScriptHooks } | null } = { current: null };

/** Make a loaded script a behaviour (so it shows in the Add menu, has Inspector fields, wires, and runs every tick). */
export function registerScript(file: string, def: ScriptDef, hooks: ScriptHooks): BehaviorDef {
  const display = def.name?.trim() || file.replace(/^.*[\\/]/, '').replace(/\.script\.(ts|js)$/, '');
  const id = scriptId(display);
  const { fields, defaults } = settingFields(def.settings);
  const sig = (names: string[] | undefined): SignalSpec[] => (names ?? []).map((n) => ({ name: n, label: titleOf(n) }));
  /** Run one of the script's functions; if it throws, say which script, which line and what. */
  const call = (what: string, fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      const m = /(?:<anonymous>|blob:[^\s)]*|data:[^\s)]*):(\d+):\d+/.exec(err.stack ?? '');
      const raw = m ? Number(m[1]) : 0;
      const line = raw > 0 ? (hooks.mapLine?.(file, raw) ?? raw) : 0;
      throw new Error(`The script "${display}" failed${line > 0 ? ` at line ${line}` : ''} (${what}): ${err.message}`, { cause: e });
    }
  };
  const run = (ctx: SimContext, e: Entity, st: ScriptState, me: EntityView, game: GameView): void => {
    if (!st.started) {
      st.started = true;
      if (def.start) call('start', () => def.start!(me, game));
    }
    if (def.onEvent) {
      if (st.seenTick !== ctx.tick) {
        st.seenTick = ctx.tick;
        st.seenEvents = 0;
      }
      const recent = ctx.events.recent;
      for (; st.seenEvents < recent.length; st.seenEvents++) {
        const ev = recent[st.seenEvents]!;
        if (ev.type !== 'message') call(`onEvent ${ev.type}`, () => def.onEvent!(ev.type, { ...ev }, me, game));
      }
    }
    if (def.update) call('update', () => def.update!(me, game));
    void e;
  };
  return defineBehavior<Record<string, ScriptValue>>({
    id,
    name: display,
    category: 'Scripts',
    description: def.description ?? `A script written in code (${file}).`,
    phase: (def.phase ?? 'control') as Phase,
    defaults,
    fields,
    inputs: sig(def.inputs),
    outputs: sig(def.outputs),
    requires: {},
    summary: () => `Runs the script "${display}".`,
    update(ctx, e, settings) {
      const st = stateOf<ScriptState>(e, id, () => ({ started: false, data: {}, seenEvents: 0, seenTick: -1 }));
      const game = new GameView(ctx, e, hooks);
      const me = new EntityView(e, ctx, id, settings as Record<string, unknown>, st.data);
      game.registerView(e, me);
      const prev = running.current;
      running.current = { script: display, file, me, game, hooks };
      try {
        run(ctx, e, st, me, game);
      } finally {
        running.current = prev;
      }
    },
  });
}
/** Remove every behaviour that came from a script. */
export function clearScripts(): void {
  for (const b of behaviorList()) if (b.id.startsWith(SCRIPT_PREFIX)) undefineBehavior(b.id);
}

export function isScriptBehavior(id: string): boolean {
  return id.startsWith(SCRIPT_PREFIX) && getBehavior(id) !== undefined;
}

export type { Body };
