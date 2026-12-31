import { loadCompiledScript, scriptPrelude, type LoadedScript } from '@tilewright/behaviors';
import type { ScriptsBundle } from '@tilewright/exporter';

/** Link a project in memory. One URL per file lets the ES module loader evaluate shared imports only once. */
export async function loadBundle(bundle: ScriptsBundle, names = Object.keys(bundle.scripts)) {
  const modules = new Map(Object.entries(bundle.helpers ?? {}));
  for (const [name, mod] of Object.entries(bundle.scripts)) modules.set(`${name}.script.ts`, mod);
  const urls = new Map<string, string>();
  const visiting = new Set<string>();
  function link(file: string): string {
    const known = urls.get(file);
    if (known) return known;
    if (visiting.has(file)) throw new Error(`Circular script import: ${[...visiting, file].join(' -> ')}`);
    const mod = modules.get(file);
    if (!mod) throw new Error(`Missing compiled script "${file}".`);
    visiting.add(file);
    try {
      let js = mod.js;
      for (const { start, end, file: dep } of [...(mod.imports ?? [])].reverse()) {
        js = js.slice(0, start) + JSON.stringify(link(dep)) + js.slice(end);
      }
      const source = scriptPrelude('assets/scripts/' + file) + js;
      const url = typeof document === 'undefined'
        ? 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
        : URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      urls.set(file, url);
      return url;
    } finally {
      visiting.delete(file);
    }
  }
  const loaded: LoadedScript[] = [];
  const problems: { script: string; line: number; message: string }[] = [];
  const seen = new Set<string>();
  try {
    for (const name of names) {
      const file = `${name}.script.ts`;
      const mod = modules.get(file);
      const result = await loadCompiledScript('assets/scripts/' + file, mod?.map, () => import(/* @vite-ignore */ link(file)));
      for (const problem of result.problems) problems.push({ script: name, ...problem });
      if (!result.loaded) continue;
      const display = result.loaded.def.name?.trim() || name;
      if (seen.has(display)) problems.push({ script: name, line: 0, message: `Two scripts are both called "${display}". Give one a different name.` });
      else loaded.push(result.loaded);
      seen.add(display);
    }
  } finally {
    for (const url of urls.values()) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  return { loaded, problems };
}
