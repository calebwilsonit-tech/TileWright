import { contextBridge, ipcRenderer } from 'electron';

// An exported game uses plain channel names. The editor's "Run in a window" starts the same page with
// `--tw-prefix=preview:` so its channels cannot be confused with the editor's own.
const prefix = process.argv.find((a) => a.startsWith('--tw-prefix='))?.slice('--tw-prefix='.length) ?? '';
const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(prefix + channel, ...args) as Promise<T>;

/**
 * The only door between a game and the computer: its own data (read), its saves (read and write), a crash log, quit. Plugins from
 * outside run in the game's page, so the door is handed over once to the first code that asks (the player, at startup) and the
 * global holds nothing after that. Tests of exported games keep it where they can see it.
 */
const testHooks = process.env.TILEWRIGHT_GAME_TEST === '1' || process.env.TILEWRIGHT_TEST_DIR !== undefined;
const door = {
  platform: process.platform,
  fs: {
    read: (file: string) => invoke<string>('fs:read', file),
    readBinary: (file: string) => invoke<Uint8Array>('fs:readBinary', file),
    writeBinary: (file: string, bytes: Uint8Array) => invoke<void>('fs:writeBinary', file, bytes),
    write: (file: string, text: string) => invoke<void>('fs:write', file, text),
    exists: (file: string) => invoke<boolean>('fs:exists', file),
    remove: (file: string) => invoke<void>('fs:remove', file),
    list: (dir: string) => invoke<{ name: string; dir: boolean }[]>('fs:list', dir),
  },
  game: {
    info: () => invoke<{ name: string; version: string; dataDir: string; savesDir: string; logsDir: string; platform: string; testMode: boolean }>('game:info'),
    crash: (text: string) => invoke<string>('game:crash', text),
    quit: () => invoke<void>('game:quit'),
    toggleFullscreen: () => invoke<void>('game:fullscreen'),
    setFullscreen: (on: boolean) => invoke<void>('game:fullscreen', on),
    setSize: (width: number, height: number) => invoke<void>('game:size', width, height),
  },
  // asking Claude with the player's own key (see game-ai.ts); the player hands it only to plugins allowed "ai"
  ai: {
    status: () => invoke<unknown>('ai:status'),
    setMode: (mode: string) => invoke<void>('ai:set-mode', mode),
    setModel: (provider: string, model: string) => invoke<void>('ai:set-model', provider, model),
    setKey: (key: string, provider?: string) => invoke<void>('ai:set-key', key, provider),
    clearKey: (provider?: string) => invoke<void>('ai:clear-key', provider),
    message: (id: number, request: unknown) => invoke<unknown>('ai:message', id, request),
    cancel: (id: number) => invoke<void>('ai:cancel', id),
  },
  // hosting and joining games on the local network (see game-net.ts); the player hands it only to plugins allowed "lan"
  net: {
    host: (opts?: { port?: number; tableName?: string }) => invoke<number>('net:host', opts),
    join: (address: string, port?: number) => invoke<string>('net:join', address, port),
    send: (to: string, text: string) => invoke<void>('net:send', to, text),
    leave: () => invoke<void>('net:leave'),
    peers: () => invoke<string[]>('net:peers'),
    discover: (ms?: number) => invoke<{ name: string; game: string; address: string; port: number }[]>('net:discover', ms),
    addresses: () => invoke<string[]>('net:addresses'),
    steam: {
      status: () => invoke<unknown>('net:steam-status'),
      hostLobby: (opts?: { tableName?: string; maxPlayers?: number; friendsOnly?: boolean }) => invoke<unknown>('net:steam-host', opts),
      joinLobby: (lobbyId: string) => invoke<string>('net:steam-join', lobbyId),
      invite: () => invoke<boolean>('net:steam-invite'),
      friends: () => invoke<unknown[]>('net:steam-friends'),
      lobbies: () => invoke<unknown[]>('net:steam-lobbies'),
    },
    onEvent: (fn: (e: unknown) => void) => {
      const listener = (_e: unknown, ev: unknown): void => fn(ev);
      ipcRenderer.on(prefix + 'net:event', listener);
      return () => ipcRenderer.removeListener(prefix + 'net:event', listener);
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
