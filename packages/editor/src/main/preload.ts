import type { BridgeCall } from '../shared/mcp';
import { contextBridge, ipcRenderer, webFrame } from 'electron';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>;

/**
 * The only door between the editor UI and the computer. File access is limited to folders the user chose
 * (enforced in the main process), and there is no way to run commands from here.
 *
 * The page does not get the door as a global. It gets `unlock`, which hands the door over once, to the first code that asks (the
 * editor's own, at startup, before any plugin runs); after that the global holds nothing. Plugins from outside run in this same
 * window, so a global door would be theirs too. (End-to-end tests ask for `testHooks`, which keeps the door where tests can see it.)
 */
const testHooks = process.env.TILEWRIGHT_TEST_DIR !== undefined && process.env.TILEWRIGHT_TEST_HOOKS !== '0';
const door = {
  platform: process.platform,
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
  info: () => invoke('app:info'),
  chooseFolder: (title: string) => invoke<string | null>('dialog:chooseFolder', title),
  importFile: (title: string, extensions: string[]) => invoke<{ name: string; bytes: Uint8Array } | null>('dialog:importFile', title, extensions),
  downloadModelUrl: (url: string) => invoke<{ name: string; bytes: Uint8Array }>('models:downloadUrl', url),
  openExternal: (url: string) => invoke<void>('shell:openExternal', url),
  saveFile: (title: string, suggested: string, text: string) => invoke<string | null>('dialog:saveFile', title, suggested, text),
  hubRequest: (req: { method: string; url: string; token?: string; body?: string }) => invoke<{ status: number; text: string; version: string }>('hub:request', req),
  fs: {
    read: (file: string) => invoke<string>('fs:read', file),
    readBinary: (file: string) => invoke<Uint8Array>('fs:readBinary', file),
    writeBinary: (file: string, bytes: Uint8Array) => invoke<void>('fs:writeBinary', file, bytes),
    writeBinaryNew: (file: string, bytes: Uint8Array) => invoke<boolean>('fs:writeBinaryNew', file, bytes),
    write: (file: string, text: string) => invoke<void>('fs:write', file, text),
    exists: (file: string) => invoke<boolean>('fs:exists', file),
    remove: (file: string) => invoke<void>('fs:remove', file),
    list: (dir: string) => invoke<{ name: string; dir: boolean; size?: number }[]>('fs:list', dir),
  },
  projectsFolder: {
    get: () => invoke<string>('projects:folder'),
    choose: () => invoke<string | null>('projects:choose-folder'),
    prepare: () => invoke<string>('projects:prepare-folder'),
    checkDestination: (dir: string) => invoke<void>('projects:check-destination', dir),
  },
  editorClose: (confirm: () => Promise<boolean>) => {
    ipcRenderer.on('editor:close-request', () => {
      void confirm().then(
        (approved) => ipcRenderer.send('editor:close-response', approved),
        () => ipcRenderer.send('editor:close-response', false),
      );
    });
    ipcRenderer.send('editor:close-ready');
  },
  project: {
    readViewportAsset: (root: string, relative: string) => invoke<Uint8Array>('project:read-viewport-asset', root, relative),
    unsaved: (detail: string) => invoke<'save' | 'discard' | 'cancel'>('project:unsaved', detail),
    trustScripts: (dir: string) => invoke<boolean>('project:trust-scripts', dir),
    watch: (dir: string) => invoke<void>('project:watch', dir),
    unwatch: () => invoke<void>('project:unwatch'),
    onChanged: (fn: (ev: { dir: string; relPath: string }) => void) => {
      const l = (_e: unknown, ev: { dir: string; relPath: string }): void => fn(ev);
      ipcRenderer.on('project:changed', l);
      return () => ipcRenderer.removeListener('project:changed', l);
    },
  },
  plugins: {
    store: () => invoke<string>('plugins:store'),
    list: () => invoke('plugins:list'),
    installFolder: (dir: string) => invoke('plugins:install-folder', dir),
    installBundle: (text: string) => invoke('plugins:install-bundle', text),
    fetch: (address: string) => invoke<string>('plugins:fetch', address),
    remove: (id: string, version?: string) => invoke<void>('plugins:remove', id, version),
    watch: (dir: string) => invoke<void>('plugins:watch', dir),
    unwatch: (dir: string) => invoke<void>('plugins:unwatch', dir),
    runProgram: (pluginId: string, command: string, args: string[]) => invoke('plugins:run-program', pluginId, command, args),
    onChanged: (fn: (dir: string) => void) => {
      const l = (_e: unknown, dir: string): void => fn(dir);
      ipcRenderer.on('plugins:changed', l);
      return () => ipcRenderer.removeListener('plugins:changed', l);
    },
  },
  settings: {
    get: () => invoke<Record<string, unknown>>('settings:get'),
    set: (s: Record<string, unknown>) => invoke<void>('settings:set', s),
  },
  mcp: {
    ready: () => ipcRenderer.send('mcp:ready'),
    result: (id: string, out: unknown) => ipcRenderer.send('mcp:result', id, out),
    onRequest: (fn: (call: BridgeCall) => void) => { ipcRenderer.on('mcp:request', (_e, call: BridgeCall) => fn(call)); },
    onCancel: (fn: (id: string) => void) => { ipcRenderer.on('mcp:cancel', (_e, id: string) => fn(id)); },
  },
  assistant: {
    projectFile: (request: unknown) => invoke('assistant:project-file', request),
    capture: () => invoke<string>('assistant:capture'),
    status: () => invoke('assistant:status'),
    setKey: (key: string) => invoke('assistant:set-key', key),
    clearKey: () => invoke('assistant:clear-key'),
    providerKey: {
      has: (id: string) => invoke<boolean>('assistant:provider-key-has', id),
      /** Make a request for a picture provider with its key put in by the main process (the key itself is never handed over). */
      fetch: (req: { provider: string; plugin: string; url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array }) => invoke<{ status: number; body: Uint8Array }>('assistant:provider-fetch', req),
      set: (id: string, key: string) => invoke<void>('assistant:provider-key-set', id, key),
      clear: (id: string) => invoke<void>('assistant:provider-key-clear', id),
    },
    send: (args: unknown) => invoke('assistant:send', args),
    retry: (settings: unknown) => invoke('assistant:retry', settings),
    cancel: () => invoke<void>('assistant:cancel'),
    reset: () => invoke<void>('assistant:reset'),
    toolResult: (callId: string, out: unknown) => invoke<void>('assistant:tool-result', callId, out),
    onEvent: (fn: (ev: unknown) => void) => {
      const l = (_e: unknown, ev: unknown): void => fn(ev);
      ipcRenderer.on('assistant:event', l);
      return () => ipcRenderer.removeListener('assistant:event', l);
    },
    onToolCall: (fn: (call: unknown) => void) => {
      const l = (_e: unknown, call: unknown): void => fn(call);
      ipcRenderer.on('assistant:tool-call', l);
      return () => ipcRenderer.removeListener('assistant:tool-call', l);
    },
  },
  ui: {
    /** Make everything in the window this many times bigger (the accessibility text size). */
    setZoom: (factor: number) => webFrame.setZoomFactor(Math.min(3, Math.max(0.5, factor))),
  },
  exporter: {
    info: () => invoke('export:info'),
    build: (job: unknown) => invoke('export:build', job),
    onProgress: (fn: (text: string) => void) => {
      const l = (_e: unknown, text: string): void => fn(text);
      ipcRenderer.on('export:progress', l);
      return () => ipcRenderer.removeListener('export:progress', l);
    },
  },
  assets: {
    run: (projectDir: string, name: string, input: unknown, deny?: readonly string[], background?: boolean) => invoke<{ text: string; images: { name: string; png: Uint8Array }[]; files: string[]; backup?: string }>('assets:run', projectDir, name, input, deny, background),
    plan: (projectDir: string, name: string, deny?: readonly string[]) => invoke<{ files: { path: string; exists: boolean }[]; others: string[] }>('assets:plan', projectDir, name, deny),
    undo: (projectDir: string, backup: string) => invoke<string[]>('assets:undo', projectDir, backup),
    cancel: () => invoke<void>('assets:cancel'),
    onProgress: (fn: (line: string) => void) => {
      const l = (_e: unknown, line: string): void => fn(line);
      ipcRenderer.on('assets:progress', l);
      return () => ipcRenderer.removeListener('assets:progress', l);
    },
  },
  preview: {
    open: (job: unknown) => invoke<{ windows: number }>('preview:open', job),
  },
  samples: {
    list: () => invoke<{ id: string; name: string; thumbnail?: string }[]>('sample:list'),
    copy: (id: string, parentDir: string) => invoke<string>('sample:copy', id, parentDir),
  },
  recent: {
    list: () => invoke<{ dir: string; name: string; opened: number; thumbnail?: string }[]>('recent:list'),
    add: (dir: string, name: string) => invoke<void>('recent:add', dir, name),
    remove: (dir: string) => invoke<void>('recent:remove', dir),
    allow: (dir: string) => invoke<string>('recent:open-allowed', dir),
  },
  updater: {
    check: () => invoke('updater:check'),
    download: () => invoke<{ path: string; name: string }>('updater:download'),
    install: () => invoke<{ launched: boolean }>('updater:install'),
    openRelease: (url?: string) => invoke<void>('updater:open-release', url),
    onProgress: (fn: (p: { received: number; total: number; percent: number }) => void) => {
      const l = (_e: unknown, p: { received: number; total: number; percent: number }): void => fn(p);
      ipcRenderer.on('updater:progress', l);
      return () => ipcRenderer.removeListener('updater:progress', l);
    },
  },
};
let handedOver = false;
contextBridge.exposeInMainWorld(
  'tilewright',
  testHooks
    ? { ...door, testHooks: true }
    : {
        testHooks: false,
        platform: process.platform,
        unlock: () => {
          if (handedOver) return null;
          handedOver = true;
          return door;
        },
      },
);
