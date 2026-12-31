import { expect, it, vi } from 'vitest';
import { withGltfResources } from './gltf-resources';

it('resolves embedded and local glTF buffers during parsing and revokes the URLs afterwards', async () => {
  const json = new TextEncoder().encode(JSON.stringify({ buffers: [{ uri: 'data:application/octet-stream;base64,AQI=' }, { uri: 'move%20keys.bin' }] }));
  const read = vi.fn(async () => Uint8Array.of(3, 4));
  const urls = await withGltfResources('assets/models/test.gltf', json, read, async (text) => {
    const urls = (JSON.parse(text).buffers as { uri: string }[]).map((b) => b.uri);
    const decoded = await Promise.all(urls.map(async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())]));
    expect(decoded).toEqual([[1, 2], [3, 4]]);
    return urls;
  });
  expect(read).toHaveBeenCalledWith('assets/models/move keys.bin');
  await expect(fetch(urls[0]!)).rejects.toThrow();
});

it('never opens a glTF dependency outside the model folder', async () => {
  const read = vi.fn();
  for (const uri of ['../x', '%2E%2E/x', '/private', 'https://example.invalid/x', 'file:secret']) {
    const data = new TextEncoder().encode(JSON.stringify({ buffers: [{ uri }] }));
    await expect(withGltfResources('test.gltf', data, read, async () => null)).rejects.toThrow(/local glTF/);
  }
  expect(read).not.toHaveBeenCalled();
});
