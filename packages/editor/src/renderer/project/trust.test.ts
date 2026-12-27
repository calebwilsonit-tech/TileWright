import { expect, it, vi } from 'vitest';
import { ProjectScriptTrust } from './trust';

it('sticks with restricted mode on script reload and asks again on explicit trust', async () => {
  const ask = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const project = new ProjectScriptTrust(ask);
  expect(await project.allowsScripts(false)).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  expect(await project.allowsScripts(true)).toBe(false);
  expect(await project.allowsScripts(true)).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
  expect(await project.askAgain()).toBe(true);
  expect(await project.allowsScripts(true)).toBe(true);
  expect(ask).toHaveBeenCalledTimes(2);
});

it('shares a single pending trust decision across concurrent reloads', async () => {
  const ask = vi.fn(async () => true);
  const project = new ProjectScriptTrust(ask);
  expect(await Promise.all([project.allowsScripts(true), project.allowsScripts(true)])).toEqual([true, true]);
  expect(ask).toHaveBeenCalledOnce();
});
