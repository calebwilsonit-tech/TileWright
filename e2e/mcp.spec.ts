import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { toolDefinitions } from '../packages/assistant/src/tools';
import { launchEditor, root } from './helpers';

const flags = ['--enable-mcp', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const cli = path.join(root, 'packages/editor/dist/main/tilewright-mcp.cjs');
const words = (result: CallToolResult): string => result.content.flatMap((c) => c.type === 'text' ? [c.text] : []).join('\n');
const parse = (result: CallToolResult) => {
  expect(result.isError, words(result)).toBeFalsy();
  return JSON.parse(words(result));
};
const call = (client: Client, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
  client.callTool({ name, arguments: args }, undefined, { timeout: 90_000, signal }) as Promise<CallToolResult>;

async function connect(args: string[]): Promise<Client> {
  const client = new Client({ name: 'tilewright-e2e', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, ...args] }));
  return client;
}

async function create3D(page: Page): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('MCP Scene');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await expect(page.getByTestId('editor-shell')).toBeVisible();
  await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible();
}

function pending(page: Page, title: string) {
  return page.locator('[data-testid="proposal"][data-status="pending"]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
}

async function approve(client: Client, page: Page, name: string, args: Record<string, unknown>, title: string): Promise<CallToolResult> {
  const result = call(client, name, args);
  await pending(page, title).getByTestId('proposal-apply').click();
  const output = await result;
  expect(output.isError, words(output)).toBeFalsy();
  return output;
}

function png(result: CallToolResult): Buffer {
  expect(result.isError, words(result)).toBeFalsy();
  const img = result.content.find((c) => c.type === 'image');
  expect(img?.mimeType).toBe('image/png');
  const bytes = Buffer.from(img?.data ?? '', 'base64');
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(bytes.readUInt32BE(16)).toBeGreaterThan(200);
  expect(bytes.readUInt32BE(20)).toBeGreaterThan(100);
  return bytes;
}

test('real stdio MCP client edits, approves, undoes, plays and captures a live Electron 3D scene', async () => {
  test.setTimeout(240_000);
  const { app, page, base, errors, workDir } = await launchEditor(undefined, {}, flags);
  let mcp: Client | undefined;
  let offline: Client | undefined;
  try {
    await create3D(page);
    const dir = path.join(workDir, 'MCP Scene');
    const session = path.join(base, 'userdata', 'mcp', 'session.json');
    await expect.poll(() => readFile(session, 'utf8').then(() => true, () => false)).toBe(true);
    const client = mcp = await connect(['--session', session]);
    const { tools } = await client.listTools();
    for (const def of toolDefinitions()) expect(tools.find((t) => t.name === def.name)).toMatchObject({ description: def.description, inputSchema: def.input_schema });
    expect(parse(await call(client, 'project_overview')).project).toBe('MCP Scene');
    const sceneBefore = parse(await call(client, 'list_3d_nodes'));
    const make = call(client, 'create_3d_node', { name: 'MCP Group', transform: { x: 16, y: 0, z: 16 } });
    await expect(pending(page, 'Create 3D node "MCP Group"')).toContainText('Requested by a connected MCP client.');
    expect(parse(await call(client, 'list_3d_nodes')).total).toBe(sceneBefore.total);
    await pending(page, 'Create 3D node "MCP Group"').getByTestId('proposal-apply').click();
    expect(words(await make)).toMatch(/Created "MCP Group" \(e\d+\)/);

    await approve(client, page, 'create_3d_node', {
      name: 'MCP Box', parent: 'MCP Group', transform: { y: 2, ry: 25 },
      mesh: { shape: 'box', w: 2, material: { color: 14713004, roughness: 0.4 } },
      body: { mode: 'kinematic' }, collider: { shape: 'box', w: 2 },
    }, 'Create 3D node "MCP Box"');
    const box = parse(await call(client, 'list_3d_nodes', { target: 'MCP Box' }));
    expect(box).toMatchObject({ transform: { y: 2, ry: 25, parent: expect.stringMatching(/^e/) }, mesh: { material: { roughness: 0.4 } }, body: { mode: 'kinematic' }, collider: { w: 2 } });
    await approve(client, page, 'create_3d_node', {
      name: 'MCP Fill', transform: { x: 15, y: 4, z: 16 }, light: { kind: 'point', intensity: 9 },
      camera: { active: false, projection: 'orthographic' },
    }, 'Create 3D node "MCP Fill"');
    expect(parse(await call(client, 'list_3d_nodes', { target: 'MCP Fill' }))).toMatchObject({ light: { intensity: 9 }, camera: { active: false, projection: 'orthographic' } });
    await approve(client, page, 'update_3d_node', { target: box.id, parent: null, transform: { x: 15, z: 16, y: 1 } }, 'Edit 3D node "MCP Box"');
    expect(parse(await call(client, 'list_3d_nodes', { target: box.id })).transform.parent).toBeUndefined();
    await page.getByTestId('proposal').filter({ hasText: 'Edit 3D node "MCP Box"' }).getByTestId('proposal-undo').click();
    expect(parse(await call(client, 'list_3d_nodes', { target: box.id })).transform).toEqual(box.transform);

    const cycle = await call(client, 'update_3d_node', { target: 'MCP Group', parent: 'MCP Box' });
    expect(cycle.isError).toBe(true);
    expect(words(cycle)).toContain('cycle');
    await page.getByTestId('assistant-permission').selectOption('auto');
    const drop = call(client, 'delete_3d_node', { target: 'MCP Group', recursive: true });
    await expect(pending(page, 'Delete 3D node "MCP Group"')).toContainText('MCP Box');
    await pending(page, 'Delete 3D node "MCP Group"').getByTestId('proposal-reject').click();
    expect(words(await drop)).toContain('rejected');
    expect(parse(await call(client, 'list_3d_nodes', { target: box.id })).id).toBe(box.id);

    await approve(client, page, 'set_3d_environment', { settings: { exposure: 0.95, rain: { enabled: false, drops: 400 } } }, 'Edit 3D environment');
    expect(parse(await call(client, 'get_3d_look')).environment).toMatchObject({ exposure: 0.95, rain: { enabled: false, drops: 400 } });
    await approve(client, page, 'create_3d_node', {
      name: 'MCP Kart', transform: { x: 14, y: 1, z: 14 }, mesh: { shape: 'box' },
      vehicle: { preset: 'kart', maxSteer: 28 },
    }, 'Create 3D node "MCP Kart"');
    expect(parse(await call(client, 'list_3d_nodes', { target: 'MCP Kart' }))).toMatchObject({ vehicle: { maxSteer: 28, wheels: expect.any(Array) }, body: { mode: 'dynamic' } });

    const sceneImage = png(await call(client, 'screenshot', { mode: 'editor' }));
    await test.info().attach('editor-viewport.png', { body: sceneImage, contentType: 'image/png' });
    await approve(client, page, 'save_scene', {}, 'Save the open scene');

    await approve(client, page, 'start_play', {}, 'Play the open scene');
    await expect(page.getByTestId('btn-stop')).toBeVisible();
    await expect.poll(async () => parse(await call(client, 'get_game_state')).tick).toBeGreaterThan(0);
    expect(parse(await call(client, 'get_game_state', { target: 'MCP Box' }))).toMatchObject({ playing: true, entities: [{ sceneId: box.id }] });
    const beforeInput = parse(await call(client, 'get_game_state')).player.transform3d;
    await approve(client, page, 'send_game_input', { inputs: [{ binding: 'key:KeyW' }], durationMs: 600 }, 'Send input to the running game');
    const afterInput = parse(await call(client, 'get_game_state')).player.transform3d;
    expect(Math.hypot(afterInput.x - beforeInput.x, afterInput.z - beforeInput.z)).toBeGreaterThan(0.05);
    const gameImage = png(await call(client, 'screenshot', { mode: 'game' }));
    await test.info().attach('game-viewport.png', { body: gameImage, contentType: 'image/png' });
    expect(gameImage.equals(sceneImage)).toBe(false);
    png(await call(client, 'screenshot', { view: 'window', mode: 'game' }));
    const console = await call(client, 'read_console', { level: 'error' });
    expect(words(console)).toContain('Console');
    await approve(client, page, 'stop_play', {}, 'Stop Play');
    expect(parse(await call(client, 'get_game_state')).playing).toBe(false);

    await app.close();
    offline = await connect(['--project', dir]);
    expect(parse(await call(offline, 'list_3d_nodes', { target: box.id }))).toEqual(box);
    expect((await call(offline, 'delete_3d_node', { target: box.id })).isError).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await offline?.close();
    await mcp?.close();
    await app.close().catch(() => undefined);
  }
});

test('MCP file edits, TypeScript diagnostics and approvals enforce the project boundary', async () => {
  test.setTimeout(180_000);
  const { app, page, base, workDir } = await launchEditor(undefined, {}, flags);
  let mcp: Client | undefined;
  try {
    await create3D(page);
    const dir = path.join(workDir, 'MCP Scene');
    const session = path.join(base, 'userdata', 'mcp', 'session.json');
    await expect.poll(() => readFile(session, 'utf8').then(() => true, () => false)).toBe(true);
    const client = mcp = await connect(['--session', session]);
    await approve(client, page, 'write_project_file', { path: 'notes/build.md', text: 'Build notes\n' }, 'Create notes/build.md');
    expect(words(await call(client, 'read_project_file', { path: 'notes/build.md' }))).toBe('Build notes\n');
    expect(await readFile(path.join(dir, 'notes/build.md'), 'utf8')).toBe('Build notes\n');
    await approve(client, page, 'delete_project_file', { path: 'notes/build.md' }, 'Delete notes/build.md');
    await expect(readFile(path.join(dir, 'notes/build.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await page.getByTestId('proposal').filter({ hasText: 'Delete notes/build.md' }).getByTestId('proposal-undo').click();
    await expect.poll(() => readFile(path.join(dir, 'notes/build.md'), 'utf8')).toBe('Build notes\n');

    for (const file of ['../outside.txt', 'C:\\outside.txt', '.env', 'notes/stuff.txt:hidden']) {
      expect((await call(client, 'read_project_file', { path: file })).isError, file).toBe(true);
      expect((await call(client, 'write_project_file', { path: file, text: 'out' })).isError, file).toBe(true);
    }
    await mkdir(path.join(base, 'outside'));
    await writeFile(path.join(base, 'outside/outside.txt'), 'private');
    if (process.platform !== 'win32') {
      await symlink(path.join(base, 'outside'), path.join(dir, 'linked'), 'dir');
      expect((await call(client, 'read_project_file', { path: 'linked/outside.txt' })).isError).toBe(true);
      expect((await call(client, 'write_project_file', { path: 'linked/new.txt', text: 'out' })).isError).toBe(true);
    }

    const controller = new AbortController();
    const abandoned = call(client, 'create_3d_node', { name: 'Cancelled node' }, controller.signal);
    void abandoned.catch(() => undefined);
    const proposal = pending(page, 'Create 3D node "Cancelled node"');
    await expect(proposal).toBeVisible();
    controller.abort();
    await expect(abandoned).rejects.toBeDefined();
    await expect(proposal).toHaveCount(0);
    expect((await call(client, 'list_3d_nodes', { target: 'Cancelled node' })).isError).toBe(true);

    const escapedModel = await call(client, 'create_3d_node', {
      name: 'Escaped model', mesh: { shape: 'gltf', modelAsset: '../outside/model.glb' },
    });
    expect(escapedModel.isError).toBe(true);
    expect(words(escapedModel)).toContain('inside the project');

    const source = 'export default defineScript({ name: "MCP Check", update(me) { me.notInEngine(); } });\n';
    const write = call(client, 'write_script', { name: 'MCP Check', source });
    const script = pending(page, 'New script "MCP Check"');
    await expect(script).toBeVisible();
    await expect(readFile(path.join(dir, 'assets/scripts/MCP Check.script.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await script.getByTestId('proposal-apply').click();
    expect((await write).isError).toBeFalsy();
    expect(words(await call(client, 'read_script', { name: 'MCP Check' }))).toContain('me.notInEngine');
    expect(parse(await call(client, 'typecheck_scripts', { name: 'MCP Check' })).diagnostics).toContainEqual(expect.objectContaining({
      script: 'MCP Check', code: 2339, message: expect.stringContaining('notInEngine'),
    }));
    await page.getByTestId('proposal').filter({ hasText: 'New script "MCP Check"' }).getByTestId('proposal-undo').click();
    await expect.poll(() => readFile(path.join(dir, 'assets/scripts/MCP Check.script.ts'), 'utf8').catch(() => null)).toBe(null);
  } finally {
    await mcp?.close();
    await app.close();
  }
});

test('packaged MCP uses the editor executable and bundled stdio entry point', async () => {
  const executable = process.env.TILEWRIGHT_PACKAGED_EXE;
  test.skip(!executable, 'Set TILEWRIGHT_PACKAGED_EXE to a packaged Tilewright executable.');
  test.setTimeout(120_000);
  const { _electron } = await import('@playwright/test');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(path.join(tmpdir(), 'tilewright-e2e-'));
  const data = path.join(base, 'profile');
  const projects = path.join(base, 'projects');
  const editor = path.resolve(executable!);
  await mkdir(projects);
  const app = await _electron.launch({
    executablePath: editor, args: [`--user-data-dir=${data}`, ...flags], env: { ...process.env, TILEWRIGHT_TEST_DIR: projects },
  });
  const client = new Client({ name: 'tilewright-packaged-e2e', version: '1.0.0' });
  try {
    const page = await app.firstWindow();
    await create3D(page);
    const session = path.join(data, 'mcp/session.json');
    await expect.poll(() => readFile(session, 'utf8').then(() => true, () => false)).toBe(true);
    await client.connect(new StdioClientTransport({
      command: editor, args: [path.join(path.dirname(editor), 'resources/tilewright-mcp.cjs'), '--session', session],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }));
    expect(parse(await call(client, 'project_overview')).project).toBe('MCP Scene');
    await approve(client, page, 'create_3d_node', { name: 'Packaged node', mesh: { shape: 'sphere' } }, 'Create 3D node "Packaged node"');
    expect(parse(await call(client, 'list_3d_nodes', { target: 'Packaged node' }))).toMatchObject({ mesh: { shape: 'sphere' } });
    await approve(client, page, 'save_scene', {}, 'Save the open scene');
  } finally {
    await client.close();
    // A failed assertion can leave the packaged app's native unsaved-changes dialog waiting for input.
    await app.evaluate(({ app: electronApp }) => electronApp.exit()).catch(() => undefined);
    await app.close().catch(() => undefined);
  }
});
