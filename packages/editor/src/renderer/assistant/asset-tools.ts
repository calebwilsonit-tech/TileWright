import { lineDiff, type ToolOutput } from '@tilewright/assistant';
import { assetToolSpec } from '@tilewright/asset-tools/specs';
import { store } from '../app/store';
import { api } from '../project/api';
import { bytesToBase64 } from './pictures';
import { ToolProblem, fail, type Proposal } from './tool-core';

/**
 * Claude's 3D model tools. The work is done by packages/asset-tools in the main process (the same code the command line runs);
 * here the looking tools answer at once, and those that change things become cards the person approves. Running a script and
 * downloading Blender are asked about at every permission level (see approval.ts).
 */

const projectDir = (): string => store.state.project?.dir ?? fail('No project is open.');

async function run(name: string, input: unknown): Promise<{ text: string; images: { name: string; png: Uint8Array }[]; files?: string[] }> {
  const dir = projectDir();
  try {
    return await api().assets.run(dir, name, input);
  } catch (e) {
    // the words the tool said, without Electron's wrapping
    throw new ToolProblem((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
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
  // pictures small enough to send back several at once
  const res = await run(name, name === 'render_model' ? { width: 768, height: 480, ...input } : input);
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
  const dir = projectDir();
  if (store.state.mode === 'play') fail('The game is running. Ask the user to stop it (Stop button) first.');
  if (name === 'install_blender') {
    return {
      tool: name,
      title: 'Download Blender for 3D models',
      lines: ['Downloads the official portable Blender (about 390 MB, once) into your app data and checks it.', 'Progress is shown in the Console.'],
      async apply() {
        const stop = api().assets.onProgress((line) => store.notify('info', line));
        try {
          return (await run(name, input)).text;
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
      apply: async () => (await run(name, input)).text,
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
        const { text } = await run(name, input);
        await store.loadMocapAssets();
        try {
          made.images = (await run('render_model', { model: glb, angles: ['front', 'front-left'], width: 768, height: 768 })).images;
        } catch (e) {
          return `${text}\nIt could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
        }
        return text;
      },
    };
    return made;
  }
  if (name === 'make_humanoid' || name === 'edit_model') return characterCard(name, input);
  if (name !== 'run_model_script') return null;
  const model = String(input.name);
  const script = String(input.script);
  const file = `assets/models/${model}.blender.py`;
  const before = (await api().fs.exists(`${dir}/${file}`)) ? await api().fs.read(`${dir}/${file}`) : '';
  const card: Proposal = {
    tool: name,
    title: `Make the 3D model "${model}"`,
    lines: [`Runs this Python script in Blender and writes assets/models/${model}.glb.`, 'A script can do anything your account can: read it before you say yes.'],
    diff: { name: file, lines: lineDiff(before, script) },
    async apply() {
      const made = await run(name, input);
      await store.loadMocapAssets();
      // two pictures for the card, and for Claude to look at straight away
      try {
        card.images = (await run('render_model', { model: `assets/models/${model}.glb`, angles: ['front-left', 'rear-left'], width: 768, height: 480 })).images;
      } catch (e) {
        return `${made.text}\nIt could not be rendered: ${e instanceof Error ? e.message : String(e)}`;
      }
      return made.text;
    },
  };
  return card;
}

/** A character made or changed from settings alone: no script, so the card just says what it will be. */
function characterCard(name: 'make_humanoid' | 'edit_model', input: Record<string, unknown>): Proposal {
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
      settings.length ? `Settings: ${settings.join(', ')}.` : 'The default realistic adult.',
    ],
    async apply() {
      const stop = api().assets.onProgress((line) => store.notify('info', line));
      try {
        const made = await run(name, input);
        await store.loadMocapAssets();
        const glb = made.files?.find((f) => f.endsWith('.glb'));
        if (!glb) return made.text;
        try {
          card.images = (await run('render_model', { model: glb, angles: ['front', 'front-left'], width: 640, height: 960 })).images;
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
