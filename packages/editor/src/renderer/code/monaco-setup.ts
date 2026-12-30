import { exposeForTests } from '../project/api';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import apiSource from '@tilewright/behaviors/src/scripting/api.ts?raw';
import physicsTypes from '@tilewright/runtime/src/render3d/physics-api3d.ts?raw';

/** Declarations for the scripting API, as global (ambient) types so scripts need no imports. */
export function engineTypes(): string {
  const body = [physicsTypes, apiSource].join('\n').replace(/\r\n?/g, '\n').replace(/^import type .*\n/gm, '').replace(/^export /gm, '');
  return `${body}\n/** Describe a script: its settings, signals, and what it does each update. Use as \`export default defineScript({ ... })\`. */\ndeclare function defineScript(def: ScriptDef): ScriptDef;\n/** Messages written here appear in the editor's Console. */\ndeclare const console: { log(...v: unknown[]): void; info(...v: unknown[]): void; warn(...v: unknown[]): void; error(...v: unknown[]): void };\n`;
}

const scriptCompilerOptions: monaco.typescript.CompilerOptions = {
  target: monaco.typescript.ScriptTarget.ESNext,
  module: monaco.typescript.ModuleKind.ESNext,
  strict: true,
  noEmit: true,
  allowNonTsExtensions: true,
  lib: ['es2022'],
};

export function createScriptCheckWorker(): monaco.editor.MonacoWebWorker<monaco.typescript.TypeScriptWorker> {
  const worker = new TsWorker();
  // Initialize Monaco's dedicated TS worker with engine declarations and the same compiler options as Code.
  const lib = 'file:///tilewright/api.d.ts';
  worker.postMessage('ignore');
  worker.postMessage({ compilerOptions: scriptCompilerOptions, extraLibs: { [lib]: { content: engineTypes(), version: 1 } } });
  return monaco.editor.createWebWorker({ worker });
}

let ready = false;

/** Set up Monaco once: its background workers, the TypeScript options, and the engine's API types. */
export function setupMonaco(): typeof monaco {
  if (ready) return monaco;
  ready = true;
  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker(_id: string, label: string): Worker {
      return label === 'typescript' || label === 'javascript' ? new TsWorker() : new EditorWorker();
    },
  };
  const ts = monaco.typescript.typescriptDefaults;
  ts.setCompilerOptions(scriptCompilerOptions);
  ts.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  ts.addExtraLib(engineTypes(), 'file:///tilewright/api.d.ts');
  exposeForTests('__monaco', monaco);
  monaco.editor.defineTheme('tilewright-dark', { base: 'vs-dark', inherit: true, rules: [], colors: {} });
  return monaco;
}

export type Monaco = typeof monaco;
