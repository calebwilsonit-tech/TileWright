import { cleanEditablePath, fileKind, lineDiff } from '@tilewright/assistant';
import { store } from '../app/store';
import { assistantFiles } from '../project/assistant-files';
import { fail, requireEditing, type Proposal } from './tool-core';

function editablePath(raw: string): string {
  const clean = cleanEditablePath(raw);
  if (/^assets\/scripts(?:\/|$)/i.test(clean)) return fail('Use write_script to edit game behavior source.');
  if (/^(?:project\.json$|project\.before-.*\.json$|scenes\/|assets\/(?:dialogues|cutscenes|prefabs|sprites|plugins|mocap|tiles|audio|screens)(?:\/|$))/i.test(clean)) {
    return fail('Use the corresponding Tilewright editor tool for engine-managed files.');
  }
  const kind = fileKind(clean);
  if (kind !== 'text' && !/\.(?:txt|md|json|yaml|yml|toml|csv|glsl|vert|frag|wgsl|ts|tsx|js|mjs|css|html|xml)$/i.test(clean)) {
    return fail('This tool edits text files.');
  }
  return clean;
}

export async function prepareProjectWrite(name: string, input: Record<string, unknown>): Promise<Proposal | null> {
  if (name !== 'write_project_file' && name !== 'delete_project_file') return null;
  requireEditing();
  const project = store.state.project;
  const files = assistantFiles(project);
  const file = editablePath(String(input.path));
  const remove = name === 'delete_project_file';
  const next = remove ? undefined : String(input.text);
  const read = (): Promise<string | undefined> => files.read(file).then((text) => {
    if (text.length > 350_000 || text.includes('\u0000') || text.includes('\uFFFD')) return fail('The existing file is too large or is not UTF-8 text.');
    return text;
  }, (e: Error) => {
    if (/ENOENT/.test(e.message)) return undefined;
    throw e;
  });
  const before = await read();
  if (next === before) return fail(remove ? 'The file does not exist.' : 'The file already has that content.');
  let applied = false;
  return {
    tool: name,
    title: `${remove ? 'Delete' : before === undefined ? 'Create' : 'Edit'} ${file}`,
    lines: [`${remove ? 'Remove' : 'Write'} ${file} in the open project.`],
    diff: { name: file, lines: lineDiff(before ?? '', next ?? '') },
    async apply() {
      if (store.state.project?.dir !== project?.dir || store.state.mode !== 'edit' || await read() !== before) {
        return fail('The file or editor changed. Request the edit again.');
      }
      if (next === undefined) await files.remove(file);
      else await files.write(file, next);
      applied = true;
      return `${remove ? 'Deleted' : 'Saved'} ${file}.`;
    },
    async undo() {
      if (!applied || store.state.project?.dir !== project?.dir || store.state.mode !== 'edit' || await read() !== next) return false;
      if (before === undefined) await files.remove(file);
      else await files.write(file, before);
      applied = false;
      return true;
    },
  };
}
