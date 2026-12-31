/**
 * GLTFLoader fetches JSON glTF buffers, including data URIs. The player permits blob fetches,
 * and project assets live behind a file bridge. Resolve both here without expanding the page's CSP.
 */
export async function withGltfResources<T>(
  file: string,
  bytes: Uint8Array,
  read: (path: string) => Promise<Uint8Array | null>,
  parse: (json: string) => Promise<T>,
): Promise<T> {
  const json = JSON.parse(new TextDecoder().decode(bytes)) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  const urls = new Map<string, string>();
  const folder = file.slice(0, file.lastIndexOf('/') + 1);
  try {
    for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
      if (!item.uri) continue;
      const uri = item.uri;
      let url = urls.get(uri);
      if (!url) {
        let data: Uint8Array | null;
        let type = 'application/octet-stream';
        const embedded = /^data:([\w.+/-]+);base64,/i.exec(uri);
        if (embedded) {
          type = embedded[1]!;
          data = Uint8Array.from(atob(uri.slice(embedded[0].length)), (c) => c.charCodeAt(0));
        } else {
          const relative = decodeURIComponent(uri).replace(/^\.\//, '');
          if (/[:\\?#]/.test(relative) || relative.split('/').some((p) => !p || p === '..' || p === '.')) throw new Error('Expected a local glTF resource.');
          data = await read(folder + relative);
          if (!data) throw new Error(`Missing glTF resource: ${relative}`);
          if (/\.(png|jpe?g|webp)$/i.test(relative)) type = 'image/' + relative.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg');
        }
        url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type }));
        urls.set(uri, url);
      }
      item.uri = url;
    }
    return await parse(JSON.stringify(json));
  } finally {
    for (const url of urls.values()) URL.revokeObjectURL(url);
  }
}
