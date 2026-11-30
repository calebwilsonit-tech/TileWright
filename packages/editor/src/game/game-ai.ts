import type Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createModelClient, friendlyError } from '@tilewright/assistant/src/sdk-client';
import { createCliClient, findClaudeCli } from '@tilewright/assistant/src/cli-client';
import { PROVIDERS, createOpenAiClient, localModels, type ProviderId } from '@tilewright/assistant/src/openai-client';
import type { ModelClient, ModelRequest } from '@tilewright/assistant/src/agent';

/**
 * Claude for games: a game can ask Claude things (a dungeon master that narrates, characters that talk) with the player's own
 * Anthropic API key. The key is kept here, in the game's main process, with the operating system's keychain (Electron
 * safeStorage) in the game's own data folder. The game's page never sees it: it sends a request and gets the answer.
 *
 * Plugins reach it as `api.ai`, with the "ai" permission. The request is the Messages API's own (model, system, tools,
 * messages...); this side checks its shape, adds the key, streams it (long answers do not time out), and asks the API to try
 * another model when the first one declines (server-side fallback).
 */

export type AiMode = 'auto' | 'api' | 'cli' | 'openai' | 'gemini' | 'local';
export type AiUsing = 'api' | 'cli' | 'openai' | 'gemini' | 'local' | null;

export interface AiStatus {
  hasKey: boolean;
  canStoreKey: boolean;
  /** Claude Code is on this computer: the player's Claude subscription can answer, with no API key. */
  cli: boolean;
  mode: AiMode;
  /** Who answers now: an Anthropic key, Claude Code, OpenAI, Gemini, a model on this computer, or nobody yet. */
  using: AiUsing;
  /** The other providers: whether each has its key, the model each uses; the models on this computer. */
  providers: { openai: { hasKey: boolean; model: string }; gemini: { hasKey: boolean; model: string }; local: { models: string[]; model: string } };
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
  /** Where the model on this computer answers (tests use a stand-in; normally Ollama's address). */
  localURL?: string;
  /** The models on this computer (tests say; normally asked of the local server). */
  localModels?: () => Promise<string[]>;
  /** Another address for OpenAI or Gemini (tests). */
  providerURL?: (p: 'openai' | 'gemini') => string | undefined;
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

/** The providers that need a key, and what their keys look like. */
const KEYED: Record<'anthropic' | 'openai' | 'gemini', { file: string; label: string; ok: RegExp; hint: string }> = {
  anthropic: { file: 'ai-key.bin', label: 'Anthropic', ok: /^sk-ant-[A-Za-z0-9_-]{10,}$/, hint: 'it starts with "sk-ant-"' },
  openai: { file: 'ai-key-openai.bin', label: 'OpenAI', ok: /^sk-[A-Za-z0-9_-]{16,}$/, hint: 'it starts with "sk-"' },
  gemini: { file: 'ai-key-gemini.bin', label: 'Google Gemini', ok: /^[A-Za-z0-9_-]{30,}$/, hint: 'from Google AI Studio' },
};
type Keyed = keyof typeof KEYED;
const MODES: readonly AiMode[] = ['auto', 'api', 'cli', 'openai', 'gemini', 'local'];

export class GameAi {
  private keys = new Map<Keyed, string | null>();
  private mode: AiMode | undefined;
  private models: Partial<Record<ProviderId, string>> | undefined;
  private running = new Map<number, AbortController>();

  constructor(private readonly deps: AiDeps) {}

  private async readKey(which: Keyed = 'anthropic'): Promise<string | null> {
    if (this.keys.has(which)) return this.keys.get(which)!;
    let key: string | null;
    try {
      const bytes = await fs.readFile(path.join(this.deps.userData(), KEYED[which].file));
      key = this.deps.safeStorage.isEncryptionAvailable() ? this.deps.safeStorage.decryptString(bytes) : null;
    } catch {
      key = null;
    }
    this.keys.set(which, key);
    return key;
  }

