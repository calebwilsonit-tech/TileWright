import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { startBridge } from './bridge';
import { readSession } from './session';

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
