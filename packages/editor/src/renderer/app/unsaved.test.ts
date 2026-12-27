import { expect, it, vi } from 'vitest';
import { resolveUnsaved } from './unsaved';

it('waits for Save and blocks navigation if it fails', async () => {
  const ask = vi.fn(async () => 'save' as const);
  const save = vi.fn(async () => false);
  const discard = vi.fn();
  expect(await resolveUnsaved(['Scene edits'], ask, save, discard)).toBe(false);
  expect(ask).toHaveBeenCalledWith('Scene edits');
  expect(save).toHaveBeenCalledOnce();
  expect(discard).not.toHaveBeenCalled();
});

it('honors Cancel, Discard and successful Save', async () => {
  const save = vi.fn(async () => true);
  const discard = vi.fn(async () => {});
  expect(await resolveUnsaved(['Scene edits'], async () => 'cancel', save, discard)).toBe(false);
  expect(save).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  expect(await resolveUnsaved(['Scene edits'], async () => 'discard', save, discard)).toBe(true);
  expect(discard).toHaveBeenCalledOnce();
  expect(await resolveUnsaved(['Scene edits'], async () => 'save', save, discard)).toBe(true);
  expect(save).toHaveBeenCalledOnce();
});
