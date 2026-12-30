import { z } from 'zod';
import { CHARACTER_SPECS } from './character-specs';
import { GARMENT_SPECS } from './garment-specs';
import sliders from '../py/face/drawn/adjust.json' with { type: 'json' };
import measured from '../py/face/measured/settings.json' with { type: 'json' };

import { isDeviceName } from '../../assistant/src/path-rules';

export { GARMENT_KINDS, type GarmentKind } from './garment-specs';

/**
 * The asset tools, described once. The built-in assistant offers these to its model, the command line offers them to people and to
 * outside AIs, and both run them through `runAssetTool`. No Node here: the editor's window imports this file.
 *
 * `permission` says what the person must agree to: `read` only looks; `code` runs a script, which can do anything the person's
 * account can, so it is always asked about; `network` downloads something; `write` runs one of the engine's own recipes and saves the
 * model it makes in the project, like any other edit.
 */

export type AssetPermission = 'read' | 'write' | 'code' | 'network';

export interface AssetToolSpec {
  name: string;
  permission: AssetPermission;
  description: string;
  schema: z.ZodObject;
}

export const RENDER_ANGLES = ['front', 'front-left', 'left', 'rear-left', 'rear', 'rear-right', 'right', 'front-right', 'top', 'low-front'] as const;

/** The views a picture is taken from when none are asked for. */
export const DEFAULT_ANGLES: readonly (typeof RENDER_ANGLES)[number][] = ['front-left', 'left', 'rear-left', 'front'];

/** The names, without .png, of every picture render_model writes, as tw_render.py puts them together: angle, pose, moment. */
export function renderNames({ angles, poses, clip, moments }: { angles?: readonly string[]; poses?: object; clip?: string; moments?: number }): string[] {
  const faces = Object.keys(poses ?? {});
  return [...(angles ?? DEFAULT_ANGLES)]
    .flatMap((a) => (faces.length ? faces.map((p) => `${a}-${p}`) : [a]))
    .flatMap((a) => (clip ? Array.from({ length: moments ?? 6 }, (_, i) => `${a}-${i + 1}`) : [a]));
}

export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;

/** A model is a file: letters, numbers, - and _, and not a name Windows keeps for a device (CON, NUL, COM1...). */
export const isModelName = (name: string): boolean => MODEL_NAME.test(name) && !isDeviceName(name);

/**
 * Text as a person must see it before approving it: line ends the way Python reads them, and characters that would not show (or
 * would reorder what is shown) written out, as in "⟨U+202E⟩".
 */