  private cliAt(): { command: string; prefixArgs?: string[] } | null {
    if (this.deps.cli) return this.deps.cli();
    const command = findClaudeCli();
    return command ? { command } : null;
  }

  private async readMode(): Promise<AiMode> {
    if (this.mode) return this.mode;
    try {
      const m = (await fs.readFile(path.join(this.deps.userData(), 'ai-mode.txt'), 'utf8')).trim() as AiMode;
      this.mode = MODES.includes(m) ? m : 'auto';
    } catch {
      this.mode = 'auto';
    }
    return this.mode;
  }

  private async readModels(): Promise<Partial<Record<ProviderId, string>>> {
    if (this.models) return this.models;
    try {
      this.models = JSON.parse(await fs.readFile(path.join(this.deps.userData(), 'ai-models.json'), 'utf8')) as Partial<Record<ProviderId, string>>;
    } catch {
      this.models = {};
    }
    return this.models;
  }

  /** The models on this computer (Ollama or LM Studio), asked quickly. */
  private local(): Promise<string[]> {
    return this.deps.localModels ? this.deps.localModels() : localModels(this.deps.localURL);
  }

  /** The model a provider uses: the one chosen, else its usual one (for a local server, the first it has). */
  private async modelFor(p: ProviderId, local?: string[]): Promise<string> {
    const chosen = (await this.readModels())[p];
    if (chosen) return chosen;
    if (p === 'local') return (local ?? (await this.local()))[0] ?? '';
    return PROVIDERS[p].defaultModel;
  }

  /**
   * Who answers. A choice made is kept to; 'auto' takes the first that is set up: an Anthropic key, Claude Code, an OpenAI
   * key, a Gemini key, a model on this computer.
   */
  private async using(local?: string[]): Promise<AiUsing> {
    const mode = await this.readMode();
    const has = async (k: Keyed) => !!(await this.readKey(k));
    const cli = !!this.cliAt();
    const localUp = async () => (local ?? (await this.local())).length > 0;
    if (mode === 'api') return (await has('anthropic')) ? 'api' : null;
    if (mode === 'cli') return cli ? 'cli' : null;
    if (mode === 'openai' || mode === 'gemini') return (await has(mode)) ? mode : null;
    if (mode === 'local') return (await localUp()) ? 'local' : null;
    if (await has('anthropic')) return 'api';
    if (cli) return 'cli';
    if (await has('openai')) return 'openai';
    if (await has('gemini')) return 'gemini';
    return (await localUp()) ? 'local' : null;
  }

  async status(): Promise<AiStatus> {
    const local = await this.local();
    return {
      hasKey: !!(await this.readKey()),
      canStoreKey: this.deps.safeStorage.isEncryptionAvailable(),
      cli: !!this.cliAt(),
      mode: await this.readMode(),
      using: await this.using(local),
      providers: {
        openai: { hasKey: !!(await this.readKey('openai')), model: await this.modelFor('openai') },
        gemini: { hasKey: !!(await this.readKey('gemini')), model: await this.modelFor('gemini') },
        local: { models: local, model: await this.modelFor('local', local) },
      },
    };
  }

  async setMode(mode: unknown): Promise<void> {
    if (!MODES.includes(mode as AiMode)) throw new Error(`The choice is one of: ${MODES.join(', ')}.`);
    await fs.mkdir(this.deps.userData(), { recursive: true });
    await fs.writeFile(path.join(this.deps.userData(), 'ai-mode.txt'), String(mode), 'utf8');
    this.mode = mode as AiMode;
  }

