import type { ToolOutput } from '@tilewright/assistant';
import { store } from '../app/store';
import { assistantFiles } from '../project/assistant-files';
import { SCRIPT_DIR, scriptPath } from '../project/scripts';
import { fail, json } from './tool-core';

interface DiagnosticMessage {
  messageText: string;
  next?: DiagnosticMessage[];
}

function format(message: string | DiagnosticMessage): string {
  return typeof message === 'string' ? message : [message.messageText, ...(message.next ?? []).map(format)].join(' ');
}

/** The same TypeScript options and engine declarations as the Code workspace. The compiler only sees virtual files. */
export async function typecheckScripts(input: Record<string, unknown>): Promise<ToolOutput> {
  const files = assistantFiles();
  const disk = await files.list(SCRIPT_DIR).catch((e: Error) => {
    if (/ENOENT/.test(e.message)) return [];
    throw e;
  });
  const names = new Set(disk.filter((entry) => !entry.dir && entry.name.endsWith('.script.ts')).map((entry) => entry.name.slice(0, -10)));
  const sources = await Promise.all([...names].slice(0, 250).map(async (name) => {
    const path = scriptPath(name);
    await files.check(path);
    return { name, source: store.scriptSource(name) ?? await files.read(path) };
  }));
  if (typeof input.name === 'string' && !sources.some((item) => item.name === input.name)) return fail(`No script named "${input.name}" is available to check.`);
  if (!sources.length) return { content: json({ scriptsChecked: 0, total: 0, diagnostics: [] }) };
  const { createScriptCheckWorker, setupMonaco } = await import('../code/monaco-setup');
  const monaco = setupMonaco();
  const prefix = `file:///tilewright-check/${crypto.randomUUID()}`;
  const models = sources.map(({ name, source }) => ({
    name, model: monaco.editor.createModel(source, 'plaintext', monaco.Uri.parse(`${prefix}/${encodeURIComponent(name)}.script.ts`)),
  }));
  const isolated = createScriptCheckWorker();
  try {
    const worker = await isolated.withSyncedResources(models.map(({ model }) => model.uri));
    const diagnostics = (await Promise.all(models.filter(({ name }) => !input.name || name === input.name).map(async ({ name, model }) => {
      const file = model.uri.toString();
      const [syntax, semantic] = await Promise.all([worker.getSyntacticDiagnostics(file), worker.getSemanticDiagnostics(file)]);
      return [...syntax, ...semantic].map((problem) => {
        const pos = model.getPositionAt(problem.start ?? 0);
        return { script: name, line: pos.lineNumber, column: pos.column, code: problem.code, category: ['warning', 'error', 'suggestion', 'message'][problem.category], message: format(problem.messageText) };
      });
    }))).flat();
    const offset = Number(input.offset ?? 0);
    return { content: json({ scriptsChecked: models.length, ...(names.size > models.length ? { omittedScripts: names.size - models.length } : {}), total: diagnostics.length, offset, diagnostics: diagnostics.slice(offset, offset + Number(input.limit ?? 50)) }) };
  } finally {
    isolated.dispose();
    for (const { model } of models) model.dispose();
  }
}
