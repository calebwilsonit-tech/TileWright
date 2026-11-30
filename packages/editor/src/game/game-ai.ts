import type Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createModelClient, friendlyError } from '@tilewright/assistant/src/sdk-client';
import { createCliClient, findClaudeCli } from '@tilewright/assistant/src/cli-client';
import type { ModelRequest } from '@tilewright/assistant/src/agent';

/**
 * Claude for games: a game can ask Claude things (a dungeon master that narrates, characters that talk) with the player's own
 * Anthropic API key. The key is kept here, in the game's main process, with the operating system's keychain (Electron
 * safeStorage) in the game's own data folder. The game's page never sees it: it sends a request and gets the answer.
 *
 * Plugins reach it as `api.ai`, with the "ai" permission. The request is the Messages API's own (model, system, tools,
 * messages...); this side checks its shape, adds the key, streams it (long answers do not time out), and asks the API to try
 * another model when the first one declines (server-side fallback).
 */

export type AiMode = 'auto' | 'api' | 'cli';

export interface AiStatus {
  hasKey: boolean;
  canStoreKey: boolean;
  /** Claude Code is on this computer: the player's Claude subscription can answer, with no API key. */
  cli: boolean;
  mode: AiMode;
  /** Who answers now: the key, Claude Code, or nobody yet. */
  using: 'api' | 'cli' | null;
}

export type AiAnswer = { ok: true; message: Anthropic.Message } | { ok: false; kind: string; error: string; retryable: boolean };

/** The parts of the main process this needs (Electron's safeStorage, where the game keeps its data). */
export interface AiDeps {
  safeStorage: { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string };
  userData: () => string;
  /** Tests point the SDK at a stand-in server. */
  baseURL?: string;
  /** Where Claude Code is (tests use a stand-in; normally it is looked for). */
  cli?: () => { command: string; prefixArgs?: string[] } | null;
}

const MAX_TOKENS = 64_000;

/** Check a request from a game before it goes out: a known shape, a Claude model, a sane size. Returns why not, or null. */
export function checkRequest(r: unknown): string | null {
  if (!r || typeof r !== 'object') return 'The request is not an object.';
  const q = r as Record<string, unknown>;
  if (typeof q.model !== 'string' || !/^claude-[a-z0-9.-]{1,60}$/.test(q.model)) return 'The request names no Claude model.';
  if (typeof q.max_tokens !== 'number' || q.max_tokens < 1 || q.max_tokens > MAX_TOKENS) return `max_tokens must be between 1 and ${MAX_TOKENS}.`;
  if (!Array.isArray(q.messages) || q.messages.length === 0) return 'The request has no messages.';
  if ('stream' in q) return 'Leave out "stream": the answer is streamed here.';
  // a PDF the API reads directly can be up to 32 MB, which is about 43 million characters once base64 encoded
  if (JSON.stringify(q).length > 45_000_000) return 'The request is too large (the API takes documents of up to 32 MB).';
  return null;
}

export class GameAi {
  private key: string | null | undefined;
  private mode: AiMode | undefined;
  private running = new Map<number, AbortController>();

  constructor(private readonly deps: AiDeps) {}

  private file(): string {
    return path.join(this.deps.userData(), 'ai-key.bin');
  }

  private async readKey(): Promise<string | null> {
    if (this.key !== undefined) return this.key;
    try {
      const bytes = await fs.readFile(this.file());
      this.key = this.deps.safeStorage.isEncryptionAvailable() ? this.deps.safeStorage.decryptString(bytes) : null;
    } catch {
      this.key = null;
    }
    return this.key;
  }

  private cliAt(): { command: string; prefixArgs?: string[] } | null {
    if (this.deps.cli) return this.deps.cli();
    const command = findClaudeCli();
    return command ? { command } : null;
  }

  private async readMode(): Promise<AiMode> {
    if (this.mode) return this.mode;
    try {
      const m = (await fs.readFile(path.join(this.deps.userData(), 'ai-mode.txt'), 'utf8')).trim();
      this.mode = m === 'api' || m === 'cli' ? m : 'auto';
    } catch {
      this.mode = 'auto';
    }
    return this.mode;
  }

