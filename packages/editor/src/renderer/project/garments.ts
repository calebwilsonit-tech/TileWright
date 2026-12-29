import { readGarment, rememberGarment, type GarmentData } from '@tilewright/runtime';
import { api, joinPath } from './api';

export interface ProjectGarment {
  /** Its file, from the project folder: what an object's outfit lists. */
  path: string;
  data: GarmentData;
}

/** The clothes of a project. A file that is no garment, or half written, is left out. */
export async function listGarments(projectDir: string): Promise<ProjectGarment[]> {
  const dir = joinPath(projectDir, 'assets', 'garments');
  if (!(await api().fs.exists(dir).catch(() => false))) return [];
  const files = await api().fs.list(dir).catch(() => []);
  const found = await Promise.all(files.filter((f) => /\.garment\.json$/i.test(f.name)).map(async (f) => {
    try {
      const data = readGarment(JSON.parse(await api().fs.read(joinPath(dir, f.name))));
      return data && { path: `assets/garments/${f.name}`, data };
    } catch {
      return null;
    }
  }));
  const garments = found.filter((g) => g !== null).sort((a, b) => a.path.localeCompare(b.path));
  for (const g of garments) rememberGarment(g.path, g.data);
  return garments;
}
