import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanRelative, secretReason } from '@tilewright/assistant/src/path-rules';
import { resolveIn } from './paths';

/**
 * What the tools may touch: a file inside the project that the project does not keep from AIs (`assistantDeny` in project.json,
 * and the usual names of files that hold secrets). Checked on the path as given and on where it really leads.
 */

const slashed = (file: string): string => file.split(path.sep).join('/');

/** The project's own list of files kept from the assistant. A project file that cannot be read stops everything: fail closed. */
export async function projectDeny(root: string): Promise<string[]> {
  let text: string;
  try {
    text = await fs.readFile(path.join(root, 'project.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('project.json cannot be read, so the files kept from the assistant are not known.', { cause: e });
  }
  try {
    const list = (JSON.parse(text) as { assistantDeny?: unknown } | null)?.assistantDeny;
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    throw new Error('project.json is damaged, so the files kept from the assistant are not known. Fix it first.');
  }
}

/** Resolve a path a tool was given. Throws when it leaves the project or is kept from AIs. */
export async function allowedPath(root: string, file: string, deny: readonly string[]): Promise<string> {
  const full = await resolveIn(root, file);
  const base = path.resolve(root);
  const asked = cleanRelative(slashed(path.isAbsolute(file) ? path.relative(base, file) : file));
  const real = cleanRelative(slashed(path.relative(await fs.realpath(base), full)));
  for (const rel of [asked, real]) {
    const why = secretReason(rel, deny);
    if (why) throw new Error(why);
  }
  // a folder inside a project is still that project's: working from in there does not lift what it keeps
  const realBase = await fs.realpath(base);
  for (let outer = path.dirname(realBase); outer !== path.dirname(outer); outer = path.dirname(outer)) {
    const kept = await projectDeny(outer);
    if (!kept.length) continue;
    const why = secretReason(cleanRelative(slashed(path.relative(outer, full))), kept);
    if (why) throw new Error(why);
  }
  return full;
}

/** The JSON of a glTF file, or of the first chunk of a GLB, read the way Blender reads it (by the bytes, not by the name). */
async function gltfJson(file: string): Promise<unknown> {
  const bytes = await fs.readFile(file);
  let json = bytes;
  if (bytes.subarray(0, 4).toString('latin1') === 'glTF') {
    if (bytes.length < 20 || bytes.subarray(16, 20).toString('latin1') !== 'JSON') throw new Error('no JSON chunk');
    json = bytes.subarray(20, 20 + bytes.readUInt32LE(12));
  }
  return JSON.parse(json.toString('utf8')) as unknown;
}

/**
 * A glTF or GLB can name other files (buffers, textures) that are read along with it, so each of those has to be allowed too:
 * otherwise a model in an open folder could pull a kept picture into a render.
 */
export async function checkReferences(root: string, model: string, deny: readonly string[]): Promise<void> {
  let data: { buffers?: unknown; images?: unknown } | null;
  try {
    data = (await gltfJson(model)) as { buffers?: unknown; images?: unknown } | null;
  } catch {
    throw new Error(`"${path.basename(model)}" is not a readable glTF or GLB file.`);
  }
  const realRoot = await fs.realpath(path.resolve(root));
  const entries = [data?.buffers, data?.images].flatMap((list) => (Array.isArray(list) ? (list as { uri?: unknown }[]) : []));
  for (const entry of entries) {
    const uri = entry?.uri;
    if (typeof uri !== 'string' || /^data:/i.test(uri)) continue;
    if (/^[a-z][a-z0-9+.-]+:/i.test(uri)) throw new Error(`The model points at "${uri.slice(0, 80)}", which is not a file in the project.`);
    let name = uri;
    try {
      name = decodeURIComponent(uri);
    } catch {
      // not percent-encoded after all
    }
    try {
      await allowedPath(realRoot, path.resolve(path.dirname(model), name), deny);
    } catch (e) {
      throw new Error(`The model uses a file that cannot be read: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }
}