  /** Who answers: the key, Claude Code (the player's subscription), or nobody. 'auto' prefers a saved key. */
  private async using(): Promise<'api' | 'cli' | null> {
    const mode = await this.readMode();
    const key = !!(await this.readKey());
    const cli = !!this.cliAt();
    if (mode === 'api') return key ? 'api' : null;
    if (mode === 'cli') return cli ? 'cli' : null;
    return key ? 'api' : cli ? 'cli' : null;
  }

  async status(): Promise<AiStatus> {
    return { hasKey: !!(await this.readKey()), canStoreKey: this.deps.safeStorage.isEncryptionAvailable(), cli: !!this.cliAt(), mode: await this.readMode(), using: await this.using() };
  }

  async setMode(mode: unknown): Promise<void> {
    if (mode !== 'auto' && mode !== 'api' && mode !== 'cli') throw new Error('The choice is "auto", "api" or "cli".');
    await fs.mkdir(this.deps.userData(), { recursive: true });
    await fs.writeFile(path.join(this.deps.userData(), 'ai-mode.txt'), mode, 'utf8');
    this.mode = mode;
  }

  async setKey(key: unknown): Promise<void> {
    if (typeof key !== 'string' || !/^sk-ant-[A-Za-z0-9_-]{10,}$/.test(key.trim())) throw new Error('That does not look like an Anthropic API key (it starts with "sk-ant-").');
    if (!this.deps.safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure place to keep the key (no system keychain), so it was not saved.');
    await fs.mkdir(this.deps.userData(), { recursive: true });
    await fs.writeFile(this.file(), this.deps.safeStorage.encryptString(key.trim()));
    this.key = key.trim();
  }

  async clearKey(): Promise<void> {
    await fs.rm(this.file(), { force: true });
    this.key = null;
  }

  /** Ask Claude. `id` lets the page cancel it. */
  async message(id: number, request: unknown): Promise<AiAnswer> {
    const why = checkRequest(request);
    if (why) return { ok: false, kind: 'request', error: why, retryable: false };
    const who = await this.using();
    if (!who) {
      const error = (await this.readMode()) === 'cli' ? 'Claude Code is not installed on this computer. Install it (claude.com/code) and run "claude" once to sign in, or use an API key.' : 'There is no Anthropic API key yet. Add one in the game\'s settings, or install Claude Code to use your Claude subscription instead.';
      return { ok: false, kind: 'key', error, retryable: false };
    }
    const key = await this.readKey();
    const ctrl = new AbortController();
    this.running.set(id, ctrl);
    try {
      const at = this.cliAt();
      const client = who === 'cli' && at ? createCliClient(at) : createModelClient({ apiKey: key!, ...(this.deps.baseURL ? { baseURL: this.deps.baseURL } : {}) });
      const message = await client.stream({ request: request as unknown as ModelRequest, signal: ctrl.signal, fallback: true, onText: () => undefined, onThinking: () => undefined });
      return { ok: true, message };
    } catch (e) {
      const f = friendlyError(e);
      return { ok: false, kind: f.kind, error: f.message, retryable: f.retryable };
    } finally {
      this.running.delete(id);
    }
  }

  cancel(id: number): void {
    this.running.get(id)?.abort();
  }
}

/** The game window's side (`ai:*` channels). `allowed` says whether the sender is a game window. */
export function registerGameAi(
  ipc: { handle(channel: string, fn: (e: { sender: { id: number } }, ...args: unknown[]) => unknown): void },
  prefix: string,
  ai: GameAi,
  allowed: (senderId: number) => boolean,
): void {
  const guard = (id: number): void => {
    if (!allowed(id)) throw new Error('This window is not a game.');
  };
  ipc.handle(prefix + 'ai:status', (e) => (guard(e.sender.id), ai.status()));
  ipc.handle(prefix + 'ai:set-key', (e, key) => (guard(e.sender.id), ai.setKey(key)));
  ipc.handle(prefix + 'ai:set-mode', (e, mode) => (guard(e.sender.id), ai.setMode(mode)));
  ipc.handle(prefix + 'ai:clear-key', (e) => (guard(e.sender.id), ai.clearKey()));
  ipc.handle(prefix + 'ai:message', (e, id, request) => (guard(e.sender.id), ai.message(Number(id), request)));
  ipc.handle(prefix + 'ai:cancel', (e, id) => (guard(e.sender.id), ai.cancel(Number(id))));
}
