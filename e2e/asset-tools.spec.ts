import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createProjectViaUi, launchEditor, shot } from './helpers';
import { MockAnthropic, type MockBlock } from './mock-anthropic';

/**
 * The asset tools from end to end: Claude (mocked) asks to run a modelling script, the person refuses or allows it, and the real
 * Blender makes the files. It needs the managed Blender (TILEWRIGHT_BLENDER_DIR or TILEWRIGHT_BLENDER): a test downloads nothing.
 */

const KEY = 'sk-ant-api03-TESTKEY-0123456789abcdef';

/** A crate, plus a second file of its own beside it, the way a script writes its lower levels of detail. */
const SCRIPT = `
import os
import bpy
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
bpy.context.object.name = "crate"
bpy.ops.export_scene.gltf(filepath=os.path.join(TW_OUT_DIR, "crate-lod1.glb"), export_format="GLB")
`;

const run = (id: string): MockBlock => ({ type: 'tool_use', id, name: 'run_model_script', input: { name: 'crate', script: SCRIPT } });

async function send(page: Page, text: string): Promise<void> {
  await page.getByTestId('assistant-input').fill(text);
  await page.getByTestId('assistant-send').click();
}

const idle = (page: Page) => expect(page.getByTestId('assistant-working')).toHaveCount(0, { timeout: 120_000 });

/** What the last tool call told Claude. */
function lastResult(mock: MockAnthropic): { error: boolean; text: string } {
  const block = mock.requests.at(-1)!.body.messages.at(-1).content[0];
  const text = typeof block.content === 'string' ? block.content : block.content.map((c: { text?: string }) => c.text ?? '').join('\n');
  return { error: block.is_error === true, text };
}

test('asset tools: a modelling script runs only when allowed, and Blender’s files land in the project', async () => {
  test.skip(!process.env.TILEWRIGHT_BLENDER_DIR && !process.env.TILEWRIGHT_BLENDER, 'needs the managed Blender');
  test.setTimeout(420_000);
  const mock = await MockAnthropic.start();
  // TILEWRIGHT_TEST_PROGRAMS starts unset: the main process answers its own "run this script?" box with no
  const { app, page, workDir, errors } = await launchEditor(undefined, { TILEWRIGHT_ASSISTANT_BASE_URL: mock.url, TILEWRIGHT_TEST_PROGRAMS: '' });
  try {
    await createProjectViaUi(page, 'Model Game', 'empty-iso');
    const models = path.join(workDir, 'Model Game', 'assets', 'models');
    const made = () => (fs.existsSync(models) ? fs.readdirSync(models).sort() : []);
    await page.locator('.dv-tab', { hasText: 'Claude' }).click();
    await page.getByTestId('key-input').fill(KEY);
    await page.getByTestId('key-save').click();
    await expect(page.getByTestId('key-saved')).toBeVisible();

    // refused on the card: nothing runs
    mock.enqueue({ content: [run('a')] }, { content: [{ type: 'text', text: 'All right.' }] });
    await send(page, 'Make me a crate');
    const card = page.getByTestId('proposal').last();
    await expect(card.getByTestId('proposal-script')).toContainText('primitive_cube_add');
    await expect(card.getByTestId('proposal-writes')).toContainText('assets/models/crate.glb: new file');
    await expect(card).toContainText('read it before you say yes');
    await card.getByTestId('proposal-reject').click();
    await idle(page);
    expect(made()).toEqual([]);

    // accepted on the card but refused by the main process, which asks for itself: still nothing runs
    mock.enqueue({ content: [run('b')] }, { content: [{ type: 'text', text: 'All right.' }] });
    await send(page, 'Try again');
    await page.getByTestId('proposal').last().getByTestId('proposal-apply').click();
    await idle(page);
    expect(lastResult(mock)).toMatchObject({ error: true });
    expect(lastResult(mock).text).toContain('You said no');
    expect(made()).toEqual([]);

    // allowed at both: the real Blender makes the model
    await app.evaluate(() => {
      process.env.TILEWRIGHT_TEST_PROGRAMS = 'allow';
    });
    mock.enqueue({ content: [run('c')] }, { content: [{ type: 'text', text: 'There is your crate.' }] });
    await send(page, 'Now do it');
    await page.getByTestId('proposal').last().getByTestId('proposal-apply').click();
    await expect(page.getByTestId('chat-assistant').last()).toContainText('There is your crate.', { timeout: 300_000 });
    await idle(page);
    expect(made()).toEqual(['crate-lod1.glb', 'crate.blender.py', 'crate.glb']);
    for (const file of ['crate.glb', 'crate-lod1.glb']) expect(fs.readFileSync(path.join(models, file)).subarray(0, 4).toString()).toBe('glTF');
    const result = lastResult(mock);
    expect(result.error).toBe(false);
    expect(result.text).toContain('Also kept: assets/models/crate-lod1.glb');
    expect(result.text).toContain('12 triangles');
    await expect(page.getByTestId('proposal').last().getByTestId('proposal-images').locator('img')).toHaveCount(2);
    await page.screenshot({ path: shot('asset-tools.png') });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await mock.close();
  }
});

