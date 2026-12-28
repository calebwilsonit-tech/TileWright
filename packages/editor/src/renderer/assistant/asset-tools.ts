import { lineDiff, type ToolOutput } from '@tilewright/assistant';
import { assetToolSpec, isModelName, visibleText } from '@tilewright/asset-tools/specs';
import { store } from '../app/store';
import { api } from '../project/api';
import { assistantFiles } from '../project/assistant-files';
import { bytesToBase64 } from './pictures';
import { ToolProblem, fail, type Proposal } from './tool-core';

/**
 * Claude's 3D model tools. The work is done by packages/asset-tools in the main process (the same code the command line runs);
 * here the looking tools answer at once, and the two that change things become cards the person approves. Running a script and
 * downloading Blender are asked about at every permission level (see approval.ts).
 */

const projectDir = (): string => store.state.project?.dir ?? fail('No project is open.');

/** What the project keeps from the assistant, as the editor has it now (project.json is checked as well, by the tools). */
const deny = (): readonly string[] => store.state.project?.project.assistantDeny ?? [];

/** The words a tool said, without Electron's wrapping. */
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

async function run(dir: string, name: string, input: unknown): Promise<{ text: string; images: { name: string; png: Uint8Array }[]; backup?: string }> {
  try {
    return await api().assets.run(dir, name, input, deny());
  } catch (e) {
    throw new ToolProblem(said(e));
  }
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
