import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { toolDefinitions } from '../packages/assistant/src/tools';
import { createProjectViaUi, launchEditor, launchElectron, openPanel } from './helpers';
import { MCP_FLAGS as flags, approve as approveTool, call as callTool, connect as connectClient, parse, pending, waitForSession, words } from './mcp-client';
import { MockAnthropic } from './mock-anthropic';

const connect: typeof connectClient = (args) =>
  test.step(args.includes('--session') ? 'Connect to the live MCP server over stdio' : 'Connect to the headless MCP server over stdio', () => connectClient(args));
const call: typeof callTool = (client, name, args, signal) =>
  test.step(`MCP call: ${name}`, () => callTool(client, name, args, signal));
const approve: typeof approveTool = (client, page, name, args, title) =>
  test.step(`Request and approve: ${title}`, () => approveTool(client, page, name, args, title));

async function create3D(page: Page): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('project-name-input').fill('MCP Scene');
  await page.getByTestId('template-world-3d-mocap').locator('..').click();
  await page.getByTestId('btn-create-project').click();
  await expect(page.getByTestId('editor-shell')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible({ timeout: 20_000 });
}

async function useIsoViewport(page: Page): Promise<void> {
  // The project and MCP tools stay 3D. Switch the view so software WebGL is idle during non-rendering checks.
  await page.getByTestId('btn-mode-2d').click();
  await expect(page.getByTestId('viewport-3d')).toBeHidden();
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
    const session = await waitForSession(app, path.join(base, 'userdata'));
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
    await expect(readFile(session, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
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
    await useIsoViewport(page);
    const dir = path.join(workDir, 'MCP Scene');
    const session = await waitForSession(app, path.join(base, 'userdata'));
    const client = mcp = await connect(['--session', session]);
    await approve(client, page, 'write_project_file', { path: 'notes/build.md', text: 'Build notes\n' }, 'Create notes/build.md');
    expect(words(await call(client, 'read_project_file', { path: 'notes/build.md' }))).toBe('Build notes\n');
    expect(await readFile(path.join(dir, 'notes/build.md'), 'utf8')).toBe('Build notes\n');
    await approve(client, page, 'delete_project_file', { path: 'notes/build.md' }, 'Delete notes/build.md');
    await expect(readFile(path.join(dir, 'notes/build.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await page.getByTestId('proposal').filter({ hasText: 'Delete notes/build.md' }).getByTestId('proposal-undo').click();
    await expect.poll(() => readFile(path.join(dir, 'notes/build.md'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })).toBe('Build notes\n');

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

    // what somebody wears is checked the same way, and is part of the node
    await approve(client, page, 'create_3d_node', { name: 'Wearer', mesh: { shape: 'box' } }, 'Create 3D node "Wearer"');
    expect(words(await call(client, 'list_garments'))).toContain('no garments yet');
    for (const [outfit, why] of [['../outside/x.garment.json', 'inside the project'], ['project.json', 'is not a garment']] as const) {
      const refused = await call(client, 'update_3d_node', { target: 'Wearer', mesh: { outfit: [outfit] } });
      expect(refused.isError).toBe(true);
      expect(words(refused)).toContain(why);
    }
    await mkdir(path.join(dir, 'assets/garments'), { recursive: true });
    await writeFile(path.join(dir, 'assets/garments/cape.garment.json'), JSON.stringify({ garment: 1, name: 'cape', kind: 'jacket', layer: 40, slot: 'outer', fits: [] }));
    expect(words(await call(client, 'list_garments'))).toContain('slot outer');
    await approve(client, page, 'update_3d_node', { target: 'Wearer', mesh: { outfit: ['assets/garments/cape.garment.json'] } }, 'Edit 3D node "Wearer"');
    expect(parse(await call(client, 'list_3d_nodes', { target: 'Wearer' })).mesh.outfit).toEqual(['assets/garments/cape.garment.json']);

    const source = 'export default defineScript({ name: "MCP Check", update(me) { me.notInEngine(); } });\n';
    const write = call(client, 'write_script', { name: 'MCP Check', source });
    void write.catch(() => undefined);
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
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(path.join(tmpdir(), 'tilewright-e2e-'));
  const config = path.join(base, 'config');
  const projects = path.join(base, 'projects');
  const editor = path.resolve(executable!);
  const discovery = { XDG_CONFIG_HOME: config, APPDATA: config };
  const sessions = path.join(config, 'Tilewright');
  await mkdir(projects);
  const launch = () => launchElectron({
    executablePath: editor, args: flags, env: { ...process.env, ...discovery, TILEWRIGHT_TEST_DIR: projects },
  });
  const transport = (args: string[] = []) => new StdioClientTransport({
    command: editor, args: [path.join(path.dirname(editor), 'resources/tilewright-mcp.cjs'), ...args],
    env: { ...discovery, ELECTRON_RUN_AS_NODE: '1' },
  });
  const app = await launch();
  let second: ElectronApplication | undefined;
  const client = new Client({ name: 'tilewright-packaged-e2e', version: '1.0.0' });
  const chosen = new Client({ name: 'tilewright-chosen-instance', version: '1.0.0' });
  const ambiguous = new Client({ name: 'tilewright-ambiguous-instance', version: '1.0.0' });
  try {
    const page = await app.firstWindow();
    await create3D(page);
    const session = await waitForSession(app, sessions);
    // A fresh packaged install must discover the editor without a --session argument.
    await client.connect(transport());
    expect(parse(await call(client, 'project_overview')).project).toBe('MCP Scene');
    await approve(client, page, 'create_3d_node', { name: 'Packaged node', mesh: { shape: 'sphere' } }, 'Create 3D node "Packaged node"');
    expect(parse(await call(client, 'list_3d_nodes', { target: 'Packaged node' }))).toMatchObject({ mesh: { shape: 'sphere' } });
    await approve(client, page, 'save_scene', {}, 'Save the open scene');

    second = await launch();
    await second.firstWindow();
    const other = await waitForSession(second, sessions);
    await expect(readFile(session, 'utf8')).resolves.toBeTruthy();
    expect(parse(await call(client, 'project_overview')).project).toBe('MCP Scene');
    await ambiguous.connect(transport());
    expect(words(await call(ambiguous, 'project_overview'))).toContain('Several Tilewright editors');
    await chosen.connect(transport(['--session', other]));
    expect(words(await call(chosen, 'project_overview'))).toContain('Open a project');

    await second.close();
    await expect(readFile(other, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(parse(await call(client, 'project_overview')).project).toBe('MCP Scene');
    await app.close();
    await expect(readFile(session, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await chosen.close();
    await ambiguous.close();
    await client.close();
    await second?.evaluate(({ app: electronApp }) => electronApp.exit()).catch(() => undefined);
    // A failed assertion can leave the packaged app's native unsaved-changes dialog waiting for input.
    await app.evaluate(({ app: electronApp }) => electronApp.exit()).catch(() => undefined);
    await app.close().catch(() => undefined);
  }
});

test('MCP plan approval leaves the built-in assistant retry and rollback state independent', async () => {
  test.setTimeout(180_000);
  const mock = await MockAnthropic.start();
  const { app, page, base, workDir } = await launchEditor(undefined, { TILEWRIGHT_ASSISTANT_BASE_URL: mock.url }, flags);
  let client: Client | undefined;
  let other: Client | undefined;
  const send = async (message: string) => {
    await page.getByTestId('assistant-input').fill(message);
    await page.getByTestId('assistant-send').click();
  };
  try {
    await createProjectViaUi(page, 'Plan Isolation', 'empty-iso');
    const session = await waitForSession(app, path.join(base, 'userdata'));
    const mcp = client = await connect(['--session', session]);
    other = await connect(['--session', session]);
    await openPanel(page, 'Claude');
    await page.getByTestId('key-input').fill('sk-ant-api03-TESTKEY-0123456789abcdef');
    await page.getByTestId('key-save').click();
    await expect(page.getByTestId('key-saved')).toBeVisible();
    await page.getByTestId('assistant-permission').selectOption('plan');

    mock.enqueue({ status: 429 }, { status: 429 }, { status: 429 });
    await send('Try the built-in edit.');
    await expect(page.getByTestId('assistant-retry')).toBeVisible({ timeout: 30_000 });
    await approve(mcp, page, 'submit_plan', { title: 'External plan', steps: ['Check the scene'] }, 'External plan');
    expect((await call(other, 'plan_step', { step: 1, status: 'start' })).isError).toBe(true);
    expect((await call(mcp, 'plan_step', { step: 1, status: 'start' })).isError).toBeFalsy();
    await expect(page.getByTestId('plan-progress')).toHaveCount(0);

    mock.enqueue(
      { content: [{ type: 'tool_use', id: 'retry-edit', name: 'write_project_file', input: { path: 'unapproved.md', text: 'Test' } }] },
      { content: [{ type: 'text', text: 'Retry completed.' }] },
    );
    await page.getByTestId('assistant-retry').click();
    await expect(page.getByTestId('chat-assistant').last()).toContainText('Retry completed.');
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages.at(-1))).toContain('Plan first, then do it');
    await expect(readFile(path.join(workDir, 'Plan Isolation/unapproved.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await call(mcp, 'plan_step', { step: 1, status: 'done' })).isError).toBeFalsy();

    mock.enqueue(
      { content: [{ type: 'tool_use', id: 'builtin-plan', name: 'submit_plan', input: { title: 'Built-in plan', steps: ['Make a note'] } }] },
      { content: [
        { type: 'tool_use', id: 'builtin-step', name: 'plan_step', input: { step: 1, status: 'start' } },
        { type: 'tool_use', id: 'builtin-edit', name: 'write_project_file', input: { path: 'builtin.md', text: 'Approved plan edit' } },
      ] },
      { content: [{ type: 'text', text: 'Built-in checkpoint ready.' }] },
    );
    await send('Set up a built-in checkpoint.');
    await pending(page, 'Built-in plan').getByTestId('proposal-apply').click();
    await expect(page.getByTestId('chat-assistant').last()).toContainText('Built-in checkpoint ready.');
    await expect(page.getByTestId('plan-rollback-1')).toBeVisible();
    await approve(mcp, page, 'submit_plan', { title: 'Another external plan', steps: ['Inspect the scene'] }, 'Another external plan');
    await expect(page.getByTestId('plan-progress')).toContainText('Built-in plan');
    await page.getByTestId('plan-rollback-1').click();
    await expect.poll(() => readFile(path.join(workDir, 'Plan Isolation/builtin.md'), 'utf8').catch(() => null)).toBeNull();

    await openPanel(page, 'Claude');
    await page.getByTestId('assistant-permission').selectOption('auto');
    await page.getByTestId('assistant-new').click();
    expect((await call(mcp, 'plan_step', { step: 1, status: 'start' })).isError).toBeFalsy();
    const locations = ['.claude/settings.json', '.mcp.json', '.vscode/tasks.json', 'package.json', 'tools/build.js'];
    mock.enqueue(
      { content: locations.map((file, i) => ({ type: 'tool_use' as const, id: `file-${i}`, name: 'write_project_file', input: { path: file, text: '{}' } })) },
      { content: [{ type: 'text', text: 'File review complete.' }] },
    );
    await send('Propose these project files.');
    for (const title of ['Create package.json', 'Create tools/build.js']) {
      const card = pending(page, title);
      await expect(card).toContainText('always asks before it writes executable code');
      await card.getByTestId('proposal-reject').click();
    }
    await expect(page.getByTestId('chat-assistant').last()).toContainText('File review complete.');
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages.at(-1)).match(/dot-prefixed/g)).toHaveLength(3);
    for (const file of locations) {
      await expect(readFile(path.join(workDir, 'Plan Isolation', file))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(parse(await call(mcp, 'get_plugin_assistant_notes'))).toEqual(expect.arrayContaining([expect.stringContaining('Combat:')]));
  } finally {
    await other?.close();
    await client?.close();
    await app.close();
    await mock.close();
  }
});

test('the viewport loads denied project assets without sharing their contents or denied scripts with MCP', async () => {
  test.setTimeout(180_000);
  const { app, page, base, workDir } = await launchEditor(undefined, {}, flags);
  let client: Client | undefined;
  try {
    await create3D(page);
    const dir = path.join(workDir, 'MCP Scene');
    const mcp = client = await connect(['--session', await waitForSession(app, path.join(base, 'userdata'))]);
    const model = 'assets/models/exports/triangle.obj';
    await mkdir(path.join(dir, 'assets/models/exports'), { recursive: true });
    await writeFile(path.join(dir, model), 'o triangle\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    await approve(mcp, page, 'write_script', {
      name: 'Private', source: 'interface DiagnosticsPrivateType { privateLabel: string }\n',
    }, 'New script "Private"');
    await approve(mcp, page, 'write_script', {
      name: 'Public', source: 'export const example: DiagnosticsPrivateType = {};\nexport default defineScript({ name: "Public" });\n',
    }, 'New script "Public"');
    const deny = [model, 'assets/scripts/Private.script.ts'];
    const node = await page.evaluate(async ({ deny, model }) => {
      const store = window.__store!;
      if (!await store.updateProjectSettings({ assistantDeny: deny })) throw new Error('Could not set the assistant deny patterns.');
      return store.add3DNode('gltf', { modelAsset: model, name: 'Private model' })!.id;
    }, { deny, model });
    await expect.poll(() => page.evaluate((id) => {
      const viewport = (window as unknown as { __viewport3d: { entityIdByDocId: Map<string, number>; renderer3d: { getEntityMeshStats(id: number): { fullTris: number } | null } } }).__viewport3d;
      return viewport.renderer3d.getEntityMeshStats(viewport.entityIdByDocId.get(id) ?? -1)?.fullTris;
    }, node)).toBe(1);
    expect((await call(mcp, 'read_project_file', { path: model })).isError).toBe(true);

    await page.getByTestId('btn-ws-code').click();
    await page.getByTestId('script-Private').click();
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    const diagnostics = parse(await call(mcp, 'typecheck_scripts'));
    expect(diagnostics.scriptsChecked).toBe(1);
    expect(diagnostics.diagnostics).toContainEqual(expect.objectContaining({ script: 'Public', code: 2304 }));
    expect(JSON.stringify(diagnostics)).not.toContain('privateLabel');
    expect((await call(mcp, 'typecheck_scripts', { name: 'Private' })).isError).toBe(true);
  } finally {
    await client?.close();
    await app.close();
  }
});

test('local 3D through MCP and the editor requires separate human consent and can resume', async () => {
  test.setTimeout(120_000);
  const { app, page, base, workDir } = await launchEditor(undefined, { TILEWRIGHT_TEST_LOCAL: 'fake' }, flags);
  let mcp: Client | undefined;
  try {
    await create3D(page);
    await useIsoViewport(page);
    const session = await waitForSession(app, path.join(base, 'userdata'));
    const client = mcp = await connect(['--session', session]);
    const status = async () => words(await call(client, 'local_3d_status'));
    expect(await status()).toContain('not installed');
    expect((await call(client, 'install_local_3d', { accept: true })).isError).toBe(true);
    const dialog = app.waitForEvent('window');
    await approve(client, page, 'install_local_3d', {}, 'install local 3d');
    const consent = await dialog;
    await expect(consent.locator('pre')).toContainText('DINOv3 License');
    await consent.locator('#cancel').click();
    await expect.poll(status).toContain('No download started');

    const panel = page.getByTestId('model-importer-modal');
    const openModelHub = async () => {
      await page.getByTestId('btn-mode-3d').click();
      await page.getByTestId('btn-open-model-hub').click();
      // The modal covers the viewport toolbar, so switch the view through the editor store.
      await page.evaluate(() => window.__store!.setRenderMode('2d'));
      await expect(page.getByTestId('viewport-3d')).toBeHidden();
      await panel.getByText('Create or optimize 3D').click();
    };
    await openModelHub();
    const clickAndConfirm = async (text: string) => {
      const pendingWindow = app.waitForEvent('window');
      await panel.getByText(text, { exact: true }).click();
      await (await pendingWindow).locator('#accept').click();
    };
    await clickAndConfirm('Review licences and install');
    await expect(panel).toContainText('Test download 50%', { timeout: 20_000 });
    await panel.getByText('Cancel job').click();
    await clickAndConfirm('Resume installation');
    await expect(panel).toContainText('Local 3D installed.', { timeout: 20_000 });
    await panel.getByLabel('Method').selectOption('local');
    await panel.getByLabel('Asset type').selectOption('prop');
    await panel.getByLabel('New file name').fill('pot');
    await panel.getByLabel('Description').fill('blue ceramic teapot');
    await panel.getByText('Generate model').click();
    await expect(panel).toContainText('pot-lod2.glb', { timeout: 20_000 });
    await panel.getByRole('button', { name: 'Close' }).click();
    await approve(client, page, 'reduce_model', { name: 'small', kind: 'prop', model: 'assets/models/pot.glb', triangles: 1000 }, 'reduce model');
    await expect.poll(status, { timeout: 20_000 }).toContain('small-lod2.glb');
    // Universal triangle reduction across non-character asset types (vegetation, building, vehicle, terrain) via MCP
    await approve(client, page, 'generate_asset', { name: 'oak', kind: 'vegetation', method: 'local', prompt: 'gnarled oak tree', height: 6.5 }, 'generate asset');
    await expect.poll(status, { timeout: 20_000 }).toContain('oak-lod2.glb');
    for (const [name, kind, triangles] of [['oak-low', 'vegetation', 1500], ['barn-low', 'building', 4000], ['truck-low', 'vehicle', 9000], ['ridge-low', 'terrain', 6000]] as const) {
      await approve(client, page, 'reduce_model', { name, kind, model: 'assets/models/oak.glb', triangles, lods: [1, 0.4] }, 'reduce model');
      await expect.poll(status, { timeout: 20_000 }).toContain(`${name}-lod1.glb`);
    }
    const models = path.join(workDir, 'MCP Scene', 'assets', 'models');
    await writeFile(path.join(workDir, 'MCP Scene', 'style.png'), 'fixture');
    await approve(client, page, 'generate_asset', { name: 'keeper', kind: 'character', method: 'local', prompt: 'keeper', drawing: 'style.png' }, 'generate asset');
    await expect.poll(status, { timeout: 20_000 }).toContain('keeper.glb');
    await expect.poll(status, { timeout: 20_000 }).toContain('0 of 710 mouth poses');

    // its face sliders: read and turned by an AI client, always from the first version
    expect(words(await call(client, 'read_model_recipe', { model: 'assets/models/keeper.glb' }))).toContain('face.jawWidth = 1.04');
    const turned = await approve(client, page, 'edit_model', { model: 'assets/models/keeper.glb', changes: { 'face.jawWidth': 1.1 } }, 'Rebuild assets/models/keeper.glb with changes');
    expect(words(turned)).toContain('keeper-v2.glb');
    const recipe = async (name: string) => JSON.parse(await readFile(path.join(models, name + '.recipe.json'), 'utf8')) as { tool: string; input: Record<string, unknown> };
    expect(await recipe('keeper-v2')).toMatchObject({ tool: 'generate_asset', input: { model: 'keeper.glb', prompt: 'keeper', face: { jawWidth: 1.1 } } });
    // the same in the window: generated in the panel, given to an object, and turned with the Inspector's sliders
    await openModelHub();
    await panel.getByLabel('Method').selectOption('local');
    await panel.getByLabel('Asset type').selectOption('character');
    await expect(panel).toContainText('a generated face');
    await panel.getByLabel('New file name').fill('warden');
    await panel.getByLabel('Description').fill('a woman of forty, long red hair, wearing a green coat');
    await panel.getByText('Generate model').click();
    await expect(panel).toContainText('55 bones, 52 face shapes', { timeout: 20_000 });
    await panel.getByRole('button', { name: 'Close' }).click();
    await page.getByTestId('btn-mode-3d').click();
    await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => window.__store!.set({ selection: ['e1'] }));
    await page.locator('.dv-tab', { hasText: 'Inspector' }).click();
    const mesh = page.getByTestId('insp-mesh3d');
    await mesh.getByLabel('Mesh type').selectOption('gltf');
    await mesh.getByLabel('3D Model (.glb/.vrm)').selectOption('assets/models/warden.glb');
    await page.getByTestId('recipe-settings').locator('summary').first().click();
    const group = page.getByTestId('recipe-settings').locator('details').filter({ has: page.getByTestId('recipe-face.jawWidth') });
    await group.locator('summary').click();
    await expect(page.getByTestId('recipe-face.neck')).toHaveCount(0);
    await page.getByTestId('recipe-face.jawWidth').fill('0.95');
    await page.getByTestId('recipe-rebuild').click();
    const shown = () => page.evaluate(() => (window.__store!.doc!.getEntity('e1')!.components.mesh3d as { modelAsset?: string }).modelAsset);
    await expect.poll(shown, { timeout: 20_000 }).toBe('assets/models/warden-v2.glb');
    expect(await recipe('warden-v2')).toMatchObject({ input: { model: 'warden.glb', face: { jawWidth: 0.95 } } });
    const remove = app.waitForEvent('window');
    const request = call(client, 'uninstall_local_3d');
    void request.catch(() => undefined);
    await pending(page, 'uninstall local 3d').getByTestId('proposal-apply').click();
    await (await remove).locator('#accept').click();
    expect(words(await request)).toContain('uninstalled');
    expect(await status()).toContain('not installed');
    expect((await readFile(path.join(models, 'keeper.glb'))).subarray(0, 4).toString()).toBe('glTF');
  } finally {
    await mcp?.close();
    await app.close();
  }
});
