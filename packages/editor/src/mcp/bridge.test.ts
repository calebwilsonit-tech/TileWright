import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { startBridge } from './bridge';
import { discoverSession, instanceSessionFile, newToken, readSession, removeOwnedSession, sessionDirectory, writeSession } from './session';

test('the editor bridge checks the private bearer token and rejects browser origins', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tw-mcp-'));
  const file = path.join(dir, 'mcp', 'session.json');
  const dispatch = vi.fn(async (request: unknown) => request);
  const stop = await startBridge(file, dispatch);
  try {
    const { port, token } = await readSession(file);
    if (process.platform !== 'win32') {
      expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    const send = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/tool`, {
      method: 'POST', headers, body: JSON.stringify({ method: 'list' }),
    });
    expect((await send({})).status).toBe(401);
    expect((await send({ authorization: `Bearer ${'0'.repeat(64)}` })).status).toBe(401);
    expect((await send({ authorization: `Bearer ${token}`, origin: 'http://localhost' })).status).toBe(401);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await (await send({ authorization: `Bearer ${token}` })).json()).toEqual({ data: { method: 'list' } });
  } finally {
    await stop();
    await expect(readSession(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(dir, { recursive: true, force: true });
  }
});

test('default discovery uses the same stable vendor directory on Linux and Windows', () => {
  expect(sessionDirectory('linux', { XDG_CONFIG_HOME: '/isolated' }, '/home/editor')).toBe('/isolated/Tilewright/mcp');
  expect(sessionDirectory('win32', { APPDATA: 'C:\\Profile\\Roaming' }, 'C:\\Profile')).toBe('C:\\Profile\\Roaming\\Tilewright\\mcp');
});

test('per-instance discovery requires a choice and shutdown removes only the owned credential', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tw-mcp-sessions-'));
  const own = instanceSessionFile(dir, process.pid);
  const other = instanceSessionFile(dir, process.ppid);
  const token = newToken();
  try {
    await writeSession(own, { port: 30000, pid: process.pid, token });
    expect(await discoverSession(dir)).toBe(own);
    await writeSession(other, { port: 30001, pid: process.ppid, token: newToken() });
    await expect(discoverSession(dir)).rejects.toThrow('Several Tilewright editors');
    removeOwnedSession(own, newToken());
    expect((await readSession(own)).token).toBe(token);
    removeOwnedSession(own, token);
    await expect(readSession(own)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await discoverSession(dir)).toBe(other);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
