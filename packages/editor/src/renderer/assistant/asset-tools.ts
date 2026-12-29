import { lineDiff, type ToolOutput } from '@tilewright/assistant';
import { assetToolSpec, isModelName, visibleText } from '@tilewright/asset-tools/specs';
import { store } from '../app/store';
import { api } from '../project/api';
import { assistantFiles } from '../project/assistant-files';
import { bytesToBase64 } from './pictures';
import { ToolProblem, fail, type Proposal } from './tool-core';

/**
 * Claude's 3D model tools. The work is done by packages/asset-tools in the main process (the same code the command line runs);
 * here the looking tools answer at once, and those that change things become cards the person approves. Running a script and
 * downloading Blender are asked about at every permission level (see approval.ts).
 */

const projectDir = (): string => store.state.project?.dir ?? fail('No project is open.');

/** What the project keeps from the assistant, as the editor has it now (project.json is checked as well, by the tools). */
const deny = (): readonly string[] => store.state.project?.project.assistantDeny ?? [];

/** The words a tool said, without Electron's wrapping. */
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

async function run(dir: string, name: string, input: unknown): Promise<{ text: string; images: { name: string; png: Uint8Array }[]; files?: string[]; backup?: string }> {
  try {
    return await api().assets.run(dir, name, input, deny());
  } catch (e) {
    throw new ToolProblem(said(e));
  }
}

const listed = (settings: object): string => Object.entries(settings).map(([k, v]) => `${k} ${String(v)}`).join(', ');

function faceLines(input: Record<string, unknown>, glb: string): string[] {
  const set = listed({ ...(input.face as object | undefined), ...(input.skin as object | undefined) });
  return [`Builds a realistic head (${String(input.kind ?? 'realistic')}) in Blender and writes ${glb}.`, set ? `Settings: ${set}.` : 'Everything as this kind of head has it.'];
}

function characterLines(input: Record<string, unknown>, glb: string): string[] {
  const sheet = input.sheet as { what?: unknown; style?: unknown } | undefined;
  const style = input.style ?? sheet?.style;
  const adjust = listed((input.adjust as object | undefined) ?? {});
  return [
    `Builds a character from its sheet in Blender and writes ${glb}.`,
    ...(sheet?.what ? [String(sheet.what)] : []),
    ...(typeof style === 'string' ? [`Style: ${style}.`] : []),
    ...(input.drawing ? [`From the drawing ${String(input.drawing)}.`] : []),
    ...(adjust ? [`Sliders: ${adjust}.`] : []),
  ];
}

/** The tools that only look. Null when the name is not one of them. */
export async function runAssetRead(name: string, input: Record<string, unknown>): Promise<ToolOutput | null> {
  if (assetToolSpec(name)?.permission !== 'read') return null;
  if (typeof input.model === 'string') await assistantFiles().check(input.model);
  // pictures small enough to send back several at once
  const res = await run(projectDir(), name, name === 'render_model' ? { width: 768, height: 480, ...input } : input);
  if (res.images.length === 0) return { content: res.text };
  return {
    content: [
      { type: 'text', text: res.text },
      ...res.images.flatMap((i) => [
        { type: 'text' as const, text: `${i.name}:` },
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: bytesToBase64(i.png) } },
      ]),
    ],
  };
}

