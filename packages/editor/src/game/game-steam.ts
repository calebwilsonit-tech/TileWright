import { createRequire } from 'node:module';
import path from 'node:path';
import { MAX_MESSAGE, type NetEvent } from './game-net';

/**
 * Steam online play for Tilewright games: lobbies, friends, overlay invites, and P2P messaging over Steam's relay
 * network (no port forwarding needed). Uses Steamworks SDK test AppID 480 (Spacewar) by default during development;
 * a shipped game sets its own AppID in `game.json` (`steamAppId`) or `TILEWRIGHT_STEAM_APP_ID`.
 *
 * Loads `steamworks.js` dynamically at runtime so games and tests still run cleanly when Steam is offline or the
 * optional native package is not installed — LAN play in `game-net.ts` stays completely unaffected.
 */

export const DEFAULT_STEAM_APP_ID = 480;

export interface SteamLobbyInfo {
  id: string;
  name: string;
  owner: string;
  members: number;
  maxMembers: number;
}

export interface SteamFriendInfo {
  id: string;
  name: string;
  online: boolean;
  inGame: boolean;
}

export interface SteamStatus {
  available: boolean;
  appId: number;
  steamId?: string;
  name?: string;
  lobbyId?: string;
  reason?: string;
}

/** Minimal transport abstraction over `steamworks.js` (also implemented by tests without a live Steam client). */
export interface SteamBackend {
  readonly steamId: string;
  readonly name: string;
  createLobby(opts: { name: string; game: string; maxMembers: number; friendsOnly: boolean }): Promise<SteamLobbyInfo>;
  joinLobby(lobbyId: string): Promise<SteamLobbyInfo>;
  leaveLobby(lobbyId: string): void;
  listLobbies(game: string): Promise<SteamLobbyInfo[]>;
  listFriends(): SteamFriendInfo[];
  openInviteDialog(lobbyId: string): boolean;
  sendPacket(toSteamId: string, data: Uint8Array): boolean;
  pollPackets(): { from: string; data: Uint8Array }[];
  lobbyMembers(lobbyId: string): string[];
  onInvite(fn: (lobbyId: string) => void): () => void;
  runCallbacks?(): void;
}

interface RawSteamLobby {
  id: bigint;
  setData(k: string, v: string): boolean;
  getData(k: string): string | null;
  getOwner(): { steamId64: bigint };
  getMemberCount(): number | bigint;
  getMemberLimit(): number | bigint | null;
  getMembers(): { steamId64: bigint }[];
  openInviteDialog?(): void;
  leave(): void;
}

interface RawSteamClient {
  localplayer?: { getSteamId(): { steamId64: bigint }; getName(): string; setRichPresence?(key: string, value?: string | null): void };
  matchmaking?: {
    createLobby(type: number, maxMembers: number): Promise<RawSteamLobby>;
    joinLobby(id: bigint): Promise<RawSteamLobby>;
    getLobbies(): Promise<RawSteamLobby[]>;
  };
  networking?: {
    sendP2PPacket(steamId64: bigint, sendType: number, data: Buffer): boolean;
    isP2PPacketAvailable(): number;
    readP2PPacket(size: number): { data: Buffer; steamId: { steamId64: bigint } } | null;
    acceptP2PSession?(steamId64: bigint): void;
  };
  overlay?: { activateInviteDialog?(lobbyId: bigint): void; activateDialog?(dialog: number): void };
  friends?: { getFriends?(flags?: number): { steamId64: bigint; name: string; state?: number; inGame?: boolean }[] };
  callback?: {
    register?(kind: number, fn: (data: { lobby_steam_id?: bigint; lobbyId?: bigint; steamIdLobby?: bigint; remote?: bigint }) => void): { disconnect(): void };
    SteamCallback?: { GameLobbyJoinRequested?: number; P2PSessionRequest?: number };
  };
  runCallbacks?(): void;
}

