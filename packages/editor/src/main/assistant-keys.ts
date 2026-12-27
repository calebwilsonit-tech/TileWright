const PROVIDER = /^[A-Za-z0-9_.-]{1,80}$/;
const PLUGIN = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;

export function pictureKeyId(plugin: unknown, provider: unknown): string {
  if (typeof plugin !== 'string' || !PLUGIN.test(plugin) || typeof provider !== 'string' || !PROVIDER.test(provider)) {
    throw new Error('That is not a picture provider.');
  }
  return `picture:${plugin}:${provider}`;
}

export function checkProviderKeyId(id: unknown): string {
  if (id === 'ai:openai' || id === 'ai:gemini') return id;
  if (typeof id === 'string') {
    const [kind, plugin, provider, extra] = id.split(':');
    if (kind === 'picture' && extra === undefined) return pictureKeyId(plugin, provider);
  }
  throw new Error('That is not an assistant or picture provider.');
}

export function secureKeyStorage(platform: string, available: boolean, backend: string): boolean {
  return available && (platform !== 'linux' || (backend !== 'basic_text' && backend !== 'unknown'));
}
