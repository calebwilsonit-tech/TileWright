import ts from 'typescript';
import { prepareScript, tsTranspiler } from '@tilewright/behaviors';
import type { ScriptsBundle } from '@tilewright/exporter';
import { engineTypes } from './engine-types';
import type { ScriptProblemEntry } from './script-manager';

// Browser-only compiler host. Never ask the OS or network to resolve a project import.
const libs = import.meta.glob<string>('../../../../../node_modules/typescript/lib/lib.{es5,es201?,es202[0-2],decorators}*.d.ts', { eager: true, query: '?raw', import: 'default' });
const library = new Map(Object.entries(libs).map(([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text]));
library.set('engine.d.ts', engineTypes());
const transpiler = tsTranspiler(ts as unknown as Parameters<typeof tsTranspiler>[0]);

export function compileProject(scripts: ReadonlyMap<string, string>, helpers: ReadonlyMap<string, string>, breakpoints: Readonly<Record<string, number[]>> = {}) {
  const sources = new Map(helpers);
  for (const [name, source] of scripts) sources.set(`${name}.script.ts`, source);
  const resolve = (specifier: string): string | undefined => {
    if (!/^\.\/[^/\\:?#]+$/.test(specifier)) return;
    const file = specifier.slice(2);
    return [file, file + '.ts', file + '.script.ts'].find((candidate) => sources.has(candidate));
  };
  const files = new Map([...library, ...sources]);
  const host: ts.CompilerHost = {
    getSourceFile(name, target) {
      const text = files.get(name);
      return text === undefined ? undefined : ts.createSourceFile(name, text, target);
    },
    getDefaultLibFileName: () => 'lib.es2022.d.ts',
    fileExists: (name) => files.has(name),
    readFile: (name) => files.get(name),
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    writeFile() {},
    resolveModuleNames: (names) => names.map((name) => {
      const file = resolve(name);
      return file ? { resolvedFileName: file, extension: ts.Extension.Ts } : undefined;
    }),
  };
  const program = ts.createProgram(['engine.d.ts', ...sources.keys()], {
    strict: true, noEmit: true, skipLibCheck: true, types: [], noUncheckedSideEffectImports: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true, moduleDetection: ts.ModuleDetectionKind.Force,
  }, host);
  const checker = program.getTypeChecker();
  const imported = new Set<string>();
  for (const file of sources.keys()) {
    for (const statement of program.getSourceFile(file)!.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const target = resolve(specifier.text);
      if (target && target !== file) imported.add(target);
    }
  }
  const problems: ScriptProblemEntry[] = [];
  const unplaced: Record<string, number[]> = {};
  const bundle: ScriptsBundle = { format: 1, scripts: Object.create(null), helpers: Object.create(null) };
  for (const [file, source] of sources) {
    const script = file.replace(/\.script\.ts$/, '');
    const sf = program.getSourceFile(file)!;
    const report = (start: number, message: string) => problems.push({ script, line: sf.getLineAndCharacterOfPosition(start).line + 1, message });
    for (const d of [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)]) {
      report(d.start ?? 0, `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`);
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) report(node.getStart(sf), 'Use a static relative import from assets/scripts.');
      ts.forEachChild(node, visit);
    };
    visit(sf);
    const prepared = prepareScript(file, source, transpiler, breakpoints[script] ?? []);
    if (prepared.unplaced.length) unplaced[script] = prepared.unplaced;
    const { js, map } = prepared.use;
    // Record literal ranges after type-only imports disappear. Replacing only those ranges
    // keeps comments, string contents and source-map line numbers intact.
    const emitted = ts.createSourceFile('module.js', js, ts.ScriptTarget.ES2022);
    const imports = [];
    for (const statement of emitted.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const spec = statement.moduleSpecifier;
      if (!spec || !ts.isStringLiteral(spec)) continue;
      const target = resolve(spec.text);
      if (!target) {
        report(0, `Cannot import "${spec.text}". Use a relative file in assets/scripts.`);
        continue;
      }
      imports.push({ start: spec.getStart(emitted), end: spec.end, file: target });
    }
    const module = { js, map, imports };
    const symbol = checker.getSymbolAtLocation(sf);
    const exports = symbol && checker.getExportsOfModule(symbol);
    const hasDefault = exports?.some((e) => e.name === 'default');
    if (helpers.has(file) || (imported.has(file) && exports?.length && !hasDefault)) {
      bundle.helpers![file] = module;
    } else {
      if (!hasDefault) report(0, 'A script must end with `export default defineScript({ ... })`.');
      bundle.scripts[script] = module;
    }
  }
  return { bundle, problems, unplaced };
}
