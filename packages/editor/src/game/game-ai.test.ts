import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockAnthropic } from '../../../../e2e/mock-anthropic';
import { GameAi, checkRequest } from './game-ai';

/** A keychain stand-in: "encrypts" by reversing, so the key on disk is never the plain key. */
const fakeKeychain = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from([...s].reverse().join('')), decryptString: (b: Buffer) => [...b.toString()].reverse().join('') };
const KEY = 'sk-ant-test-0123456789abcdef';

let mock: MockAnthropic;
beforeAll(async () => {
  mock = await MockAnthropic.start();
});
afterAll(async () => {
  await mock.close();
});

const ask = { model: 'claude-opus-5-5', max_tokens: 1000, messages: [{ role: 'user', content: 'Narrate the scene.' }] };

describe('Claude for games', () => {
  it('checks a request before it goes anywhere', () => {
    expect(checkRequest(ask)).toBeNull();
    expect(checkRequest({ ...ask, model: 'gpt-5' })).toMatch(/no Claude model/);
    expect(checkRequest({ ...ask, max_tokens: 1_000_000 })).toMatch(/max_tokens/);
    expect(checkRequest({ ...ask, messages: [] })).toMatch(/no messages/);
    expect(checkRequest({ ...ask, stream: true })).toMatch(/stream/);
  });

  it('keeps the key in the keychain, never in plain text, and asks Claude with it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url, cli: () => null, localModels: async () => [] });
    expect(await ai.status()).toMatchObject({ hasKey: false, canStoreKey: true, cli: false, mode: 'auto', using: null, providers: { openai: { hasKey: false, model: 'gpt-5' }, local: { models: [] } } });
    const none = await ai.message(1, ask);
    expect(none).toMatchObject({ ok: false, kind: 'key' });
    await expect(ai.setKey('not-a-key')).rejects.toThrow(/sk-ant-/);
    await ai.setKey(KEY);
    expect(fs.readFileSync(path.join(dir, 'ai-key.bin'), 'utf8')).not.toContain(KEY);
    // a new game process reads it back from the keychain
    const again = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url, cli: () => null, localModels: async () => [] });
    expect((await again.status()).hasKey).toBe(true);
    mock.enqueue({ content: [{ type: 'tool_use', id: 'tu1', name: 'narrate', input: { text: 'The torches gutter in the wind.' } }], stop: 'tool_use', usage: { input: 900, output: 40, cacheRead: 800 } });
    const r = await again.message(2, { ...ask, tools: [{ name: 'narrate', description: 'Say it', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false }, strict: true }] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.message.stop_reason).toBe('tool_use');
      expect(r.message.content[0]).toMatchObject({ type: 'tool_use', name: 'narrate', input: { text: 'The torches gutter in the wind.' } });
    }
    const sent = mock.requests.at(-1)!;
    expect(sent.headers['x-api-key']).toBe(KEY);
    expect(sent.body.model).toBe('claude-opus-5-5');
    // a refused first model is retried on another, on the API's side
    expect(String(sent.headers['anthropic-beta'])).toContain('server-side-fallback');
    await again.clearKey();
    expect((await again.status()).hasKey).toBe(false);
  });

  it('says plainly when the key is refused', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url, cli: () => null, localModels: async () => [] });
    await ai.setKey(KEY);
    mock.enqueue({ status: 401, message: 'invalid x-api-key' });
    const r = await ai.message(3, ask);
    expect(r).toMatchObject({ ok: false, kind: 'key', retryable: false });
  });
});

describe('Claude for games through Claude Code (no API key)', () => {
  /** A stand-in for `claude -p`: answers with the model it was asked for. */
  const fake = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-claude-'));
    const file = path.join(dir, 'claude.mjs');
    fs.writeFileSync(file, "let i='';process.stdin.on('data',(d)=>(i+=d));process.stdin.on('end',()=>{const a=process.argv.slice(2);console.log(JSON.stringify({type:'result',is_error:false,usage:{input_tokens:1,output_tokens:2},structured_output:{text:'The torches gutter. ('+a[a.indexOf('--model')+1]+')',tool_calls:[]}}));});");
    return file;
  };

  it("answers with the player's Claude subscription when there is no key, and keeps the choice", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
    const cli = { command: process.execPath, prefixArgs: [fake()] };
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url, cli: () => cli, localModels: async () => [] });
    expect(await ai.status()).toMatchObject({ hasKey: false, cli: true, mode: 'auto', using: 'cli' });
    const r = await ai.message(1, ask);
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.message.content[0] as { text: string }).text).toBe('The torches gutter. (claude-opus-5-5)');
    // a saved key wins in "auto"; "cli" keeps the subscription even then
    await ai.setKey(KEY);
    expect((await ai.status()).using).toBe('api');
    await ai.setMode('cli');
    const again = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url, cli: () => cli, localModels: async () => [] });
    expect(await again.status()).toMatchObject({ mode: 'cli', using: 'cli' });
    await expect(again.setMode('free')).rejects.toThrow();
  });

  it('says what to do when Claude Code was chosen and is not there', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, cli: () => null, localModels: async () => [] });
    await ai.setMode('cli');
    const r = await ai.message(2, ask);
    expect(r).toMatchObject({ ok: false, kind: 'key' });
    if (!r.ok) expect(r.error).toContain('Claude Code is not installed');
  });
});

