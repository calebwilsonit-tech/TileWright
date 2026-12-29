/**
 * A garment as a project keeps it: a small file (`<name>.garment.json`) that says what it is, and for every body it was made for a model
 * with that body's own skeleton. packages/asset-tools makes them; nothing here needs three.js.
 */

export type GarmentSlot = 'top' | 'legs' | 'outer' | 'feet' | (string & {});

export interface GarmentFit {
  /** The model it was made for. */
  body: string;
  /** The garment on that body; its lighter copies are beside it as `-lod1` and `-lod2`. */
  model: string;
  /** Where that body's joints stand, in millimetres: another copy of the same body has them in the same places. */
  joints: Record<string, [number, number, number]>;
  /** How many lighter copies there are. */
  levels: number;
  /** How thick the sole is, in metres: whoever wears it stands that much higher. */
  lift: number;
  /** The parts of the body that are mostly under it: torso, hips, upperArms, lowerArms, upperLegs, lowerLegs, feet. */
  regions: string[];
}

export interface GarmentData {
  garment: 1;
  name: string;
  /** t-shirt, shirt, trousers, shorts, jacket, boots. */
  kind: string;
  /** What lies over what: the higher number is further out. */
  layer: number;
  /** Two garments of the same slot cannot be worn together. */
  slot: GarmentSlot;
  fits: GarmentFit[];
  /** What it was made from, to make it for one more body. */
  recipe?: Record<string, unknown>;
}

/** The joints that tell one body from another. */
export const GARMENT_JOINTS: readonly string[] = ['hips', 'neck', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'];

export const isGarmentPath = (path: string): boolean => /\.garment\.json$/i.test(path);

/** The file of a garment said by its name: "jacket" is assets/garments/jacket.garment.json. */
export const garmentFile = (garment: string): string => (isGarmentPath(String(garment)) ? String(garment) : `assets/garments/${String(garment)}.garment.json`);

const safe = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 400 && !/^[/\\]|(^|[\\/])\.\.([\\/]|$)|:/.test(v);
const number = (v: unknown, or: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : or);
const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 32) : []);

/** Read a garment file, leaving out whatever is not as it should be. Null: it is no garment. */
export function readGarment(raw: unknown): GarmentData | null {
  const g = raw as Partial<GarmentData> | null;
  if (!g || typeof g !== 'object' || g.garment !== 1 || typeof g.name !== 'string' || !Array.isArray(g.fits)) return null;
  const fits: GarmentFit[] = [];
  for (const f of g.fits as (Partial<GarmentFit> | null)[]) {
    if (!f || !safe(f.body) || !safe(f.model) || !/\.glb$/i.test(f.model)) continue;
    const joints: GarmentFit['joints'] = {};
    for (const [k, v] of Object.entries(f.joints ?? {})) if (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x))) joints[k] = [v[0], v[1], v[2]];
    fits.push({ body: f.body, model: f.model, joints, levels: Math.round(number(f.levels, 0, 2)), lift: number(f.lift, 0, 0.3), regions: words(f.regions) });
  }
  return { garment: 1, name: g.name, kind: typeof g.kind === 'string' ? g.kind : 'garment', layer: number(g.layer, 30, 1000), slot: typeof g.slot === 'string' && g.slot ? g.slot : 'top', fits, recipe: g.recipe };
}

/** The fit for a body: the one made for this very file, or for one whose joints stand in the same places (another version of it). */
export function fitFor(garment: GarmentData, body: string, joints?: Record<string, [number, number, number]>): GarmentFit | undefined {
  const own = garment.fits.find((f) => f.body === body);
  const same = (f: GarmentFit): boolean => {
    const names = Object.keys(f.joints).filter((k) => joints?.[k]);
    return names.length >= 4 && names.every((k) => f.joints[k]!.every((v, i) => Math.abs(v - joints![k]![i]!) < 4));
  };
  // a body made again under the same name may have other measures: its old clothes no longer fit
  if (own && (!joints || !Object.keys(own.joints).length || same(own))) return own;
  return joints ? garment.fits.find(same) : undefined;
}

const known = new Map<string, string>();

/** The slot of a garment that has been read before, by its path. */
export const garmentSlot = (path: string): string | undefined => known.get(path);
export const rememberGarment = (path: string, garment: GarmentData): void => void known.set(path, garment.slot);

/** An outfit with one more garment: it takes the place of what was worn in the same slot. */
export function wearing(outfit: readonly string[] | undefined, garment: string, slotOf: (path: string) => string | undefined = garmentSlot): string[] {
  const slot = slotOf(garment);
  return [...(outfit ?? []).filter((x) => x !== garment && (!slot || slotOf(x) !== slot)), garment];
}

/** An outfit without a garment, named by its path, its name or its slot. What it had taken the place of in that slot goes too, not back on. */
export function without(outfit: readonly string[] | undefined, what: string, slotOf: (path: string) => string | undefined = garmentSlot): string[] {
  const name = (p: string): string => p.split('/').pop()!.replace(/\.garment\.json$/i, '');
  const gone = (outfit ?? []).filter((x) => x === what || name(x) === name(what) || slotOf(x) === what);
  const slots = new Set(gone.flatMap((x) => slotOf(x) ?? []));
  return (outfit ?? []).filter((x) => !gone.includes(x) && !slots.has(slotOf(x) ?? ''));
}

/** What is really worn: of two garments in one slot the one put on last. */
export function resolveOutfit<T extends { slot: string; layer: number }>(garments: readonly T[]): T[] {
  return garments.filter((g, i) => !garments.slice(i + 1).some((o) => o.slot === g.slot)).sort((a, b) => a.layer - b.layer);
}
