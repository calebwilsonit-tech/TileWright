import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { root } from './helpers';

/** An outside AI for the tests: a real MCP client over stdio, and the person who approves what it asks for. */

export const MCP_FLAGS = ['--enable-mcp', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const cli = path.join(root, 'packages/editor/dist/main/tilewright-mcp.cjs');
export const words = (result: CallToolResult): string => result.content.flatMap((c) => c.type === 'text' ? [c.text] : []).join('\n');
export const parse = (result: CallToolResult) => {
  expect(result.isError, words(result)).toBeFalsy();
  return JSON.parse(words(result));
};
export const call = (client: Client, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
  client.callTool({ name, arguments: args }, undefined, { timeout: 90_000, signal }) as Promise<CallToolResult>;

export async function connect(args: string[]): Promise<Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = new Client({ name: 'tilewright-e2e', version: '1.0.0' });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, ...args] }), { timeout: 25_000 });
      // a project that has only just been opened: its editor takes a moment to listen
      if (args.includes('--session')) await expect.poll(async () => words(await call(client, 'list_garments')), { timeout: 30_000 }).not.toContain('Open a project');
      return client;
    } catch (error) {
      lastError = error;
      await client.close().catch(() => undefined);
    }
  }
  throw lastError;
}

export async function waitForSession(app: ElectronApplication, profile: string): Promise<string> {
  // Playwright launches Electron through a command shell on Windows.
  const { pid, userData } = await app.evaluate(({ app }) => ({ pid: process.pid, userData: app.getPath('userData') }));
  const file = path.join(profile, 'mcp', `session-${pid}.json`);
  await expect.poll(() => access(file).then(() => true, () => false), {
    message: `MCP session at ${file} (Electron user data: ${userData})`,
    timeout: 20_000,
  }).toBe(true);
  return file;
}

export function sessionFile(app: ElectronApplication, profile: string): string {
  return path.join(profile, 'mcp', `session-${app.process().pid}.json`);
}

export function pending(page: Page, title: string) {
  return page.locator('[data-testid="proposal"][data-status="pending"]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

export async function approve(client: Client, page: Page, name: string, args: Record<string, unknown>, title: string): Promise<CallToolResult> {
  const result = call(client, name, args);
  // a failed click below closes the client, which rejects this call too: the click's own error is the one to report
  void result.catch(() => undefined);
  // refused before anybody was asked: say why, instead of waiting for a card that never comes
  await Promise.race([pending(page, title).getByTestId('proposal-apply').click(), result.then((r) => expect(r.isError, words(r)).toBeFalsy())]);
  const output = await result;
  expect(output.isError, words(output)).toBeFalsy();
  return output;
}
