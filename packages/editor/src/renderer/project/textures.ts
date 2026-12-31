import { C3D, type EntityData, type Material3D, type Mesh3D } from '@tilewright/runtime';
import type { Problem } from '../model/validate';
import { api, joinPath } from './api';

export type MaterialTextureSlotKey =
  | 'textureAsset'
  | 'emissiveMapAsset'
  | 'normalMapAsset'
  | 'roughnessMapAsset'
  | 'metalnessMapAsset'
  | 'aoMapAsset';

export const PBR_TEXTURE_SLOTS: readonly { key: MaterialTextureSlotKey; label: string; action: string }[] = [
  { key: 'textureAsset', label: 'Albedo texture', action: 'Set albedo map' },
  { key: 'emissiveMapAsset', label: 'Emissive map', action: 'Set emissive map' },
  { key: 'normalMapAsset', label: 'Normal map', action: 'Set normal map' },
  { key: 'roughnessMapAsset', label: 'Roughness map', action: 'Set roughness map' },
  { key: 'metalnessMapAsset', label: 'Metalness map', action: 'Set metalness map' },
  { key: 'aoMapAsset', label: 'AO map', action: 'Set AO map' },
];

const TEXTURE_EXT = /\.(png|jpe?g|webp|bmp)$/i;
const TEXTURE_DIRS = [
  ['assets'],
  ['assets', 'textures'],
  ['assets', 'avatars'],
  ['assets', 'sprites'],
  ['assets', 'models'],
] as const;

/** Normalize a relative project asset path (returns null if empty or traverses outside the project). */
export function normalizeRelativeAssetPath(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) return null;
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
}

/** Collect all unique texture map paths referenced by 3D mesh materials in a scene. */
export function collectMaterialTexturePaths(entities: readonly EntityData[]): string[] {
  const seen = new Set<string>();
  for (const e of entities) {
    const mesh = e.components[C3D.Mesh3D] as Mesh3D | undefined;
    const mat = mesh?.material as Partial<Material3D> | undefined;
    if (!mat) continue;
    for (const slot of PBR_TEXTURE_SLOTS) {
      const raw = mat[slot.key];
      if (typeof raw === 'string' && raw.trim()) seen.add(raw.trim());
    }
  }
  return [...seen].sort();
}

/** Build actionable scene problems for every missing PBR texture referenced by a 3D mesh. */
export function findMissingMaterialProblems(
  entities: readonly EntityData[],
  missingPaths: ReadonlySet<string>,
): Problem[] {
  if (missingPaths.size === 0) return [];
  const out: Problem[] = [];
  for (const e of entities) {
    const mesh = e.components[C3D.Mesh3D] as Mesh3D | undefined;
    const mat = mesh?.material as Partial<Material3D> | undefined;
    if (!mat) continue;
    const t = e.components.transform as { x: number; y: number; h: number } | undefined;
    const t3 = e.components[C3D.Transform3D] as { x: number; z: number } | undefined;
    const target = t
      ? { kind: 'entity' as const, id: e.id, x: t.x, y: t.y }
      : t3
        ? { kind: 'entity' as const, id: e.id, x: t3.x, y: t3.z }
        : undefined;
    for (const slot of PBR_TEXTURE_SLOTS) {
      const raw = typeof mat[slot.key] === 'string' ? mat[slot.key]!.trim() : '';
      if (!raw) continue;
      const norm = normalizeRelativeAssetPath(raw);
      if (!norm || missingPaths.has(raw) || missingPaths.has(norm)) {
        out.push({
          id: `missing-tex-${e.id}-${slot.key}`,
          severity: 'error',
          message: `"${e.name}" references missing ${slot.label.toLowerCase()} "${raw}". Relink or import the texture file.`,
          target,
        });
      }
    }
  }
  return out;
}

/** List image texture assets present in common project asset folders. */
export async function listProjectTextures(projectDir: string): Promise<string[]> {
  const found = new Set<string>();
  for (const segments of TEXTURE_DIRS) {
    const dir = joinPath(projectDir, ...segments);
    const exists = await api().fs.exists(dir).catch(() => false);
    if (!exists) continue;
    const entries = await api().fs.list(dir).catch(() => [] as { name: string; dir: boolean }[]);
    const prefix = segments.join('/');
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name;
      const isDir = typeof entry === 'string' ? false : entry.dir;
      if (!isDir && TEXTURE_EXT.test(name)) {
        found.add(`${prefix}/${name}`);
      }
    }
  }
  return [...found].sort();
}

/** Check which referenced relative texture paths do not exist on disk in the project folder. */
export async function checkMissingTexturePaths(projectDir: string, paths: readonly string[]): Promise<Set<string>> {
  const missing = new Set<string>();
  await Promise.all(
    paths.map(async (raw) => {
      const norm = normalizeRelativeAssetPath(raw);
      if (!norm) {
        missing.add(raw);
        return;
      }
      const full = joinPath(projectDir, ...norm.split('/'));
      const ok = await api().fs.exists(full).catch(() => false);
      if (!ok) {
        missing.add(raw);
        missing.add(norm);
      }
    }),
  );
  return missing;
}

/** Prompt the user to pick an image file and copy it into `assets/textures/`. */
export async function importTextureFile(projectDir: string): Promise<string | null> {
  const picked = await api().importFile('Import PBR Texture Image', ['png', 'jpg', 'jpeg', 'webp']);
  if (!picked) return null;
  const safeName = picked.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'texture.png';
  const writer = api().fs.writeBinaryNew;
  if (!writer) throw new Error('Safe texture import is unavailable.');
  const dot = safeName.lastIndexOf('.');
  const stem = dot > 0 ? safeName.slice(0, dot) : safeName;
  const ext = dot > 0 ? safeName.slice(dot) : '';
  for (let i = 0; i < 10000; i++) {
    const name = i === 0 ? safeName : `${stem}-${i}${ext}`;
    if (await writer(joinPath(projectDir, 'assets', 'textures', name), picked.bytes)) return `assets/textures/${name}`;
  }
  throw new Error('Could not find an available texture name.');
}
