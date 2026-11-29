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
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url });
    expect(await ai.status()).toEqual({ hasKey: false, canStoreKey: true });
    const none = await ai.message(1, ask);
    expect(none).toMatchObject({ ok: false, kind: 'key' });
    await expect(ai.setKey('not-a-key')).rejects.toThrow(/sk-ant-/);
    await ai.setKey(KEY);
    expect(fs.readFileSync(path.join(dir, 'ai-key.bin'), 'utf8')).not.toContain(KEY);
    // a new game process reads it back from the keychain
    const again = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url });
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
    const ai = new GameAi({ safeStorage: fakeKeychain, userData: () => dir, baseURL: mock.url });
    await ai.setKey(KEY);
    mock.enqueue({ status: 401, message: 'invalid x-api-key' });
    const r = await ai.message(3, ask);
    expect(r).toMatchObject({ ok: false, kind: 'key', retryable: false });
  });
});

describe('Claude for games: big documents', () => {
  it('lets a book-sized PDF through, and stops anything past the API\'s 32 MB', () => {
    const doc = (chars: number) => ({ ...ask, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'A'.repeat(chars) } }] }] });
    expect(checkRequest(doc(30_000_000))).toBeNull();
    expect(checkRequest(doc(46_000_000))).toMatch(/too large/);
  });
});
