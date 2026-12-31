const pending = new Map<string, Promise<void>>();

/** Serialize style-guide changes from this editor. External writers still use independent file operations. */
export async function queueStyleGuideWrite<T>(projectDirectory: string, update: () => Promise<T>): Promise<T> {
  const write = (pending.get(projectDirectory) ?? Promise.resolve()).then(update);
  const settled = write.then(() => undefined, () => undefined);
  pending.set(projectDirectory, settled);
  try {
    return await write;
  } finally {
    if (pending.get(projectDirectory) === settled) pending.delete(projectDirectory);
  }
}