/** 60 lines of comments first, so that nothing that matters is in the first screenful. */
const LONG = `${Array.from({ length: 60 }, (_, i) => `# line ${i}`).join('\n')}
import bpy
bpy.ops.mesh.primitive_cube_add(size=TW_ARGS["size"], location=(0, 0, 0.5))
bpy.context.object.name = "crate"
print("TW: LAST-LINE")`;

const long = (id: string, size: number, replace?: boolean): MockBlock => ({ type: 'tool_use', id, name: 'run_model_script', input: { name: 'crate', script: LONG, args: { size }, ...(replace ? { replace: true } : {}) } });

/** Press Apply on the card and get the main process's own window, which asks again. */
async function applyAndAsk(app: ElectronApplication, page: Page): Promise<Page> {
  const opened = app.waitForEvent('window');
  await page.getByTestId('proposal').last().getByTestId('proposal-apply').click();
  const ask = await opened;
  await expect(ask.locator('#script')).toContainText('TW: LAST-LINE');
  return ask;
}

/** The window goes away as soon as it has its answer, which the click may see first. */
const answer = async (ask: Page, how: '#run' | '#cancel'): Promise<void> => {
  const gone = ask.waitForEvent('close');
  await ask.locator(how).click({ noWaitAfter: true }).catch(() => undefined);
  await gone;
};

test('asset tools: the question before a script runs shows all of it, and the answer is obeyed', async () => {
  test.skip(!process.env.TILEWRIGHT_BLENDER_DIR && !process.env.TILEWRIGHT_BLENDER, 'needs the managed Blender');
  test.setTimeout(420_000);
  const mock = await MockAnthropic.start();
  // 'ask': the main process shows its window, as in the installed app, and the test answers it
  const { app, page, workDir, errors } = await launchEditor(undefined, { TILEWRIGHT_ASSISTANT_BASE_URL: mock.url, TILEWRIGHT_TEST_PROGRAMS: 'ask' });
  try {
    await createProjectViaUi(page, 'Asking Game', 'empty-iso');
    const project = path.join(workDir, 'Asking Game');
    const models = path.join(project, 'assets', 'models');
    const made = () => (fs.existsSync(models) ? fs.readdirSync(models).sort() : []);
    await page.locator('.dv-tab', { hasText: 'Claude' }).click();
    await page.getByTestId('key-input').fill(KEY);
    await page.getByTestId('key-save').click();
    await expect(page.getByTestId('key-saved')).toBeVisible();
    const done = { content: [{ type: 'text' as const, text: 'All right.' }] };

    // the card has the whole script and its values
    mock.enqueue({ content: [long('a', 1)] }, done);
    await send(page, 'Make me a crate');
    const card = page.getByTestId('proposal').last();
    await expect(card.getByTestId('proposal-script')).toContainText('TW: LAST-LINE');
    await expect(card.getByTestId('proposal-args')).toContainText('"size": 1');

    // so does the trusted window, and "Do not run" runs nothing
    let ask = await applyAndAsk(app, page);
    await expect(ask.locator('#args')).toContainText('"size": 1');
    await expect(ask.locator('#writes')).toContainText('assets/models/crate.blender.py: new file');
    await expect(ask.locator('#script .line')).toHaveCount(64);
    await expect(ask.locator('#cancel')).toBeFocused();
    await ask.screenshot({ path: shot('asset-tools-ask.png') });
    await answer(ask, '#cancel');
    await idle(page);
    expect(lastResult(mock).text).toContain('You said no');
    expect(made()).toEqual([]);

    // Escape is a no as well
    mock.enqueue({ content: [long('b', 1)] }, done);
    await send(page, 'Again');
    ask = await applyAndAsk(app, page);
    const gone = ask.waitForEvent('close');
    // a key as the system sends it (keys typed by the test into the page never reach the window's own handler)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Run a modelling script?')!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }));
    await gone;
    await idle(page);
    expect(made()).toEqual([]);

    // "Run it" runs it
    mock.enqueue({ content: [long('c', 1)] }, done);
    await send(page, 'Now do it');
    await answer(await applyAndAsk(app, page), '#run');
    await idle(page);
    expect(lastResult(mock).error).toBe(false);
    expect(made()).toEqual(['crate.blender.py', 'crate.glb']);
    const first = fs.readFileSync(path.join(models, 'crate.glb'));

    // the very same script again: still shown in full, now saying what it replaces
    mock.enqueue({ content: [long('d', 3, true)] }, done);
    await send(page, 'Bigger');
    const again = page.getByTestId('proposal').last();
    await expect(again.getByTestId('proposal-script')).toContainText('TW: LAST-LINE');
    await expect(again.getByTestId('proposal-writes')).toContainText('assets/models/crate.glb: replaces the existing file');
    await expect(again.getByTestId('proposal-writes')).toContainText('assets/models/crate.blender.py: unchanged');
    await expect(again).toContainText('same as the one already saved');
    await again.screenshot({ path: shot('asset-tools-card.png') });
    ask = await applyAndAsk(app, page);
    await expect(ask.locator('#writes')).toContainText('assets/models/crate.glb: REPLACES the existing file');
    await expect(ask.locator('#writes')).toContainText('assets/models/crate.blender.py: unchanged');
    await answer(ask, '#run');
    await idle(page);
    expect(fs.readFileSync(path.join(models, 'crate.glb')).equals(first)).toBe(false);

    // and it can be taken back
    await again.getByTestId('proposal-undo').click();
    await expect(again.getByTestId('proposal-state')).toHaveText('Undone');
    expect(fs.readFileSync(path.join(models, 'crate.glb')).equals(first)).toBe(true);

    // a model the project keeps from the assistant is not looked at
    fs.mkdirSync(path.join(project, 'private'));
    fs.copyFileSync(path.join(models, 'crate.glb'), path.join(project, 'private', 'm.glb'));
    const file = path.join(project, 'project.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), assistantDeny: ['private/**'] }, null, 2));
    mock.enqueue({ content: [{ type: 'tool_use', id: 'e', name: 'render_model', input: { model: 'private/m.glb' } }] }, done);
    await send(page, 'Look at the private one');
    await idle(page);
    expect(lastResult(mock).error).toBe(true);
    expect(lastResult(mock).text).toContain('kept from the assistant');
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages.at(-1))).not.toContain('"image"');

    // nor by asking with the folder it is in as if that were the project
    const asked = await page.evaluate(
      (dir) =>
        (window as unknown as { tilewright: { assets: { run(dir: string, name: string, input: unknown): Promise<unknown> } } }).tilewright.assets
          .run(dir, 'render_model', { model: 'm.glb' })
          .then(
            () => 'rendered',
            (e: Error) => e.message,
          ),
      `${await page.evaluate(() => (window as unknown as { __store: { state: { project: { dir: string } } } }).__store.state.project.dir)}/private`,
    );
    expect(asked).toContain('not a project');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await mock.close();
  }
});
