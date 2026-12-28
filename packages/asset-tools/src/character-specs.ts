import { z } from 'zod';
import { characterShape } from './recipe';
import type { AssetToolSpec } from './specs';

/** The character tool and the two that change any generated model. No Node here: the editor's window imports this file. */

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/);
const model = z.string().min(1).max(300).describe('The GLB file, as a path inside the project.');

export const CHARACTER_SPECS: AssetToolSpec[] = [
  {
    name: 'make_character',
    permission: 'write',
    description:
      'Generate a clothed, rigged human character as assets/models/<name>.glb from settings alone: art style (realistic, stylised, cartoon, goblin, lowpoly; each has its own construction, proportions and shading), body proportions, face, skin, hair and outfit. Every style has the same 55-bone humanoid skeleton with fingers, idle, walk and run clips, and the 52 ARKit face blendshapes. Takes one to three minutes. Everything left out takes the style\'s default. Its recipe is kept beside it, so it can be changed afterwards with edit_model.',
    schema: z.strictObject({
      name: name.describe('The model\'s file name without .glb.'),
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
      ...characterShape(),
    }),
  },
  {
    name: 'read_model_recipe',
    permission: 'read',
    description: 'The settings of a generated model that has a recipe: each one\'s key, range and present value. Use before edit_model.',
    schema: z.object({ model }),
  },
  {
    name: 'edit_model',
    permission: 'write',
    description:
      'Change settings of a generated model (keys from read_model_recipe, like {"proportions.headSize": 1.4, "outfit.top": "#8a2020"}) and make it again as a new version beside the old one, which is kept. Returns the new file; point the scene\'s model at it.',
    schema: z.object({
      model,
      changes: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).describe('Setting key to new value.'),
    }),
  },
];
