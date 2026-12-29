import { z } from 'zod';
import '../project/schema'; // sets up Zod before the schemas below are built
import { VariableValueSchema } from '../project/schema';
import type { VariableValue } from '../project/schema';
import type { Simulation } from '../core/simulation';
import type { Entity } from '../scene/world';
import { C, type TransformIso } from '../scene/components';
import { DIRT3D, makeDirt3D, type Dirt3D } from '../render3d/dirt3d';
import { sampleWorldGroundY } from '../render3d/physics3d';
import type { TileMap } from '../tilemap/tilemap';
import { C3D, LEVEL_HEIGHT_3D, makeTransform3D, type Body3D, type Mesh3D, type Terrain3D, type Transform3D } from '../render3d/types';
import { applyTableEdits } from '../data/tables';
import { GRAVITY_DIRS } from '../physics/gravity';

/**
 * Save games: what to keep (flags and inventory, where the player is, the last checkpoint, and the state of
 * objects tagged "persistent"), a versioned format with migrations, several slots plus an autosave, and
 * recovery from damaged files (the previous save is kept as a backup).
 */

export const CURRENT_SAVE_VERSION = 1;

const GravitySchema = z.enum(GRAVITY_DIRS as unknown as [string, ...string[]]);
/** Where a 3D player is and which way they face (a 3D controller works from this, not from the isometric position). */
const Pose3DSchema = z.object({ x: z.number(), y: z.number(), z: z.number(), rx: z.number(), ry: z.number(), rz: z.number() });
const CheckpointSchema = z.object({ scene: z.string(), x: z.number(), y: z.number(), h: z.number(), name: z.string() });

export const SaveSchema = z.object({
  saveVersion: z.number().int().min(1),
  /** ISO time the host stamped on it. */
  savedAt: z.string().default(''),
  /** Short text shown in the slot list ("Hub, 12 min"). */
  label: z.string().default(''),
  scene: z.string().default(''),
  vars: z.record(z.string(), VariableValueSchema).default({}),
  checkpoint: CheckpointSchema.nullable().default(null),
  difficulty: z.enum(['easy', 'normal', 'hard']).default('normal'),
  playSeconds: z.number().min(0).default(0),
  /** Which way gravity pulls now, when that is not the way the scene says (a game saved on a wall). */
  gravity: GravitySchema.optional(),
  player: z.object({ x: z.number(), y: z.number(), h: z.number(), facing: z.number().default(2), hp: z.number().nullable().default(null), /** The player's own gravity, when it has one. */ gdir: GravitySchema.optional(), t3: Pose3DSchema.optional(), /** How dirty the player is (see render3d/dirt3d.ts), when it collects dirt. */ dirt: z.number().min(0).max(1).optional(), /** What the player wears (see render3d/garment.ts), when they wear or wore something. */ outfit: z.array(z.string()).optional() }).nullable().default(null),
  /** Objects tagged "persistent": their saved parts, by scene id. */
  objects: z.array(z.object({ id: z.string(), components: z.record(z.string(), z.unknown()) })).default([]),
  /** Persistent objects that no longer exist (a picked-up coin, a broken pot). */
  gone: z.array(z.string()).default([]),
  /** Rows of data tables the game changed (an inventory, a deck), by table name. */
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).default({}),
  /** Cells whose blocks the game placed or broke while it ran, as they are now. */
  blocks: z.array(z.object({ x: z.number().int().min(0), y: z.number().int().min(0), floor: z.number().int().min(0), blocks: z.array(z.object({ z: z.number().int().min(0).max(254), tile: z.number().int().min(1), faces: z.record(z.string(), z.number()).optional(), shape: z.enum(['cube', 'stairs', 'ramp']).optional(), rot: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(), solid: z.boolean().optional() })) })).default([]),
  /** How many block edits the game had made (the limit counts them). */
  blockEdits: z.number().int().min(0).default(0),
});
export type SaveData = z.infer<typeof SaveSchema>;

export const PERSISTENT_TAG = 'persistent';

/** Parts of an object that never go in a save (they are rebuilt, or too big and boring). */
const SKIP = new Set(['label', 'animator', 'meta']);

function sceneIdOf(e: { get<T>(c: string): T | undefined }): string | undefined {
  return e.get<{ sceneId: string }>('meta')?.sceneId;
}