export async function prepareAssetAction(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (!assetToolSpec(name)) return null;
  // the project this is proposed for: it is shown, applied and undone there and nowhere else
  const dir = projectDir();
  const still = (): boolean => store.state.project?.dir === dir;
  const sameProject = (): void => {
    if (!still()) throw new ToolProblem('This was proposed for another project than the one open now, so nothing was written.');
  };
  if (store.state.mode === 'play') fail('The game is running. Ask the user to stop it (Stop button) first.');
  if (['install_local_3d', 'uninstall_local_3d', 'cancel_3d_job', 'generate_asset', 'reduce_model'].includes(name)) {
    return {
      tool: name,
      title: name.replaceAll('_', ' '),
      lines: [name === 'install_local_3d' ? 'About 38 GB. Review licences in the separate confirmation window.' : JSON.stringify(input)],
      async apply() {
        sameProject();
        const background = ['generate_asset', 'install_local_3d', 'reduce_model'].includes(name);
        return (await api().assets.run(dir, name, input, deny(), background)).text;
      },
    };
  }
  if (name === 'install_blender') {
    return {
      tool: name,
      title: 'Download Blender for 3D models',
      lines: ['Downloads the official portable Blender (about 390 MB, once) into your app data and checks it.', 'Progress is shown in the Console.'],
      async apply() {
        const stop = api().assets.onProgress((line) => store.notify('info', line));
        try {
          return (await run(dir, name, input)).text;
        } finally {
          stop();
        }
      },
    };
  }
  if (name === 'save_style') {
    const style = input.style as Record<string, unknown>;
    return {
      tool: name,
      title: `Save the style "${String(input.name)}"`,
      lines: [`Writes assets/styles/${String(input.name)}.style.json, for characters to be made in.`, ...(style.what ? [String(style.what)] : [])],
      apply: async () => (await run(dir, name, input)).text,
    };
  }
  if (name === 'make_face' || name === 'make_character') {
    const model = String(input.name);
    const glb = `assets/models/${model}.glb`;
    const made: Proposal = {
      tool: name,
      title: `Make the ${name === 'make_face' ? 'face' : 'character'} "${model}"`,
      lines: name === 'make_face' ? faceLines(input, glb) : characterLines(input, glb),
      async apply() {
        sameProject();
        const { text } = await run(dir, name, input);
        await store.loadMocapAssets();
        try {
          made.images = (await run(dir, 'render_model', { model: glb, angles: ['front', 'front-left'], width: 768, height: 768 })).images;
        } catch (e) {
          return `${text}\nIt could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
        }
        return text;
      },
    };
    return made;
  }
  if (name === 'make_garment' || name === 'fit_garment') return garmentCard(dir, name, input);
  if (name === 'make_humanoid' || name === 'edit_model') return characterCard(dir, name, input);
  if (name !== 'run_model_script') return null;
  const model = String(input.name);
  const script = String(input.script);
  if (!isModelName(model)) fail(`"${model}" cannot be a model name: letters, numbers, - and _, and not a Windows device name.`);
  const file = `assets/models/${model}.blender.py`;
  const plan = await api()
    .assets.plan(dir, model, deny())
    .catch((e: unknown) => fail(said(e)));
  const before = plan.files.some((f) => f.path === file && f.exists) ? await api().fs.read(`${dir}/${file}`) : null;
  // the script already saved, unchanged, loses nothing by being written again
  const taken = plan.files.filter((f) => f.exists && !(f.path === file && before === script)).map((f) => f.path);
  if (taken.length && input.replace !== true) fail(`There is already a model called "${model}" (${taken.join(', ')}). Say "replace" to make it again.`);
  const args = input.args && typeof input.args === 'object' && Object.keys(input.args).length ? JSON.stringify(input.args, null, 2) : '';
  const card: Proposal = {
    tool: name,
    title: `Make the 3D model "${model}"`,
    lines: [
      `Runs this Python script in Blender, in ${dir}.`,
      'A script can do anything your account can: read it before you say yes.',
      ...(before === null ? [] : [before === script ? 'The script is the same as the one already saved.' : 'The script differs from the one already saved.']),
    ],
    script: {
      file,
      source: visibleText(script),
      args: visibleText(args),
      writes: [
        ...plan.files.map((f) => ({ path: f.path, note: f.path === file && before === script ? 'unchanged: the same script is written again' : f.exists ? 'replaces the existing file' : 'new file' })),
        ...plan.others.map((path) => ({ path, note: input.replace === true ? 'replaced if the script makes it again' : 'kept as it is' })),
      ],
    },
    ...(before !== null && before !== script ? { diff: { name: file, lines: lineDiff(before, script) } } : {}),
    async apply() {
      sameProject();
      const made = await run(dir, name, input);
      const backup = made.backup;
      if (backup) {
        card.undo = async () => {
          if (!still()) return false;
          try {
            await api().assets.undo(dir, backup);
          } catch (e) {
            store.notify('warn', said(e));
            return false;
          }
          await store.loadMocapAssets();
          return true;
        };
      }
      if (still()) await store.loadMocapAssets();
      // two pictures for the card, and for Claude to look at straight away
      try {
        card.images = (await run(dir, 'render_model', { model: `assets/models/${model}.glb`, angles: ['front-left', 'rear-left'], width: 768, height: 480 })).images;
      } catch (e) {
        return `${made.text}\nIt could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
      }
      return made.text;
    },
  };
  return card;
}

/** A garment, or one there is made for more bodies. */
function garmentCard(dir: string, name: 'make_garment' | 'fit_garment', input: Record<string, unknown>): Proposal {
  const { name: called, kind, bodies, garment, replace, style, drawing, ...rest } = input;
  const settings = listed(rest);
  const who = (bodies as string[]).join(', ');
  const making = name === 'make_garment';
  return {
    tool: name,
    title: making ? `Make the ${String(kind)} "${String(called)}"` : `Make ${String(garment).split('/').pop()} fit ${who}`,
    lines: [
      making ? `Cuts and sews it in Blender and writes assets/garments/${String(called)}.garment.json${replace ? ', in place of the one there is' : ''}.` : 'Makes it again from its own settings, for these bodies.',
      `For ${who}, about a minute each.`,
      ...(settings ? [`Settings: ${settings}.`] : []),
      ...(style ? [`Style: ${typeof style === 'string' ? style : 'written out'}.`] : []),
      ...(drawing ? [`Colours and ink from ${String(drawing)}.`] : []),
    ],
    async apply() {
      if (store.state.project?.dir !== dir) throw new ToolProblem('This was proposed for another project than the one open now, so nothing was written.');
      const stop = api().assets.onProgress((line) => store.notify('info', line));
      try {
        const { text } = await run(dir, name, input);
        await store.loadMocapAssets();
        return text;
      } finally {
        stop();
      }
    },
  };
}

/** A character made or changed from settings alone: no script, so the card just says what it will be. */
function characterCard(dir: string, name: 'make_humanoid' | 'edit_model', input: Record<string, unknown>): Proposal {
  const making = name === 'make_humanoid';
  const flat = (value: unknown, key: string): string[] =>
    value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => flat(v, key ? `${key}.${k}` : k)) : value === undefined ? [] : [`${key} ${String(value)}`];
  const asked = making ? Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'name' && k !== 'replace')) : input.changes;
  const settings = flat(asked, '');
  const card: Proposal = {
    tool: name,
    title: making ? `Make the character "${String(input.name)}"` : `Rebuild ${String(input.model)} with changes`,
    lines: [
      making ? `Builds a rigged character in Blender and writes assets/models/${String(input.name)}.glb.` : 'Makes a new version beside the old file, which is kept.',
      settings.length ? `Settings: ${settings.join(', ')}.` : 'An average adult.',
    ],
    async apply() {
      const stop = api().assets.onProgress((line) => store.notify('info', line));
      try {
        const made = await run(dir, name, input);
        await store.loadMocapAssets();
        const glb = made.files?.find((f) => f.endsWith('.glb'));
        if (!glb) return made.text;
        try {
          card.images = (await run(dir, 'render_model', { model: glb, angles: ['front', 'front-left'], width: 640, height: 960 })).images;
        } catch (e) {
          return `${made.text}\nIt could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
        }
        return made.text;
      } finally {
        stop();
      }
    },
  };
  return card;
}