export const visibleText = (text: string): string =>
  text.replace(/\r\n?/g, '\n').replace(/(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);

const model = z.string().min(1).max(300).describe('The GLB file, as a path inside the project (like "assets/models/barrel.glb").');
const maxTriangles = z.number().int().min(1).max(5_000_000).optional().describe('The triangle budget to check against.');

/** One setting of a recipe, as its JSON table lists it. The tables are the only list there is: the recipe, these inputs and any sliders read them. */
export interface RecipeSetting {
  default: number | string;
  min?: number;
  max?: number;
  step?: number;
  colour?: boolean;
  group: string;
  label: string;
  what: string;
}

/** The sliders of make_face: how the head is shaped, and its skin. */
export const FACE_SETTINGS: Record<string, RecipeSetting> = measured.face;
export const SKIN_SETTINGS: Record<string, RecipeSetting> = measured.skin;
/** The kinds of head make_face starts from. */
export const FACE_KINDS = Object.keys(measured.styles) as [string, ...string[]];
/** The sliders that work on every character of make_character, whatever its outlines are. */
export const CHARACTER_SLIDERS: Record<string, RecipeSetting> = sliders;

const table = (settings: Record<string, RecipeSetting>) =>
  z.strictObject(
    Object.fromEntries(
      Object.entries(settings).map(([key, s]) => [
        key,
        (s.colour ? z.string().regex(/^#[0-9a-f]{6}$/i) : z.number().min(s.min ?? -Infinity).max(s.max ?? Infinity)).optional().describe(`${s.what} ${s.colour ? 'As #rrggbb.' : `Default ${s.default}.`}`),
      ]),
    ),
  );

const textureSize = (standard: number) => z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional().describe(`Pixels across the skin's pictures. Default ${standard}.`);
const drawing = z.string().min(1).max(300).describe('The drawing, as a path inside the project (PNG, JPEG, WebP, BMP or TIFF).');
const colours = z.number().int().min(2).max(24).optional().describe('How many colours to look for in the drawing. Default 12. Use the same number in every call about one drawing: the regions are numbered by it.');
const part = z.record(z.string(), z.unknown());
const weights = z.record(z.string(), z.number().min(0).max(1));

export const ASSET_KINDS = ['character', 'creature', 'vehicle', 'weapon', 'prop', 'vegetation', 'building', 'terrain'] as const;
const output = {
  name: z.string().refine(isModelName).describe('New output name without extension, never overwrites.'),
  kind: z.enum(ASSET_KINDS),
  triangles: z.number().int().min(100).max(2_000_000).optional(),
  use: z.enum(['hero', 'normal', 'background']).optional(),
  lods: z.array(z.number().min(0.01).max(1)).min(1).max(3).optional().describe('Descending budget ratios starting at 1. Example [1, 0.4, 0.12].'),
  texture: textureSize(1024),
};

export const ASSET_TOOL_SPECS: AssetToolSpec[] = [
  {
    name: 'generate_asset', permission: 'write',
    description: 'Generate a GLB from text, a drawing, or text with a drawing as style reference. Local uses the optional CUDA models (and upgrades vegetation canopies with layered botanical leaf cards). Code uses humanoid presets (human, elf, orc, alien, goblin), procedural vegetation (trees and shrubs), colours or turned vessel profiles. For the drawn code method supply a full sheet from character_guide. Characters keep 55 bones, 52 shapes and idle/walk/run. A Local character gets a generated face, hair and body from its description: say who it is, then "wearing" and the clothes. The words shape it: build from soft, heavy or lean over athletic and muscular to very muscular, and skin with freckles, moles, scars or tattoos (say where: "a scar on his left shoulder"), wrinkles (they come with age), leathery, rough, scaly, warty, spotted, mottled or striped skin. It takes about an hour. Its face sliders are turned afterwards with edit_model (read_model_recipe lists them), unless triangles or use reduced it. Poll local_3d_status in the editor.',
    schema: z.strictObject({ ...output, texture: textureSize(1024).describe('Pixels across the baked pictures. Default 1024; a Local character keeps 4096.'), method: z.enum(['code', 'local']),
      sheet: part.optional().describe('Optional full drawn character sheet including body. Code method only.'),
      prompt: z.string().trim().min(1).max(2000).optional(), drawing: drawing.optional(), seed: z.number().int().min(0).max(2**31-1).optional(),
      base: z.boolean().optional().describe('A base body to put clothes on later. Local characters only, from words only: say who it is (an adult man or woman of 21 or over, or an orc, goblin or alien) in plain words for age, build, skin, face and hair, e.g. "a very muscular 45 year old man with freckles, short red hair and a scar across his chest"; any other word or number is refused. Without a word for the build the muscles are calm. Everyone human gets plain tight underwear, a clear creature one smooth blank surface.'), height: z.number().min(0.01).max(500).optional().describe('Metres for static assets.') }),
  },
  {
    name: 'reduce_model', permission: 'write',
    description: 'Reduce any project GLB into a new model plus optional LODs, rebaking textures and measuring errors. Budgets are targets. Poll local_3d_status in the editor.',
    schema: z.strictObject({ ...output, model }),
  },
  { name: 'local_3d_status', permission: 'read', description: 'Check the optional local models, GPU memory, RAM, disk and progress of the current editor job.', schema: z.strictObject({}) },
  { name: 'install_local_3d', permission: 'network', description: 'Request or resume the optional Linux 3D download (about 38 GB). Only the person can accept licences in the separate window. Poll local_3d_status.', schema: z.strictObject({}) },
  { name: 'cancel_3d_job', permission: 'write', description: 'Cancel this project’s current editor generation, reduction or install. Partial downloads can be resumed.', schema: z.strictObject({}) },
  { name: 'uninstall_local_3d', permission: 'write', description: 'Ask the person to remove the managed local models and software. Keeps generated assets.', schema: z.strictObject({}) },
  {
    name: 'blender_status',
    permission: 'read',
    description: 'Whether the Blender the engine manages is installed (the 3D modelling tools need it), its version and where it is. Call this before the other model tools.',
    schema: z.object({}),
  },
  {
    name: 'install_blender',
    permission: 'network',
    description: 'Download the official portable Blender (about 390 MB, once) into the person\'s app data, check its checksum and unpack it. Needed before models can be made, checked or rendered.',
    schema: z.object({}),
  },
  {
    name: 'run_model_script',
    permission: 'code',
    description:
      'Make a 3D model by running a Python (bpy) script in Blender. The script starts in an empty scene; every mesh it leaves there is exported to assets/models/<name>.glb, and the script is kept beside it as <name>.blender.py. Lighter versions (LODs) the script writes into TW_OUT_DIR as <name>-lod1.glb and so on are kept too. Blender is Z up: model facing -Y, 1 unit = 1 metre, standing on z = 0; the GLB comes out Y up facing +Z with the model\'s left at +X. Parts the game moves (wheels, doors) must be separate objects with their origin at the pivot and a clear name. Do not glue primitives together: build real forms (lofted or subdivided surfaces, bevels, booleans, lathed profiles), give every mesh UVs and PBR materials (Principled BSDF). The result reports triangles, open and non-manifold edges, UVs and materials. Then call render_model, look at every picture, say honestly what looks wrong, and improve the script until nothing does.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).refine((n) => isModelName(n), 'That name is a device on Windows (like CON or COM1), so it cannot be a file.').describe('The model\'s file name without .glb: letters, numbers, - and _.'),
      script: z.string().min(1).max(400_000).describe('The whole Python script.'),
      args: z.record(z.string(), z.unknown()).optional().describe('Values the script reads as TW_ARGS.'),
      maxTriangles,
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
    }),
  },
  {
    name: 'render_model',
    permission: 'read',
    description: 'Render pictures of a GLB in a neutral studio from several angles, so you can look at it. "clay" paints everything grey to judge the shape alone.',
    schema: z.object({
      model,
      angles: z.array(z.enum(RENDER_ANGLES)).min(1).max(RENDER_ANGLES.length).optional().describe('Default: front-left, left, rear-left, front.'),
      width: z.number().int().min(160).max(2560).optional(),
      height: z.number().int().min(160).max(1600).optional(),
      clay: z.boolean().optional(),
      closeup: z
        .object({ at: z.tuple([z.number(), z.number(), z.number()]).describe('The point to look at, in the model\'s coordinates (Y up, metres).'), radius: z.number().min(0.01).max(1000).describe('About how much around it to show, in metres.') })
        .optional()
        .describe('Look closely at one part instead of the whole model.'),
      poses: z
        .record(z.string().regex(/^[a-z0-9-]{1,30}$/i), weights)
        .optional()
        .describe('Face shapes to pull, one picture of each at every angle, like {"open": {"jawOpen": 1}, "smile": {"mouthSmile": 1}}. A name without Left or Right pulls both sides.'),
      clip: z.string().min(1).max(60).optional().describe('Show one of the model\'s own clips ("walk", "idle"...) at moments through it, instead of the pose it was made in. Look at joints bending, feet on the floor and clothes against the legs.'),
      moments: z.number().int().min(1).max(12).optional().describe('How many moments of the clip, evenly spread. Default 6.'),
      backfaces: z.boolean().optional().describe('Paint faces that are seen from behind red, to find inside-out faces (a game would not draw them).'),
    }),
  },
  {
    name: 'check_model',
    permission: 'read',
    description: 'Measure a GLB: triangles, open and non-manifold edges, UVs, materials and textures, object names and origins, size in metres, and warnings.',
    schema: z.object({ model, maxTriangles }),
  },
  {
    name: 'make_face',
    permission: 'write',
    description:
      'Make a realistic head from measurements, with the engine\'s own recipe (no script needed): a human, or a human-like creature. Skin with painted colour, relief and roughness, real eyeballs, lids that close, lips that seal and open onto teeth and a tongue, ears, brows and lashes. It has the 52 ARKit face shapes under their usual names (jawOpen, eyeBlinkLeft, mouthSmileLeft...), so face capture and lip sync drive it as it is, and the bones neck, head, jaw, leftEye and rightEye. Saves assets/models/<name>.glb and its recipe beside it as <name>.recipe.json (change it with edit_model). Real size, so turn on "the model\'s own size" when placing it. Everything left out is as its kind has it. For anything that should look drawn, painted, carved, moulded, or not human at all, use make_character instead: do not bend this one into a cartoon. Then call render_model with a close-up and look at it.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).describe('The model\'s file name without .glb: letters, numbers, - and _.'),
      kind: z.enum(FACE_KINDS).optional().describe(`Which head to start from. ${Object.entries(measured.styles).map(([k, v]) => `${k}: ${v.what}`).join(' ')}`),
      face: table(FACE_SETTINGS).optional().describe('The shape of the face.'),
      skin: table(SKIN_SETTINGS).optional().describe('Colours and surface.'),
      textureSize: textureSize(2048),
      seed: z.number().int().min(1).max(1_000_000).optional().describe('Another number gives other moles, blotches and hairs.'),
      maxTriangles,
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
    }),
  },
  ...CHARACTER_SPECS,
  ...GARMENT_SPECS,
  {
    name: 'character_guide',
    permission: 'read',
    description: 'How to write a character for make_character, and a style for save_style: the whole guide, every key with its meaning and range, the sliders, and the styles and example characters there are. Read it before the first character of a conversation, and an example or two before the first sheet you write.',
    schema: z.object({
      style: z.string().max(60).optional().describe('Give a style\'s name to read that style alone.'),
      example: z.string().max(60).optional().describe('Give an example\'s name to read its whole sheet.'),
    }),
  },
  {
    name: 'read_drawing',
    permission: 'read',
    description:
      'Read a drawing: every patch of colour and every ink stroke in it, numbered, with where they are, the palette, the line width and the texture. Gives a picture with the numbers on it. Then use the drawing\'s own shapes in make_character ({"region": 7}, {"stroke": 2}), or describe how it is drawn in a style (save_style) and make other characters in it.',
    schema: z.object({ drawing, colours }),
  },
  {
    name: 'make_character',
    permission: 'write',
    description:
      'Make a 3D character in any style from a sheet: its outlines, features, colours and the way it is drawn. From a drawing (its shapes become the model\'s shapes), from words alone, or from words in the style of a drawing. Nothing in it starts from a human head. Every character gets the 52 ARKit face shapes, named bones, idle, walk and run clips when it has a body, and its materials (toon steps, ink outline, flat colour or real light) which the engine shows. Read character_guide first. Saves assets/models/<name>.glb and everything it was made from as <name>.recipe.json. To turn a slider or change a colour afterwards, edit_model is enough. To change its sheet, give its name, "replace": true and only what is different: "adjust" for the sliders, "sheet" to replace the sheet.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).describe('The model\'s file name without .glb: letters, numbers, - and _.'),
      sheet: part.optional().describe('The character, as character_guide describes it. Leave it out to keep the one the model was made from.'),
      style: z.union([z.string().max(60), part]).optional().describe('A style\'s name, or a style written out. The sheet is laid over it. The sheet may also name one itself.'),
      adjust: table(CHARACTER_SLIDERS).optional().describe('The sliders. They work on any character.'),
      drawing: drawing.optional(),
      colours,
      textureSize: textureSize(1024),
      maxTriangles,
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
    }),
  },
  {
    name: 'compare_drawing',
    permission: 'read',
    description:
      'Compare a character with the drawing it was made from: the model is seen from the drawing\'s own place, and the answer says where its outline is missing or too much, how each region should move or be resized, how the colours and the line width agree, with a picture of both and the drawing\'s edges over the model. Correct the sheet and compare again until nothing you can see is off.',
    schema: z.object({
      model,
      drawing: drawing.optional().describe('Default: the drawing it was made from.'),
      colours,
      frame: z
        .object({ crown: z.tuple([z.number(), z.number()]), chin: z.tuple([z.number(), z.number()]) })
        .optional()
        .describe('Where the top of the skull and the bottom of the chin are in the drawing, in its pixels. Default: what the sheet says.'),
      view: z.object({ yaw: z.number().min(-180).max(180).optional(), pitch: z.number().min(-80).max(80).optional() }).optional().describe('Where the drawing is seen from, in degrees: yaw towards the character\'s left, pitch from above. Default: straight ahead.'),
      expression: weights.optional().describe('The face the drawing pulls, as face shapes.'),
    }),
  },
  {
    name: 'save_style',
    permission: 'write',
    description: 'Keep a style under a name, as assets/styles/<name>.style.json, so that any number of characters can be made in it ("style": "<name>"). A style says how things are drawn, never who: see character_guide. It is checked before it is saved.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).describe('Say what it looks like ("lino-print"): letters, numbers, - and _.'),
      style: part.describe('The style: the same keys as a sheet, without the character.'),
      replace: z.boolean().optional().describe('True to replace a style of this name.'),
    }),
  },
];

export const assetToolSpec = (name: string): AssetToolSpec | undefined => ASSET_TOOL_SPECS.find((t) => t.name === name);
