import type { BridgeCall } from '../../shared/mcp';
import type { ExportJob, ExportResult, PreviewJob } from '@tilewright/exporter';

export interface AssistantStatus {
  hasKey: boolean;
  canStoreKey: boolean;
  customEndpoint: boolean;
  busy: boolean;
  started: boolean;
  /** Where Claude Code is on this computer (null: not installed), for using a Claude subscription instead of a key. */
  cli: string | null;
  /** Whether OpenAI's and Gemini's keys are kept here; the models a local server (Ollama, LM Studio) has. */
  keys: { openai: boolean; gemini: boolean };
  local: string[];
}

export type AssistantEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number }; cost: number; run: { cost: number; tokens: number } }
  | { type: 'done'; result: { stopReason: string; text: string; notice?: string } }
  | { type: 'error'; message: string; kind: string; retryable: boolean };

export interface AssistantToolCall {
  callId: string;
  name: string;
  kind: 'read' | 'act';
  input: Record<string, unknown>;
}

/** Typed view of what the preload script exposes as `window.tilewright`. */
export interface TilewrightApi {
  platform: string;
  versions: { electron: string; chrome: string };
  info(): Promise<{ version: string; userData: string; library: string; testMode: boolean; platform: string; commit?: string; release?: boolean; builtAt?: string }>;
  chooseFolder(title: string): Promise<string | null>;
  importFile(title: string, extensions: string[]): Promise<{ name: string; bytes: Uint8Array } | null>;
  downloadModelUrl?(url: string): Promise<{ name: string; bytes: Uint8Array }>;
  openExternal?(url: string): Promise<void>;
  /** Pick where to save a text file (an asset pack); returns where it went, or null when cancelled. */
  saveFile(title: string, suggested: string, text: string): Promise<string | null>;
  /** A request to an asset hub, made by the main process. */
  hubRequest(req: { method: string; url: string; token?: string; body?: string }): Promise<{ status: number; text: string; version: string }>;
  fs: {
    read(file: string): Promise<string>;
    readBinary(file: string): Promise<Uint8Array>;
    writeBinary(file: string, bytes: Uint8Array): Promise<void>;
    writeBinaryNew?(file: string, bytes: Uint8Array): Promise<boolean>;
    write(file: string, text: string): Promise<void>;
    exists(file: string): Promise<boolean>;
    remove(file: string): Promise<void>;
    list(dir: string): Promise<{ name: string; dir: boolean; size?: number }[]>;
  };
  projectsFolder: {
    get(): Promise<string>;
    choose(): Promise<string | null>;
    prepare(): Promise<string>;
    checkDestination(dir: string): Promise<void>;
  };
  editorClose(confirm: () => Promise<boolean>): void;
  project?: {
    readViewportAsset(root: string, relative: string): Promise<Uint8Array>;
    unsaved(detail: string): Promise<'save' | 'discard' | 'cancel'>;
    trustScripts(dir: string): Promise<boolean>;
    watch(dir: string): Promise<void>;
    unwatch(): Promise<void>;
    onChanged(fn: (ev: { dir: string; relPath: string }) => void): () => void;
  };
  plugins: {
    /** The folder installed plugins live in: <store>/<id>/<version>/. */
    store(): Promise<string>;
    list(): Promise<{ id: string; version: string; dir: string }[]>;
    installFolder(dir: string): Promise<{ id: string; version: string; dir: string }>;
    installBundle(text: string): Promise<{ id: string; version: string; dir: string }>;
    fetch(address: string): Promise<string>;
    remove(id: string, version?: string): Promise<void>;
    watch(dir: string): Promise<void>;
    unwatch(dir: string): Promise<void>;
    runProgram(pluginId: string, command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
    onChanged(fn: (dir: string) => void): () => void;
  };
  settings: {
    get(): Promise<Record<string, unknown>>;
    set(s: Record<string, unknown>): Promise<void>;
  };
  mcp: {
    ready(): void;
    result(id: string, out: unknown): void;
    onRequest(fn: (call: BridgeCall) => void): void;
    onCancel(fn: (id: string) => void): void;
  };
  assistant: {
    projectFile<T>(request: { root: string; relative: string; deny: string[]; op: string; text?: string }): Promise<T>;
    capture(): Promise<string>;
    status(): Promise<AssistantStatus>;
    setKey(key: string): Promise<AssistantStatus>;
    clearKey(): Promise<AssistantStatus>;
    /** Keys for the picture services plugins use, one per provider (kept by the system keychain). */
    providerKey: { has(id: string): Promise<boolean>; fetch(req: { provider: string; plugin: string; url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array }): Promise<{ status: number; body: Uint8Array }>; set(id: string, key: string): Promise<void>; clear(id: string): Promise<void> };
    send(args: { text: string; mode: string; context: string; settings: unknown; notes?: readonly string[]; attachments?: readonly { name: string; mediaType: string; data: string }[]; pluginTools?: readonly unknown[] }): Promise<{ started: boolean; reason?: string }>;
    retry(settings: unknown): Promise<{ started: boolean; reason?: string }>;
    cancel(): Promise<void>;
    reset(): Promise<void>;
    toolResult(callId: string, out: unknown): Promise<void>;
    onEvent(fn: (ev: AssistantEvent) => void): () => void;
    onToolCall(fn: (call: AssistantToolCall) => void): () => void;
  };
  exporter: {
    info(): Promise<{ platform: string; canExport: boolean; canExportWeb?: boolean; version: string }>;
    build(job: ExportJob): Promise<ExportResult>;
    onProgress(fn: (text: string) => void): () => void;
  };
  assets: {
    /** One of the 3D asset tools (packages/asset-tools), inside a project folder. */
    run(projectDir: string, name: string, input: unknown, deny?: readonly string[], background?: boolean): Promise<{ text: string; images: { name: string; png: Uint8Array }[]; files: string[]; backup?: string }>;
    /** What a modelling script of this name would write, and what is already there. */
    plan(projectDir: string, name: string, deny?: readonly string[]): Promise<{ files: { path: string; exists: boolean }[]; others: string[] }>;
    /** Put back the files a modelling script replaced. */
    undo(projectDir: string, backup: string): Promise<string[]>;
    cancel(): Promise<void>;
    onProgress(fn: (line: string) => void): () => void;
  };
  preview: {
    open(job: PreviewJob): Promise<{ windows: number }>;
  };
  samples: {
    list(): Promise<{ id: string; name: string; thumbnail?: string }[]>;
    copy(id: string, parentDir: string): Promise<string>;
  };
  recent: {
    list(): Promise<{ dir: string; name: string; opened: number; thumbnail?: string }[]>;
    add(dir: string, name: string): Promise<void>;
    remove(dir: string): Promise<void>;
    allow(dir: string): Promise<string>;
  };
  updater?: {
    check(): Promise<{
      status: 'up-to-date' | 'available' | 'error';
      current: string;
      latest?: string;
      releaseUrl?: string;
      notes?: string;
      publishedAt?: string;
      assetName?: string;
      assetUrl?: string;
      size?: number;
      sha256?: string;
      message?: string;
    }>;
    download(): Promise<{ path: string; name: string }>;
    install(): Promise<{ launched: boolean }>;
    openRelease(url?: string): Promise<void>;
    onProgress(fn: (p: { received: number; total: number; percent: number }) => void): () => void;
  };
}

declare global {
  interface Window {
    /** What the page is given: the door itself in tests, otherwise only `unlock` (see main/preload.ts). */
    tilewright: TilewrightApi & { testHooks?: boolean; unlock?: () => TilewrightApi | null };
  }
}

/**
 * The door to the computer, taken once when this file first runs (at startup, before any plugin). The page's own `window.tilewright`
 * holds nothing once the door has been handed over, so plugins that run in this window cannot reach it.
 */
const given = typeof window === 'undefined' ? undefined : window.tilewright; // (no window when tests and tools import this file)
const take = (g: typeof given): TilewrightApi | undefined => (typeof g?.unlock === 'function' ? (g.unlock() ?? undefined) : g);
let door = take(given);

/** Handles for end-to-end tests (window.__store and the like) exist only when the tests ask for them. */
export const testHooks: boolean = given?.testHooks === true;

/**
 * A game exported for web browsers makes its door in the page (player/web-door.ts). The bundler may run this file before that, so
 * a door that was not there at startup is taken the first time it is asked for: by the player, before any plugin is loaded.
 */
function rawApi(): TilewrightApi {
  return (door ??= take(typeof window === 'undefined' ? undefined : window.tilewright)) as TilewrightApi;
}

let editorApi: TilewrightApi | undefined;

async function credentialId(id: string): Promise<string> {
  if (id === 'ai:openai' || id === 'ai:gemini') return id;
  const { host } = await import('@tilewright/behaviors');
  const provider = host.ext.imageProviders.get(id);
  if (!provider?.needsKey) throw new Error('That picture provider is not registered.');
  return `picture:${provider.plugin}:${provider.id}`;
}

export function api(): TilewrightApi {
  const raw = rawApi();
  if (!raw?.assistant) return raw;
  const keys = raw.assistant.providerKey;
  return editorApi ??= {
    ...raw,
    assistant: {
      ...raw.assistant,
      providerKey: {
        has: async (id) => keys.has(await credentialId(id)),
        set: async (id, key) => keys.set(await credentialId(id), key),
        clear: async (id) => keys.clear(await credentialId(id)),
        fetch: async (req) => {
          const id = await credentialId(req.provider);
          if (id !== `picture:${req.plugin}:${req.provider}`) throw new Error('That picture provider belongs to another plugin.');
          return keys.fetch(req);
        },
      },
    },
  };
}

/** Join path parts with the separator the file already uses (Windows or POSIX). */
export function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') ? '\\' : '/';
  return [base.replace(/[\\/]+$/, ''), ...parts.map((p) => p.replace(/^[\\/]+|[\\/]+$/g, '').replace(/[\\/]/g, sep))].join(sep);
}

/** Put a handle on `window` for the end-to-end tests. In the real editor there is no such handle: plugins run in the same window and would get it. */
export function exposeForTests(name: `__${string}`, value: unknown): void {
  if (testHooks) (window as unknown as Record<string, unknown>)[name] = value;
}
