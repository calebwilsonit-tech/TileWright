import { z } from 'zod';
import { characterShape } from './recipe';
import type { AssetToolSpec } from './specs';

/** The realistic character tool and the two that change any generated model. No Node here: the editor's window imports this file. */

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/);
const model = z.string().min(1).max(300).describe('The GLB file, as a path inside the project.');

export const CHARACTER_SPECS: AssetToolSpec[] = [
  {
    name: 'make_humanoid',
    permission: 'write',
    description:
      'Make a whole realistic person or human-like creature from settings alone (no script, no sheet): a head as make_face builds it on a body made to measure, clothed, with bare arms and feet where the clothes end. "style" is who it starts out as: realistic (an adult in a jacket and jeans), elf (tall, in a tunic and high boots), orc (broad, bare-armed, in hide), goblin (small, stooped, barefoot, in rags) or alien (long-limbed, in a sleek suit); every one is only settings, so any of them can be changed into someone else: proportions, build, clothes, hair, skin, how it walks. It has the 55-bone humanoid skeleton with fingers, idle, walk and run clips made for its own legs, and the 52 ARKit face shapes. Takes one to three minutes. For anything drawn, painted, toy-like or cartoon, use make_character. Its recipe is kept beside it, so it can be changed afterwards with edit_model.',
    schema: z.strictObject({
      name: name.describe('The model\'s file name without .glb.'),
      replace: z.boolean().optional().describe('True to replace a model of this name.'),
      ...characterShape(),
    }),
  },
  {
    name: 'read_model_recipe',
    permission: 'read',
    description: 'The settings of a model made by make_character, make_humanoid or make_face: each one\'s key, range and present value. Use before edit_model.',
    schema: z.object({ model }),
  },
  {
    name: 'edit_model',
    permission: 'write',
    description:
      'Change settings of a model made by make_character, make_humanoid or make_face, or the face sliders of a Local generate_asset character (keys from read_model_recipe, like {"proportions.headSize": 1.4, "outfit.top": "#8a2020"}) and make it again as a new version beside the old one, which is kept. Returns the new file; point the scene\'s model at it.',
    schema: z.object({
      model,
      changes: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).describe('Setting key to new value.'),
    }),
  },
];
