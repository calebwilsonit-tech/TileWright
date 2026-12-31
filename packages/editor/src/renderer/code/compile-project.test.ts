import { expect, it } from 'vitest';
import { ScriptsBundleSchema } from '@tilewright/exporter';
import { loadBundle } from '../../script-bundle';
import { compileProject } from './compile-project';

it('links TypeScript, re-exports and script imports once in a serialized player bundle', async () => {
  const { bundle, problems } = compileProject(new Map([
    ['A', "import { next } from './lib.script'; export default defineScript({ name: 'A' + next() });"],
    ['B', "import { next } from './helper.ts'; export default defineScript({ name: 'B' + next() });"],
    ['lib', "export { next } from './helper';"],
  ]), new Map([['helper.ts', 'let i = 0; export function next(): number { return Math.max(++i, 1); }']]));
  expect(problems).toEqual([]);
  const result = await loadBundle(ScriptsBundleSchema.parse(JSON.parse(JSON.stringify(bundle))));
  expect(result.problems).toEqual([]);
  expect(result.loaded.map((script) => script.def.name)).toEqual(['A1', 'B2']);
});

it('checks engine types, standard library and imported types before executing any code', () => {
  const { problems } = compileProject(new Map([['Bad', `import { n } from './lib';
const a: string = n;
export default defineScript({ start(me, game) {
  me.nope();
  game.nonExistentMethod();
  const set = new Set<number>([Math.abs(n)]);
  game.vars.ok = set.has(1);
} });`]]), new Map([['lib.ts', 'export const n = 3;']]));
  expect(problems.map((p) => p.line)).toEqual([2, 4, 5]);
  expect(problems[1]?.message).toContain('nope');
});

it('reports a missing default for a standalone behaviour with only named exports', () => {
  const { problems } = compileProject(new Map([['Walk', 'export const speed = 4;']]), new Map());
  expect(problems).toEqual([
    { script: 'Walk', line: 1, message: 'A script must end with `export default defineScript({ ... })`.' },
  ]);
});

it('rejects cycles, dynamic imports, side-effect traversal and network imports', async () => {
  const { bundle, problems } = compileProject(new Map([['A', "import './B'; export default defineScript({});"], ['B', "import './A'; export default defineScript({});"]]), new Map());
  expect(problems).toEqual([]);
  expect((await loadBundle(bundle)).problems[0]?.message).toContain('Circular script import');
  const invalid = compileProject(new Map([['Bad', "import '../bad';\nimport 'https://example.invalid/lib';\nvoid import('./Bad');"]]), new Map());
  expect(invalid.problems.map((p) => p.line)).toEqual(expect.arrayContaining([1, 2, 3]));
});
