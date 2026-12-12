import { MocapClipSchema, type MocapClip } from '@tilewright/runtime';
import { api, joinPath } from './api';

export const MOCAP_DIR = ['assets', 'mocap'] as const;
export const MODELS_DIR = ['assets', 'models'] as const;

export function safeClipName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'mocap-clip';
}

export async function loadMocapClips(projectDir: string): Promise<MocapClip[]> {
  const dir = joinPath(projectDir, ...MOCAP_DIR);
  const exists = await api().fs.exists(dir).catch(() => false);
  if (!exists) return [];
  const files = await api().fs.list(dir).catch(() => [] as (string | { name: string })[]);
  const clips: MocapClip[] = [];
  for (const entry of files) {
    const f = typeof entry === 'string' ? entry : entry.name;
    if (!f.endsWith('.mocap.json')) continue;
    try {
      const text = await api().fs.read(joinPath(dir, f));
      const parsed = MocapClipSchema.safeParse(JSON.parse(text));
      if (parsed.success) clips.push(parsed.data);
    } catch {
      // skip unreadable clip files
    }
  }
  return clips;
}

export async function saveMocapClip(projectDir: string, clip: MocapClip): Promise<MocapClip> {
  const normalized: MocapClip = MocapClipSchema.parse({
    ...clip,
    name: safeClipName(clip.name),
  });
  const file = joinPath(projectDir, ...MOCAP_DIR, `${normalized.name}.mocap.json`);
  await api().fs.write(file, JSON.stringify(normalized, null, 2));
  return normalized;
}

export async function deleteMocapClip(projectDir: string, name: string): Promise<void> {
  const file = joinPath(projectDir, ...MOCAP_DIR, `${safeClipName(name)}.mocap.json`);
  await api().fs.remove(file).catch(() => undefined);
}

export async function listModels3D(projectDir: string): Promise<string[]> {
  const dir = joinPath(projectDir, ...MODELS_DIR);
  const exists = await api().fs.exists(dir).catch(() => false);
  if (!exists) return [];
  const files = await api().fs.list(dir).catch(() => [] as (string | { name: string })[]);
  return files
    .map((entry) => (typeof entry === 'string' ? entry : entry.name))
    .filter((f) => /\.(glb|gltf|vrm)$/i.test(f))
    .map((f) => `assets/models/${f}`)
    .sort();
}

export async function importModel3DFile(projectDir: string): Promise<string | null> {
  const picked = await api().importFile('Import 3D Model (.glb, .gltf, .vrm)', ['glb', 'gltf', 'vrm']);
  if (!picked) return null;
  const safeName = picked.name.replace(/[^A-Za-z0-9._-]+/g, '_');
  const dest = joinPath(projectDir, ...MODELS_DIR, safeName);
  await api().fs.writeBinary(dest, picked.bytes);
  return `assets/models/${safeName}`;
}