/** Try to initialize `steamworks.js` for `appId`. Returns a live backend or a plain reason why Steam is unavailable. */
export function loadSteamworksBackend(appId: number): { backend: SteamBackend } | { reason: string } {
  try {
    const req = createRequire(import.meta.url);
    let sw: { init(id: number): RawSteamClient };
    try {
      sw = req('steamworks.js') as { init(id: number): RawSteamClient };
    } catch {
      const resPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
      if (!resPath) throw new Error('Cannot find module steamworks.js');
      sw = req(path.join(resPath, 'steamworks.js')) as { init(id: number): RawSteamClient };
    }
    const client = sw.init(appId);
    const myId = client.localplayer?.getSteamId().steamId64.toString() ?? '';
    const myName = client.localplayer?.getName() ?? 'Steam Player';
    const activeLobbies = new Map<string, RawSteamLobby>();
    // accept incoming P2P sessions from remote lobby peers
    const p2pKind = client.callback?.SteamCallback?.P2PSessionRequest ?? 6;
    client.callback?.register?.(p2pKind, (ev) => {
      if (ev.remote !== undefined) client.networking?.acceptP2PSession?.(ev.remote);
    });
    const toInfo = (lobby: RawSteamLobby, fallbackName: string, fallbackMax = 8): SteamLobbyInfo => ({
      id: lobby.id.toString(),
      name: lobby.getData('tw_name') || fallbackName,
      owner: lobby.getOwner().steamId64.toString(),
      members: Number(lobby.getMemberCount()),
      maxMembers: Number(lobby.getMemberLimit() ?? fallbackMax),
    });
    const backend: SteamBackend = {
      steamId: myId,
      name: myName,
      async createLobby(opts) {
        if (!client.matchmaking) throw new Error('Steam matchmaking is unavailable.');
        // 1 = FriendsOnly, 2 = Public
        const lobby = await client.matchmaking.createLobby(opts.friendsOnly ? 1 : 2, opts.maxMembers);
        lobby.setData('tw_game', opts.game);
        lobby.setData('tw_name', opts.name);
        const id = lobby.id.toString();
        activeLobbies.set(id, lobby);
        client.localplayer?.setRichPresence?.('connect', `+connect_lobby ${id}`);
        return toInfo(lobby, opts.name, opts.maxMembers);
      },
      async joinLobby(lobbyId) {
        if (!client.matchmaking) throw new Error('Steam matchmaking is unavailable.');
        const lobby = await client.matchmaking.joinLobby(BigInt(lobbyId));
        const id = lobby.id.toString();
        activeLobbies.set(id, lobby);
        client.networking?.acceptP2PSession?.(lobby.getOwner().steamId64);
        client.localplayer?.setRichPresence?.('connect', `+connect_lobby ${id}`);
        return toInfo(lobby, 'Steam Lobby');
      },
      leaveLobby(lobbyId) {
        activeLobbies.get(lobbyId)?.leave();
        activeLobbies.delete(lobbyId);
        client.localplayer?.setRichPresence?.('connect', null);
      },
      async listLobbies(game) {
        if (!client.matchmaking) return [];
        const all = await client.matchmaking.getLobbies();
        return all.filter((l) => !game || l.getData('tw_game') === game).map((l) => toInfo(l, 'Steam Lobby'));
      },
      listFriends() {
        const list = client.friends?.getFriends?.() ?? [];
        return list.map((f) => ({ id: f.steamId64.toString(), name: f.name, online: (f.state ?? 0) > 0, inGame: !!f.inGame }));
      },
      openInviteDialog(lobbyId) {
        const lobby = activeLobbies.get(lobbyId);
        if (lobby?.openInviteDialog) {
          lobby.openInviteDialog();
          return true;
        }
        if (client.overlay?.activateInviteDialog) {
          client.overlay.activateInviteDialog(BigInt(lobbyId));
          return true;
        }
        if (client.overlay?.activateDialog) {
          client.overlay.activateDialog(0);
          return true;
        }
        return false;
      },
      sendPacket(toSteamId, data) {
        if (!client.networking) return false;
        // 2 = Reliable
        return client.networking.sendP2PPacket(BigInt(toSteamId), 2, Buffer.from(data));
      },
      pollPackets() {
        if (!client.networking) return [];
        const out: { from: string; data: Uint8Array }[] = [];
        for (let i = 0; i < 64; i++) {
          const size = client.networking.isP2PPacketAvailable();
          if (!size) break;
          const pkt = client.networking.readP2PPacket(size);
          if (!pkt) break;
          out.push({ from: pkt.steamId.steamId64.toString(), data: new Uint8Array(pkt.data) });
        }
        return out;
      },
      lobbyMembers(lobbyId) {
        const lobby = activeLobbies.get(lobbyId);
        return lobby ? lobby.getMembers().map((m) => m.steamId64.toString()) : [];
      },
      onInvite(fn) {
        const kind = client.callback?.SteamCallback?.GameLobbyJoinRequested ?? 8;
        const handle = client.callback?.register?.(kind, (ev) => {
          const id = (ev.lobby_steam_id ?? ev.steamIdLobby ?? ev.lobbyId)?.toString();
          if (id) fn(id);
        });
        return () => handle?.disconnect();
      },
      runCallbacks() {
        client.runCallbacks?.();
      },
    };
    return { backend };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { reason: /Cannot find module|MODULE_NOT_FOUND/i.test(msg) ? 'Steamworks SDK (steamworks.js) is not installed.' : `Steam is not running (${msg}).` };
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * One game window's Steam networking node: hosts or joins a Steam lobby and speaks the same `NetEvent` protocol
 * as `NetNode` (host-star topology: peers talk only to the host; the host sends to one peer or "all").
 */
export class SteamNetNode {
  private backend: SteamBackend | null = null;
  private initTried = false;
  private unavailableReason = '';
  private role: 'none' | 'host' | 'client' = 'none';
  private lobbyId: string | null = null;
  private hostSteamId: string | null = null;
  private readonly peersById = new Map<string, string>(); // peerId ("p1") -> steamId
  private readonly idBySteam = new Map<string, string>(); // steamId -> peerId ("p1")
  private nextPeer = 1;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private unsubInvite: (() => void) | null = null;

  constructor(
    private readonly emit: (e: NetEvent) => void,
    private readonly game: { name: string; appId?: number },
    private readonly loader: (appId: number) => { backend: SteamBackend } | { reason: string } = loadSteamworksBackend,
  ) {}

  get active(): boolean {
    return this.role !== 'none';
  }

  private get appId(): number {
    const env = Number(process.env.TILEWRIGHT_STEAM_APP_ID);
    if (Number.isInteger(env) && env > 0) return env;
    return this.game.appId ?? DEFAULT_STEAM_APP_ID;
  }

  private ensureBackend(): SteamBackend | null {
    if (this.backend) return this.backend;
    if (this.initTried) return null;
    this.initTried = true;
    const res = this.loader(this.appId);
    if ('backend' in res) {
      this.backend = res.backend;
      this.unsubInvite = res.backend.onInvite((lobbyId) => this.emit({ type: 'steam-invite', lobbyId }));
      return this.backend;
    }
    this.unavailableReason = res.reason;
    return null;
  }

  status(): SteamStatus {
    const b = this.ensureBackend();
    if (!b) return { available: false, appId: this.appId, reason: this.unavailableReason || 'Steam is not available.' };
    return { available: true, appId: this.appId, steamId: b.steamId, name: b.name, ...(this.lobbyId ? { lobbyId: this.lobbyId } : {}) };
  }

  async hostLobby(opts: { tableName?: string; maxPlayers?: number; friendsOnly?: boolean } = {}): Promise<SteamLobbyInfo> {
    const b = this.ensureBackend();
    if (!b) throw new Error(this.unavailableReason || 'Steam is not available.');
    this.leave();
    const info = await b.createLobby({
      name: (opts.tableName || this.game.name).slice(0, 80),
      game: this.game.name,
      maxMembers: Math.max(2, Math.min(16, opts.maxPlayers ?? 8)),
      friendsOnly: opts.friendsOnly ?? true,
    });
    this.role = 'host';
    this.lobbyId = info.id;
    this.hostSteamId = b.steamId;
    this.startPolling();
    this.emit({ type: 'hosting', port: 0, addresses: [`steam:${info.id}`] });
    return info;
  }

  async joinLobby(lobbyId: string): Promise<string> {
    const b = this.ensureBackend();
    if (!b) throw new Error(this.unavailableReason || 'Steam is not available.');
    this.leave();
    const info = await b.joinLobby(lobbyId);
    this.role = 'client';
    this.lobbyId = info.id;
    this.hostSteamId = info.owner;
    this.startPolling();
    // announce ourselves to the host so it assigns our peer id
    b.sendPacket(info.owner, enc.encode(JSON.stringify({ k: 'hello' })));
    return new Promise<string>((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const check = setInterval(() => {
        this.tick();
        if (this.myAssignedPeer) {
          clearInterval(check);
          resolve(this.myAssignedPeer);
        } else if (Date.now() > deadline || this.role !== 'client') {
          clearInterval(check);
          this.leave();
          reject(new Error('The Steam lobby host did not answer.'));
        }
      }, 25);
    });
  }

  private myAssignedPeer: string | null = null;

  invite(): boolean {
    const b = this.ensureBackend();
    if (!b || !this.lobbyId) return false;
    return b.openInviteDialog(this.lobbyId);
  }

  friends(): SteamFriendInfo[] {
    const b = this.ensureBackend();
    return b ? b.listFriends() : [];
  }

  async lobbies(): Promise<SteamLobbyInfo[]> {
    const b = this.ensureBackend();
    return b ? b.listLobbies(this.game.name) : [];
  }

  send(to: string, text: string): void {
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long to send.');
    const b = this.backend;
    if (!b || this.role === 'none') return;
    const payload = enc.encode(JSON.stringify({ k: 'msg', text }));
    if (this.role === 'client') {
      if (this.hostSteamId) b.sendPacket(this.hostSteamId, payload);
      return;
    }
    if (to === 'all') {
      for (const steamId of this.peersById.values()) b.sendPacket(steamId, payload);
    } else {
      const steamId = this.peersById.get(to);
      if (steamId) b.sendPacket(steamId, payload);
    }
  }

  peerList(): string[] {
    return [...this.peersById.keys()];
  }

  /** Process pending Steam callbacks, packets, and lobby membership changes. */
  tick(): void {
    const b = this.backend;
    if (!b) return;
    b.runCallbacks?.();
    if (this.role === 'none' || !this.lobbyId) return;

    // detect members leaving the lobby
    const members = new Set(b.lobbyMembers(this.lobbyId));
    if (this.role === 'host') {
      for (const [peerId, steamId] of [...this.peersById.entries()]) {
        if (members.size > 0 && !members.has(steamId)) {
          this.peersById.delete(peerId);
          this.idBySteam.delete(steamId);
          this.emit({ type: 'peer-left', peer: peerId });
        }
      }
    } else if (this.role === 'client' && this.hostSteamId && members.size > 0 && !members.has(this.hostSteamId)) {
      this.leave();
      this.emit({ type: 'closed', reason: 'The host closed the Steam lobby.' });
      return;
    }

    for (const pkt of b.pollPackets()) {
      let m: { k?: string; you?: string; text?: unknown };
      try {
        m = JSON.parse(dec.decode(pkt.data));
      } catch {
        continue;
      }
      if (this.role === 'host') {
        if (m.k === 'hello') {
          let peerId = this.idBySteam.get(pkt.from);
          if (!peerId) {
            peerId = `p${this.nextPeer++}`;
            this.peersById.set(peerId, pkt.from);
            this.idBySteam.set(pkt.from, peerId);
            this.emit({ type: 'peer-joined', peer: peerId });
          }
          b.sendPacket(pkt.from, enc.encode(JSON.stringify({ k: 'welcome', you: peerId })));
        } else if (m.k === 'msg' && typeof m.text === 'string') {
          const peerId = this.idBySteam.get(pkt.from);
          if (peerId) this.emit({ type: 'message', from: peerId, text: m.text });
        }
      } else if (this.role === 'client' && pkt.from === this.hostSteamId) {
        if (m.k === 'welcome' && typeof m.you === 'string' && !this.myAssignedPeer) {
          this.myAssignedPeer = m.you;
          this.emit({ type: 'joined', peer: 'host', you: m.you });
        } else if (m.k === 'msg' && typeof m.text === 'string') {
          this.emit({ type: 'message', from: 'host', text: m.text });
        }
      }
    }
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => this.tick(), 25);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  leave(): void {
    this.stopPolling();
    if (this.backend && this.lobbyId) this.backend.leaveLobby(this.lobbyId);
    this.role = 'none';
    this.lobbyId = null;
    this.hostSteamId = null;
    this.myAssignedPeer = null;
    this.peersById.clear();
    this.idBySteam.clear();
  }

  dispose(): void {
    this.leave();
    this.unsubInvite?.();
    this.unsubInvite = null;
  }
}