describe('Claude for games: other providers', () => {
  /** A stand-in Chat Completions server (OpenAI's shape, which Gemini and local servers share). */
  async function chatServer(reply: string): Promise<{ url: string; seen: Record<string, unknown>[]; close(): Promise<void> }> {
    const http = await import('node:http');
    const seen: Record<string, unknown>[] = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        seen.push({ ...JSON.parse(body), auth: req.headers.authorization ?? null });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 'x', choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    return { url: `http://127.0.0.1:${port}/v1`, seen, close: () => new Promise((r) => srv.close(() => r())) };
  }

  it('answers with OpenAI by its own key and the chosen model, and keeps the keys apart', async () => {
    const s = await chatServer('The goblin snarls.');
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
      const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, cli: () => null, localModels: async () => [], providerURL: () => s.url });
      await expect(ai.setKey('not-a-key', 'openai')).rejects.toThrow(/OpenAI/);
      await ai.setKey('sk-proj-0123456789abcdefghij', 'openai');
      await ai.setModel('openai', 'gpt-5-mini');
      expect(await ai.status()).toMatchObject({ hasKey: false, using: 'openai', providers: { openai: { hasKey: true, model: 'gpt-5-mini' } } });
      expect(fs.readFileSync(path.join(dir, 'ai-key-openai.bin'), 'utf8')).not.toContain('sk-proj');
      const r = await ai.message(1, ask);
      expect(r.ok && (r.message.content[0] as { text: string }).text).toBe('The goblin snarls.');
      expect(s.seen[0]).toMatchObject({ model: 'gpt-5-mini', auth: 'Bearer sk-proj-0123456789abcdefghij' });
      // an Anthropic key, once there, comes first in "auto"
      await ai.setKey(KEY);
      expect((await ai.status()).using).toBe('api');
      await ai.setMode('openai');
      expect((await ai.status()).using).toBe('openai');
    } finally {
      await s.close();
    }
  });

  it('answers with a model on this computer, needing no key', async () => {
    const s = await chatServer('Torchlight flickers.');
    try {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-'));
      const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, cli: () => null, localModels: async () => ['qwen3:8b', 'llama3.1:8b'], localURL: s.url });
      expect(await ai.status()).toMatchObject({ using: 'local', providers: { local: { models: ['qwen3:8b', 'llama3.1:8b'], model: 'qwen3:8b' } } });
      await ai.setModel('local', 'llama3.1:8b');
      const r = await ai.message(2, ask);
      expect(r.ok).toBe(true);
      expect(s.seen[0]).toMatchObject({ model: 'llama3.1:8b', auth: null });
      // nothing running: said plainly
      const none = new GameAi({ safeStorage: fakeKeychain, userData: () => fs.mkdtempSync(path.join(os.tmpdir(), 'game-ai-')), cli: () => null, localModels: async () => [] });
      await none.setMode('local');
      const n = await none.message(3, ask);
      expect(n).toMatchObject({ ok: false, kind: 'key' });
      if (!n.ok) expect(n.error).toMatch(/Ollama or LM Studio/);
    } finally {
      await s.close();
    }
  });
});

describe('Claude for games: big documents', () => {
  it('lets a book-sized PDF through, and stops anything past the API\'s 32 MB', () => {
    const doc = (chars: number) => ({ ...ask, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'A'.repeat(chars) } }] }] });
    expect(checkRequest(doc(30_000_000))).toBeNull();
    expect(checkRequest(doc(46_000_000))).toMatch(/too large/);
  });
});
