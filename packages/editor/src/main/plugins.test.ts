import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { syncPluginFromSource } from './plugins';

describe('syncPluginFromSource', () => {
  it('refreshes an installed plugin automatically when its source folder changes', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-plugsync-'));
    try {
      const src = path.join(tmp, 'src');
      const dst = path.join(tmp, 'installed');
      await fs.mkdir(src, { recursive: true });
      await fs.mkdir(dst, { recursive: true });
      await fs.writeFile(path.join(src, 'plugin.cjs'), 'v1', 'utf8');
      await fs.writeFile(path.join(dst, 'plugin.cjs'), 'v1', 'utf8');
      await fs.writeFile(path.join(dst, '.source.json'), JSON.stringify({ source: src }), 'utf8');

      // update source with new content
      await fs.writeFile(path.join(src, 'plugin.cjs'), 'v2-updated', 'utf8');
      const found = await syncPluginFromSource(dst);
      expect(found).toBe(path.resolve(src));
      expect(await fs.readFile(path.join(dst, 'plugin.cjs'), 'utf8')).toBe('v2-updated');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