  /** The model another provider uses ('' for its usual one). */
  async setModel(provider: unknown, model: unknown): Promise<void> {
    if (provider !== 'openai' && provider !== 'gemini' && provider !== 'local') throw new Error('The provider is openai, gemini or local.');
    if (typeof model !== 'string' || model.length > 120 || /[\s"'<>]/.test(model.trim())) throw new Error('That is not a model name.');
    const models = { ...(await this.readModels()) };
    if (model.trim()) models[provider] = model.trim();
    else delete models[provider];
    await fs.mkdir(this.deps.userData(), { recursive: true });
    await fs.writeFile(path.join(this.deps.userData(), 'ai-models.json'), JSON.stringify(models), 'utf8');
    this.models = models;
  }

  /** Keep a provider's key (Anthropic's when none is named) in the system keychain. */
  async setKey(key: unknown, provider: unknown = 'anthropic'): Promise<void> {
    const which = (provider ?? 'anthropic') as Keyed;
    const k = KEYED[which];
    if (!k) throw new Error('The provider is anthropic, openai or gemini.');
    if (typeof key !== 'string' || !k.ok.test(key.trim())) throw new Error(`That does not look like a ${k.label} API key (${k.hint}).`);
    if (!this.deps.safeStorage.isEncryptionAvailable()) throw new Error('This computer has no secure place to keep the key (no system keychain), so it was not saved.');
    await fs.mkdir(this.deps.userData(), { recursive: true });
    await fs.writeFile(path.join(this.deps.userData(), k.file), this.deps.safeStorage.encryptString(key.trim()));
    this.keys.set(which, key.trim());
  }

  async clearKey(provider: unknown = 'anthropic'): Promise<void> {
    const which = (provider ?? 'anthropic') as Keyed;
    if (!KEYED[which]) return;
    await fs.rm(path.join(this.deps.userData(), KEYED[which].file), { force: true });
    this.keys.set(which, null);
  }

  /** Ask the AI the player chose (a Claude request; other providers get it translated). `id` lets the page cancel it. */
  async message(id: number, request: unknown): Promise<AiAnswer> {
    const why = checkRequest(request);
    if (why) return { ok: false, kind: 'request', error: why, retryable: false };
    const who = await this.using();
    if (!who) {
      const mode = await this.readMode();
      const error =
        mode === 'cli'
          ? 'Claude Code is not installed on this computer. Install it (claude.com/code) and run "claude" once to sign in, or use an API key.'
          : mode === 'openai' || mode === 'gemini'
            ? `There is no ${KEYED[mode].label} API key yet. Add one in the game's settings.`
            : mode === 'local'
              ? 'No model is running on this computer. Start Ollama or LM Studio (with a model), then try again.'
              : "No AI is set up yet. Add an API key in the game's settings (Anthropic, OpenAI or Gemini), install Claude Code to use your Claude subscription, or run a model on this computer.";
      return { ok: false, kind: 'key', error, retryable: false };
    }
    const ctrl = new AbortController();
    this.running.set(id, ctrl);
    try {
      let client: ModelClient;
      if (who === 'cli') client = createCliClient(this.cliAt()!);
      else if (who === 'api') client = createModelClient({ apiKey: (await this.readKey())!, ...(this.deps.baseURL ? { baseURL: this.deps.baseURL } : {}) });
      else {
        const baseURL = who === 'local' ? this.deps.localURL : this.deps.providerURL?.(who);
        client = createOpenAiClient({ provider: who, apiKey: who === 'local' ? undefined : ((await this.readKey(who)) ?? undefined), model: await this.modelFor(who), ...(baseURL ? { baseURL } : {}) });
      }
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
  ipc.handle(prefix + 'ai:set-key', (e, key, provider) => (guard(e.sender.id), ai.setKey(key, provider)));
  ipc.handle(prefix + 'ai:set-model', (e, provider, model) => (guard(e.sender.id), ai.setModel(provider, model)));
  ipc.handle(prefix + 'ai:set-mode', (e, mode) => (guard(e.sender.id), ai.setMode(mode)));
  ipc.handle(prefix + 'ai:clear-key', (e, provider) => (guard(e.sender.id), ai.clearKey(provider)));
  ipc.handle(prefix + 'ai:message', (e, id, request) => (guard(e.sender.id), ai.message(Number(id), request)));
  ipc.handle(prefix + 'ai:cancel', (e, id) => (guard(e.sender.id), ai.cancel(Number(id))));
}
