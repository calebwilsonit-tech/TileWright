import { z } from 'zod';
import { isDeviceName } from '../../assistant/src/path-rules';
import type { AssetToolSpec } from './specs';

/** The kinds of garment there are, where each is worn, and what can be set on it. py/garment/make.py has the same kinds. */
export const GARMENT_KINDS = {
  't-shirt': { slot: 'top', what: 'short sleeves, a round neck' },
  shirt: { slot: 'top', what: 'the same with long sleeves' },
  trousers: { slot: 'legs', what: 'jeans, over the tops of boots' },
  shorts: { slot: 'legs', what: 'to above the knee' },
  jacket: { slot: 'outer', what: 'short, zipped, worn open, with a collar that stands' },
  boots: { slot: 'feet', what: 'pull-on boots; whoever wears them stands higher by their soles' },
} as const;
export type GarmentKind = keyof typeof GARMENT_KINDS;

const body = z.string().min(1).max(300).regex(/\.glb$/i, 'Give .glb files.');
const bodies = z.array(body).min(1).max(8);
const share = (what: string) => z.number().min(0).max(1).optional().describe(what);

/** What a garment can be told, besides who it is for. Kept in its file, so that it can be made for one more body. */
export const garmentSettings = {
  colour: z.string().regex(/^#[0-9a-f]{6}$/i).optional().describe('As #rrggbb. A drawn style keeps it within its own limits.'),
  fabric: z.enum(['canvas', 'leather']).optional().describe('Jackets only. Default canvas.'),
  sleeves: z.number().min(0.1).max(1).optional().describe('Tops and jackets: how far down the arm, 1 is the wrist.'),
  hem: z.number().min(-150).max(260).optional().describe('Tops and jackets: how far below the hip joints it ends, in millimetres of a person 1.8 m tall.'),
  length: z.number().min(0.2).max(0.9).optional().describe('Shorts: how far down the leg.'),
  neck: share('T-shirts and shirts: how wide and deep the neckline is. Default 0.3.'),
  open: share('Jackets: how far it stands open in front. Default 1.'),
  height: share('Boots: how high the shaft is. Default 0.3; at most to below the knee.'),
  loose: share('How loose it is cut. Default 0.'),
  worn: share('How worn it is: faded knees, rubbed seams, scuffs. Realistic garments only. Default 0.5.'),
};

const garment = z.string().min(1).max(300).regex(/\.garment\.json$/i, 'Give a .garment.json file.').describe('The garment, like "assets/garments/tee.garment.json".');
const size = z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional().describe('Pixels across its pictures. Default 2048.');

export const GARMENT_SPECS: AssetToolSpec[] = [
  {
    name: 'make_garment',
    permission: 'write',
    description: `Make a garment that characters can put on, take off and swap while the game runs, for one or several bodies. Kinds: ${Object.entries(GARMENT_KINDS).map(([k, v]) => `${k} (${v.what}; slot ${v.slot})`).join(', ')}. It is cut to each body's own shape and dropped onto it as real cloth, so every body gets its own fit: a man, a woman, somebody heavier or taller, a goblin, a drawn character. It hangs on that body's own bones, with two lighter copies. It is drawn the way its wearer is drawn (toon steps, ink lines, flat faces, or realistic cloth); "style" or "drawing" says otherwise. Best on a base body (generate_asset with "base"). Saves assets/garments/<name>.garment.json. Takes about a minute for each body. Put it on with the object's mesh.outfit, or in a script with api.self.wear(...). Afterwards look at it with render_model.`,
    schema: z.object({
      name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/).refine((n) => !isDeviceName(n), 'That name is a device on Windows (like CON or COM1), so it cannot be a file.').describe('Its file name: letters, numbers, - and _.'),
      kind: z.enum(Object.keys(GARMENT_KINDS) as [GarmentKind, ...GarmentKind[]]),
      bodies: bodies.describe('The characters it is for, like ["assets/models/hero.glb"]. Each needs the engine\'s humanoid skeleton.'),
      ...garmentSettings,
      style: z.union([z.string().max(60), z.record(z.string(), z.unknown())]).optional().describe('A drawn style\'s name (character_guide lists them), or one written out. Default: as its wearer.'),
      drawing: z.string().min(1).max(300).optional().describe('A drawing in the project whose colours and ink it takes over.'),
      textureSize: size,
      seed: z.number().int().min(1).max(1_000_000).optional(),
      replace: z.boolean().optional().describe('True to make a garment of this name again.'),
    }),
  },
  {
    name: 'fit_garment',
    permission: 'write',
    description: 'Make a garment there is fit more bodies, from what it was made from: after a new character, or when a character was made again with other measures. Bodies it already fits are made again.',
    schema: z.object({ garment, bodies, textureSize: size }),
  },
  {
    name: 'list_garments',
    permission: 'read',
    description: 'The garments in the project: what each is, the slot it is worn in, which bodies it fits and what it covers of them.',
    schema: z.object({}),
  },
];
