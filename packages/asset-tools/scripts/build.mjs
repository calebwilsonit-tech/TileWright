// Bundles the command line tool into dist/cli.mjs and puts the Blender scripts beside it.
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({ entryPoints: [path.join(root, 'src/cli.ts')], bundle: true, platform: 'node', format: 'esm', outfile: path.join(root, 'dist/cli.mjs'), logLevel: 'warning' });
await cp(path.join(root, 'py'), path.join(root, 'dist/py'), { recursive: true, filter: (f) => !f.includes('__pycache__') });
