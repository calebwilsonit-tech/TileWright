import { z } from 'zod';
import { CHARACTER_SPECS } from './character-specs';
import { characterShape } from './recipe';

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

export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;

const model = z.string().min(1).max(300).describe('The GLB file, as a path inside the project (like "assets/models/barrel.glb").');
const maxTriangles = z.number().int().min(1).max(5_000_000).optional().describe('The triangle budget to check against.');

/** The head's settings, typed from the recipe's own list (py/face/measured/settings.json). */
const { face, skin } = characterShape();

export const ASSET_TOOL_SPECS: AssetToolSpec[] = [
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
      'Make a 3D model by running a Python (bpy) script in Blender. The script starts in an empty scene; every mesh it leaves there is exported to assets/models/<name>.glb, and the script is kept beside it as <name>.blender.py. Blender is Z up: model facing -Y, 1 unit = 1 metre, standing on z = 0; the GLB comes out Y up facing +Z with the model\'s left at +X. Parts the game moves (wheels, doors) must be separate objects with their origin at the pivot and a clear name. Do not glue primitives together: build real forms (lofted or subdivided surfaces, bevels, booleans, lathed profiles), give every mesh UVs and PBR materials (Principled BSDF). The result reports triangles, open and non-manifold edges, UVs and materials. Then call render_model, look at every picture, say honestly what looks wrong, and improve the script until nothing does.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).describe('The model\'s file name without .glb: letters, numbers, - and _.'),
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
      'Make a realistic adult human head from settings, with the engine\'s own recipe (no script needed): skin with painted colour, relief and roughness, real eyeballs, lids that close, lips that seal and open onto teeth and a tongue, ears, brows and lashes. It has the 52 ARKit face shapes under their usual names (jawOpen, eyeBlinkLeft, mouthSmileLeft...), so face capture and lip sync drive it as it is, and the bones neck, head, jaw, leftEye and rightEye. Saves assets/models/<name>.glb and the settings beside it as <name>.face.json. Real size, so turn on "the model\'s own size" when placing it. Everything left out is an average adult. Then call render_model with a close-up and look at it.',
    schema: z.object({
      name: z.string().regex(MODEL_NAME).describe('The model\'s file name without .glb: letters, numbers, - and _.'),
      face: face!.describe('The shape of the face.'),
      skin: skin!.describe('Colours and surface.'),
      textureSize: z.union([z.literal(512), z.literal(1024), z.literal(2048), z.literal(4096)]).optional().describe('Pixels across the skin\'s pictures. Default 2048.'),
      seed: z.number().int().min(1).max(1_000_000).optional().describe('Another number gives other moles, blotches and hairs.'),
      maxTriangles,
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
    }),
  },
  ...CHARACTER_SPECS,
];

export const assetToolSpec = (name: string): AssetToolSpec | undefined => ASSET_TOOL_SPECS.find((t) => t.name === name);
