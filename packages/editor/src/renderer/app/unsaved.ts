export type UnsavedChoice = 'save' | 'discard' | 'cancel';

export async function resolveUnsaved(
  files: string[],
  ask: (detail: string) => Promise<UnsavedChoice>,
  save: () => Promise<boolean>,
  discard: () => Promise<void>,
): Promise<boolean> {
  if (!files.length) return true;
  const choice = await ask(files.join(', '));
  if (choice === 'save') return save();
  if (choice === 'cancel') return false;
  await discard();
  return true;
}
