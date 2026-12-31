import apiSource from '@tilewright/behaviors/src/scripting/api.ts?raw';
import physicsTypes from '@tilewright/runtime/src/render3d/physics-api3d.ts?raw';

/** Declarations for the scripting API, as global (ambient) types so scripts need no imports. */
export function engineTypes(): string {
  const body = [physicsTypes, apiSource].join('\n').replace(/\r\n?/g, '\n').replace(/^import type .*\n/gm, '').replace(/^export /gm, '');
  return `${body}\n/** Describe a script: its settings, signals, and what it does each update. Use as \`export default defineScript({ ... })\`. */\ndeclare function defineScript(def: ScriptDef): ScriptDef;\n/** Messages written here appear in the editor's Console. */\ndeclare const console: { log(...v: unknown[]): void; info(...v: unknown[]): void; warn(...v: unknown[]): void; error(...v: unknown[]): void };\n`;
}