/** Everything worth keeping from a running game. `stamp` and `label` come from the host (the simulation has no clock). */
export function serializeGame(sim: Simulation, meta: { stamp: string; label?: string; playSeconds?: number } = { stamp: '' }): SaveData {
  const r = sim.runtime;
  const playerEntity = sim.world.withTag('player')[0];
  const t = playerEntity?.get<TransformIso>(C.Transform);
  const hp = playerEntity?.get<{ hp: number }>('state:health')?.hp ?? null;
  const gdir = playerEntity?.get<{ gdir?: string }>(C.Body)?.gdir;
  const t3 = playerEntity?.get<Transform3D>(C3D.Transform3D);
  const dirt = playerEntity?.get<Dirt3D>(DIRT3D)?.amount;
  const outfit = playerEntity?.get<Mesh3D>(C3D.Mesh3D)?.outfit;
  const authored = (r.scratch.get('sceneGravity') as string | undefined) ?? '-z';
  const objects: SaveData['objects'] = [];
  const present = new Set<string>();
  for (const e of sim.world.withTag(PERSISTENT_TAG)) {
    const id = sceneIdOf(e);
    if (!id) continue;
    present.add(id);
    const comps: Record<string, unknown> = {};
    for (const [k, v] of e.components) {
      if (SKIP.has(k)) continue;
      try {
        comps[k] = JSON.parse(JSON.stringify(v));
      } catch {
        /* not plain data: leave it out */
      }
    }
    objects.push({ id, components: comps });
  }
  const gone = [...r.ids.keys()].filter((id) => {
    const live = r.ids.get(id);
    return live !== undefined && !present.has(id) && sim.world.get(live) === undefined;
  });
  // only objects that were persistent when the scene loaded count as gone
  const persistentOnLoad = new Set(r.persistentIds ?? []);
  return SaveSchema.parse({
    saveVersion: CURRENT_SAVE_VERSION,
    savedAt: meta.stamp,
    label: meta.label ?? '',
    scene: r.scene,
    vars: JSON.parse(JSON.stringify(r.vars)),
    checkpoint: r.checkpoint,
    difficulty: r.difficulty,
    playSeconds: meta.playSeconds ?? 0,
    ...(r.gravity !== authored ? { gravity: r.gravity } : {}),
    player: t ? { x: t.x, y: t.y, h: t.h, facing: t.facing, hp, ...(gdir ? { gdir } : {}), ...(t3 ? { t3: { x: t3.x, y: t3.y, z: t3.z, rx: t3.rx, ry: t3.ry, rz: t3.rz } } : {}), ...(dirt !== undefined ? { dirt } : {}), ...(outfit ? { outfit: [...outfit] } : {}) } : null,
    objects,
    gone: gone.filter((id) => persistentOnLoad.has(id)),
    tables: JSON.parse(JSON.stringify(r.tableEdits)),
    blocks: sim.map ? sim.map.stacksToJSON().filter((s) => r.editedCells.has(s.y * sim.map!.width + s.x)) : [],
    blockEdits: r.blockEdits,
  });
}

/**
 * Put a save into a game whose scene (`save.scene`) has just been loaded: flags and inventory, the last
 * checkpoint, the player, and persistent objects (their saved state, or gone if they were gone).
 */
