import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newScene } from '@tilewright/runtime';
import { store } from '../app/store';
import { EditorDoc } from '../model/doc';
import * as files from '../project/assistant-files';
import { queueStyleGuideWrite } from '../project/style-guide-writes';
import { prepareAction } from './editor-tools';

const originalState = store.state;
const initialGuide = '{"version":1,"overview":{"title":"Original"}}';
const newerGuide = '{"version":1,"overview":{"title":"New title"}}';
const update = () => prepareAction('write_style_guide', { overview: { mood: 'Quiet' } });

beforeEach(() => {
  store.state = { ...originalState, mode: 'edit', project: { dir: '/project' } as NonNullable<typeof store.state.project> };
  vi.spyOn(store, 'doc', 'get').mockReturnValue(EditorDoc.fromScene(newScene('Test', 8, 8)));
});

afterEach(() => {
  store.state = originalState;
  vi.restoreAllMocks();
});

function mockFiles(read: () => Promise<string>) {
  type ProjectFiles = ReturnType<typeof files.assistantFiles>;
  const write = vi.fn<ProjectFiles['write']>().mockResolvedValue(undefined);
  vi.spyOn(files, 'assistantFiles').mockReturnValue({ read, write } as unknown as ProjectFiles);
  return write;
}

function deferredRead() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => { resolve = done; });
  return { promise, resolve };
}

it('rejects a style-guide proposal when another project opens during its read', async () => {
  const pendingRead = deferredRead();
  const write = mockFiles(() => pendingRead.promise);
  const proposal = update();
  store.state = { ...store.state, project: { ...store.state.project!, dir: '/other' } };
  pendingRead.resolve(initialGuide);
  await expect(proposal).rejects.toThrow(/project or editor changed/i);
  expect(write).not.toHaveBeenCalled();
});

it('derives the merge from the same file snapshot used for approval', async () => {
  const read = vi.fn()
    .mockResolvedValueOnce(initialGuide)
    .mockResolvedValue(newerGuide);
  const write = mockFiles(read);
  const proposal = await update();
  expect(read).toHaveBeenCalledTimes(1);
  await expect(proposal.apply()).rejects.toThrow(/file or editor changed/i);
  expect(write).not.toHaveBeenCalled();
});

it('rechecks project identity after a pending approval-time read', async () => {
  const pendingRead = deferredRead();
  const write = mockFiles(vi.fn().mockResolvedValueOnce(initialGuide).mockReturnValueOnce(pendingRead.promise));
  const proposal = await update();
  const apply = proposal.apply();
  // Reopening the same directory creates a different project instance.
  store.state = { ...store.state, project: { ...store.state.project! } };
  pendingRead.resolve(initialGuide);
  await expect(apply).rejects.toThrow(/file or editor changed/i);
  expect(write).not.toHaveBeenCalled();
});

it('requires the dedicated tool for generic edits that would bypass the style-guide approval', async () => {
  await expect(prepareAction('write_project_file', { path: 'STYLE-GUIDE.JSON', text: '{"version": 1}' })).rejects.toThrow(/use write_style_guide/i);
});

it('merges a valid guide and can undo its own change', async () => {
  let contents = initialGuide;
  const write = mockFiles(async () => contents);
  write.mockImplementation(async (_file, text) => { contents = text; });
  const proposal = await update();
  await proposal.apply();
  expect(JSON.parse(contents)).toEqual({ version: 1, overview: { title: 'Original', mood: 'Quiet' } });
  expect(await proposal.undo!()).toBe(true);
  expect(contents).toBe(initialGuide);
});

it('does not overwrite a competing same-project save that is still in progress', async () => {
  let contents = initialGuide;
  const write = mockFiles(async () => contents);
  const proposal = await update();
  const pendingWrite = deferredRead();
  const editorSave = queueStyleGuideWrite(store.state.project!.dir, async () => {
    contents = await pendingWrite.promise;
  });
  const rejection = expect(proposal.apply()).rejects.toThrow(/file or editor changed/i);
  await Promise.resolve();
  expect(write).not.toHaveBeenCalled();
  pendingWrite.resolve(newerGuide);
  await editorSave;
  await rejection;
  expect(contents).toBe(newerGuide);
  expect(write).not.toHaveBeenCalled();
});
