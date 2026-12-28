import { homedir } from 'node:os';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { checkToolInput, TOOLS, toolDefinitions } from '../../../assistant/src/tools';
import { MCP_TIMEOUT_MS, type BridgeRequest, type ExternalTool } from '../shared/mcp';
import { newToken, readSession } from './session';
import { HEADLESS_TOOLS, openHeadless } from './headless';

export function mcpOutput(out: { content: unknown; isError?: boolean }): CallToolResult {
  const content: CallToolResult['content'] = [];
  for (const block of Array.isArray(out.content) ? out.content : [out.content]) {
    if (typeof block === 'string') content.push({ type: 'text', text: block });
    else if (block?.type === 'text' && typeof block.text === 'string') content.push({ type: 'text', text: block.text });
    else if (block?.type === 'image' && block.source?.type === 'base64') {
      content.push({ type: 'image', mimeType: block.source.media_type, data: block.source.data });
    } else if (block?.type === 'document' && block.source?.type === 'base64') {
      content.push({ type: 'resource', resource: { uri: 'tilewright://project/document', mimeType: block.source.media_type, blob: block.source.data } });
    } else if (block !== undefined) content.push({ type: 'text', text: JSON.stringify(block) });
  }
  return { content, ...(out.isError ? { isError: true } : {}) };
}

const definitions = toolDefinitions().map((t, i) => ({ ...t, kind: TOOLS[i]!.kind }));

function asMcpTool(t: ExternalTool): Tool {
  return { name: t.name, description: t.description, inputSchema: { ...t.input_schema, type: 'object' }, annotations: { readOnlyHint: t.kind === 'read' && t.name !== 'plan_step' } };
}

function defaultFile(): string {
  const config = process.platform === 'win32' ? process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming')
    : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(config, 'Tilewright', 'mcp', 'session.json');
}

async function stdio(): Promise<void> {
  const option = process.argv.slice(2);
  if (option.length && (option.length !== 2 || !option[1] || !['--session', '--project'].includes(option[0]!))) {
    throw new Error('Usage: node tilewright-mcp.cjs [--session /path/to/session.json | --project /path/to/project]');
  }
  const headless = option[0] === '--project' ? await openHeadless(option[1]!) : null;
  const file = option[0] === '--session' ? option[1]! : defaultFile();
  const client = newToken();
  const bridge = async <T>(req: BridgeRequest, signal: AbortSignal): Promise<T> => {
    const session = await readSession(file).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') throw new Error('Start Tilewright with --enable-mcp and open a project. Use --session for a custom editor profile.');
      throw e;
    });
    const reply = await fetch(`http://127.0.0.1:${session.port}/tool`, {
      method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(req), signal: AbortSignal.any([signal, AbortSignal.timeout(MCP_TIMEOUT_MS + 1000)]),
    }).catch((e: Error) => {
      if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
      throw new Error('Could not reach Tilewright. Start the editor with --enable-mcp and open a project.');
    });
    if (reply.status === 401) throw new Error('Tilewright has a new session. Retry the call.');
    if (reply.status === 429) throw new Error('Tilewright is handling too many MCP requests. Retry after the pending calls finish.');
    const { data, error } = await reply.json() as { data: T; error?: string };
    if (!reply.ok) throw new Error(error ?? 'The editor rejected the request.');
    return data;
  };
  const server = new Server({ name: 'tilewright', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async (_req, { signal }) => {
    if (headless) return { tools: definitions.filter((t) => HEADLESS_TOOLS.has(t.name)).map(asMcpTool) };
    const extra = await bridge<ExternalTool[]>({ method: 'list' }, signal).catch(() => []);
    const names = new Set(definitions.map((t) => t.name));
    return { tools: [...definitions, ...extra.filter((t) => !names.has(t.name))].map(asMcpTool) };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      if (headless) {
        if (!HEADLESS_TOOLS.has(params.name)) throw new Error('This tool needs the running editor. Connect in live mode.');
        const checked = checkToolInput(params.name, params.arguments);
        if (!checked.ok) throw new Error(checked.message);
        return mcpOutput(await headless(params.name, checked.value));
      }
      return mcpOutput(await bridge({ method: 'call', client, name: params.name, args: params.arguments ?? {} }, signal));
    } catch (e) {
      return mcpOutput({ isError: true, content: e instanceof Error ? e.message : String(e) });
    }
  });
  await server.connect(new StdioServerTransport());
}

void stdio().catch((e: Error) => {
  process.stderr.write(`Tilewright MCP: ${e.message}\n`);
  process.exitCode = 1;
});
