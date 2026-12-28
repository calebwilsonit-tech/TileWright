// The Python scripts the asset tools run inside Blender go beside the main process.
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const editor = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await cp(path.resolve(editor, '../asset-tools/py'), path.join(editor, 'dist/main/py'), { recursive: true, filter: (f) => !f.includes('__pycache__') });