export function applySave(sim: Simulation, save: SaveData): void {
  const r = sim.runtime;
  r.vars = { ...r.vars, ...save.vars };
  r.checkpoint = save.checkpoint;
  r.difficulty = save.difficulty;
  if (save.gravity) r.gravity = save.gravity as typeof r.gravity;
  r.tableEdits = structuredClone(save.tables) as typeof r.tableEdits;
  applyTableEdits(sim.assets.tables, r.tableEdits);
  if (sim.map && save.blocks.length > 0) {
    sim.map.stacksFromJSON(save.blocks as never);
    for (const s of save.blocks) r.editedCells.add(s.y * sim.map.width + s.x);
    r.blockEdits = save.blockEdits;
    const dirty = (r.scratch.get('dirtyCells') as { x: number; y: number }[] | undefined) ?? [];
    for (const s of save.blocks) dirty.push({ x: s.x, y: s.y });
    r.scratch.set('dirtyCells', dirty);
  }
  for (const id of save.gone) {
    const live = r.ids.get(id);
    if (live !== undefined) sim.world.destroy(live);
  }
  for (const o of save.objects) {
    const live = r.ids.get(o.id);
    const e = live !== undefined ? sim.world.get(live) : undefined;
    if (!e) continue;
    for (const [k, v] of Object.entries(o.components)) e.set(k, v);
  }
  const p = sim.world.withTag('player')[0];
  if (p && save.player) {
    const t = p.get<TransformIso>(C.Transform);
    if (t) {
      t.x = save.player.x;
      t.y = save.player.y;
      t.h = save.player.h;
      t.facing = save.player.facing;
    }
    restorePose3D(p, save.player);
    // a save with nothing about dirt (the player had none, or it is older than dirt) is as dirty as the scene starts them
    const d = p.get<Dirt3D>(DIRT3D);
    if (d) d.amount = save.player.dirt ?? (r.scratch.get('authoredDirt') as number | undefined) ?? 0;
    else if (save.player.dirt !== undefined) p.set(DIRT3D, makeDirt3D({ amount: save.player.dirt }));
    // a save with nothing about clothes leaves on what the scene starts them in
    const mesh = p.get<Mesh3D>(C3D.Mesh3D);
    if (mesh && save.player.outfit) mesh.outfit = [...save.player.outfit];
    const b = p.get<{ vx: number; vy: number; vz: number; state: string; peakZ: number }>(C.Body);
    if (b) {
      b.vx = b.vy = b.vz = 0;
      b.state = 'ground';
      b.peakZ = save.player.h;
      if (save.player.gdir) (b as { gdir?: string }).gdir = save.player.gdir;
    }
    const hs = p.get<{ hp: number; dead: boolean; iframes: number }>('state:health');
    if (hs && save.player.hp !== null) {
      hs.hp = save.player.hp;
      hs.dead = false;
      hs.iframes = 0;
    } else if (save.player.hp !== null && sim.compat.loadRestoresHealth) {
      // the player has no health yet (it is made on the first tick): whatever gives them health asks for this when it does
      r.scratch.set('restore:player-hp', save.player.hp);
    }
  }
}

/**
 * A 3D player: the saved pose, or for a save made before it was kept, the isometric position turned into one.
 * The controllers' fall speed starts again from nothing.
 */
function restorePose3D(e: Entity, saved: NonNullable<SaveData['player']>): void {
  let t3 = e.get<Transform3D>(C3D.Transform3D);
  if (!t3) {
    if (!saved.t3) return;
    t3 = makeTransform3D();
    e.set(C3D.Transform3D, t3);
  }
  // (a child of another object has a position relative to it, which the isometric one cannot give)
  if (saved.t3) Object.assign(t3, saved.t3);
  else if (!t3.parent) Object.assign(t3, { x: saved.x, y: saved.h * LEVEL_HEIGHT_3D, z: saved.y });
  stopFalling(e);
}

/**
 * After a game has moved an object on the map (arriving through a door, a spawn, a checkpoint), stand its 3D
 * position there too, on the ground of this scene (or at `h` levels, when that is higher than the ground).
 */
export function settleIn3D(e: Entity, map: TileMap | null | undefined, terrain: Terrain3D | null | undefined, h?: number): void {
  const t = e.get<TransformIso>(C.Transform);
  const t3 = e.get<Transform3D>(C3D.Transform3D);
  if (!t || !t3 || t3.parent) return;
  const ground = sampleWorldGroundY(t.x, t.y, map, terrain, h === undefined ? 0 : h * LEVEL_HEIGHT_3D);
  Object.assign(t3, { x: t.x, y: ground, z: t.y });
  t.h = ground / LEVEL_HEIGHT_3D;
  stopFalling(e);
}

function stopFalling(e: Entity): void {
  const body = e.get<Body3D>(C3D.Body3D);
  if (body) body.vx = body.vy = body.vz = body.wx = body.wy = body.wz = 0;
  for (const [key, state] of e.components) if (key.startsWith('state:') && typeof (state as { vy?: unknown }).vy === 'number') (state as { vy: number }).vy = 0;
}

// ---------- the file format ----------

export class SaveError extends Error {}

/** Bring an older save up to the current format. Throws SaveError (in plain English) when it cannot. */
export function migrateSave(raw: unknown): SaveData {
  if (typeof raw !== 'object' || raw === null) throw new SaveError('The save file is not a save game.');
  const version = (raw as { saveVersion?: unknown }).saveVersion;
  if (typeof version !== 'number') throw new SaveError('The save file is missing its version, so it cannot be read.');
  if (version > CURRENT_SAVE_VERSION) throw new SaveError(`This save was made by a newer version of the game (save format ${version}); this one understands up to ${CURRENT_SAVE_VERSION}.`);
  // older versions would be upgraded here, one step at a time
  const parsed = SaveSchema.safeParse(raw);
  if (!parsed.success) throw new SaveError(`The save file is damaged: ${parsed.error.issues[0]?.message ?? 'unknown problem'}.`);
  return parsed.data;
}

