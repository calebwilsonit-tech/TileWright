import { applyImport, decodeFile, type ImportResult, type Pack, type ProjectContents } from './pack';

/** Install a validated model pack without ever overwriting another file. */
export async function copyLibraryModel(
  pack: Pack,
  have: ProjectContents,
  resolution: 'rename' | 'skip',
  writeNew: (path: string, bytes: Uint8Array) => Promise<boolean>,
): Promise<ImportResult> {
  const source = pack.files[0];
  const bytes = source && decodeFile(source);
  if (!bytes || typeof bytes === 'string') throw new Error('A model pack needs a binary GLB.');
  const files = new Set(have.files);
  for (let attempt = 0; attempt < 32; attempt++) {
    const planned = applyImport(pack, { ...have, files }, resolution);
    const model = planned.files[0];
    if (!model || await writeNew(model.path, bytes)) return planned;
    // Another process claimed the name after the list was read. Respect the same resolution on retry.
    files.add(model.path);
  }
  throw new Error('Could not find an available model file name.');
}