export function parseSave(text: string): SaveData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SaveError('The save file is damaged: it is not readable text any more.');
  }
  return migrateSave(raw);
}

/** Where saves are kept (the editor uses the project folder; an exported game uses the player's app data). */
export interface SaveStorage {
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  remove(path: string): Promise<void>;
}

export interface SlotInfo {
  slot: string;
  exists: boolean;
  /** The file is damaged and there is no usable backup. */
  damaged: boolean;
  label: string;
  savedAt: string;
  scene: string;
}

export const SLOT_NAMES = ['autosave', 'slot1', 'slot2', 'slot3'] as const;

const KeptSchema = z.object({ keptVersion: z.number().int().min(1), kept: z.record(z.string(), VariableValueSchema) });

export class SaveManager {
  constructor(
    private readonly storage: SaveStorage,
    private readonly dir: string,
    private readonly join: (dir: string, name: string) => string = (d, n) => `${d.replace(/[\\/]+$/, '')}/${n}`,
  ) {}

  private file(slot: string, backup = false): string {
    return this.join(this.dir, `${slot}.save.json${backup ? '.bak' : ''}`);
  }

  /** Write a slot, keeping the previous save as its backup. */
  async write(slot: string, data: SaveData): Promise<void> {
    const text = JSON.stringify(data, null, 1) + '\n';
    if (await this.storage.exists(this.file(slot))) {
      try {
        const old = await this.storage.read(this.file(slot));
        parseSave(old); // never let a damaged file replace a good backup
        await this.storage.write(this.file(slot, true), old);
      } catch {
        /* the old file was unreadable: keep whatever backup there was */
      }
    }
    await this.storage.write(this.file(slot), text);
  }

  /** Read a slot. A damaged file falls back to its backup (`recovered` is true then). Throws SaveError when nothing works. */
  async read(slot: string): Promise<{ data: SaveData; recovered: boolean }> {
    if (!(await this.storage.exists(this.file(slot)))) throw new SaveError('There is no save in that slot.');
    try {
      return { data: parseSave(await this.storage.read(this.file(slot))), recovered: false };
    } catch (first) {
      if (await this.storage.exists(this.file(slot, true))) {
        try {
          return { data: parseSave(await this.storage.read(this.file(slot, true))), recovered: true };
        } catch {
          /* fall through to the original problem */
        }
      }
      throw first instanceof SaveError ? first : new SaveError('The save file could not be read.');
    }
  }

  /** What the game remembers from one play to the next (`runtime.kept`). Nothing yet, or nothing readable, is an empty list. */
  async readKept(): Promise<Record<string, VariableValue>> {
    for (const backup of [false, true]) {
      try {
        if (!(await this.storage.exists(this.file('kept', backup)))) continue;
        const r = KeptSchema.safeParse(JSON.parse(await this.storage.read(this.file('kept', backup))));
        if (r.success) return r.data.kept;
      } catch {
        /* damaged: try the backup */
      }
    }
    return {};
  }

  /** Write it down, keeping the last good one as a backup. */
  async writeKept(kept: Record<string, VariableValue>): Promise<void> {
    const file = this.file('kept');
    if (await this.storage.exists(file)) {
      const old = await this.storage.read(file).catch(() => '');
      let good = false;
      try {
        good = KeptSchema.safeParse(JSON.parse(old)).success;
      } catch {
        /* a damaged file never replaces a good backup */
      }
      if (good) await this.storage.write(this.file('kept', true), old);
    }
    await this.storage.write(file, JSON.stringify({ keptVersion: 1, kept }, null, 1) + '\n');
  }

  async remove(slot: string): Promise<void> {
    for (const backup of [false, true]) if (await this.storage.exists(this.file(slot, backup))) await this.storage.remove(this.file(slot, backup));
  }

  async list(): Promise<SlotInfo[]> {
    const out: SlotInfo[] = [];
    for (const slot of SLOT_NAMES) {
      if (!(await this.storage.exists(this.file(slot)))) {
        out.push({ slot, exists: false, damaged: false, label: '', savedAt: '', scene: '' });
        continue;
      }
      try {
        const { data } = await this.read(slot);
        out.push({ slot, exists: true, damaged: false, label: data.label, savedAt: data.savedAt, scene: data.scene });
      } catch {
        out.push({ slot, exists: true, damaged: true, label: '', savedAt: '', scene: '' });
      }
    }
    return out;
  }
}
