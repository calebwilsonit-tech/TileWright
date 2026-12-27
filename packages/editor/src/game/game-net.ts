import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import { SteamNetNode } from './game-steam';

/**
 * The network door of a game: one computer hosts, the others on the same network join it. The host is the only one that
 * talks to everyone (a star), so a game decides what is true on the host and tells the others. Messages are lines of text
 * (a game sends JSON), each at most MAX_MESSAGE long. Nothing here knows what a game says.
 *
 * Joining over the internet works the same way once the host's port is forwarded on their router; the address is then the
 * host's public address instead of one on the local network.
 *
 * Finding games on the local network: a host calls out once a second on DISCOVERY_PORT (UDP broadcast) with its name and
 * port; `discover` listens for a while and lists who called.
 */

export const DEFAULT_PORT = 47610;
export const DISCOVERY_PORT = 47611;
export const MAX_MESSAGE = 1_000_000;
const BEACON = 'tilewright-game/1';

export type NetEvent =
  | { type: 'hosting'; port: number; addresses: string[] }
  | { type: 'joined'; peer: string; you: string }
  | { type: 'peer-joined'; peer: string }
  | { type: 'peer-left'; peer: string }
  | { type: 'message'; from: string; text: string }
  | { type: 'closed'; reason: string }
  | { type: 'steam-invite'; lobbyId: string };

export interface FoundGame {
  name: string;
  game: string;
  address: string;
  port: number;
}

/** Cut a stream of bytes into lines; a line longer than the limit closes the connection. */
function lineReader(socket: net.Socket, onLine: (line: string) => void): void {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line) onLine(line);
    }
    if (buffer.length > MAX_MESSAGE) socket.destroy(new Error('A message was too long.'));
  });
}

const frame = (kind: string, body: Record<string, unknown> = {}): string => JSON.stringify({ k: kind, ...body }) + '\n';

/** This computer's addresses on its networks (what the others type to join), skipping the loopback. */
export function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

/** One computer's side of a game: hosting, joined, or neither. */
export class NetNode {
  private server: net.Server | null = null;
  private beacon: dgram.Socket | null = null;
  private beaconTimer: ReturnType<typeof setInterval> | null = null;
  private readonly peers = new Map<string, net.Socket>();
  private client: net.Socket | null = null;
  private nextPeer = 1;

  constructor(
    private readonly emit: (e: NetEvent) => void,
    private readonly game: { name: string },
  ) {}

  get role(): 'host' | 'client' | 'none' {
    return this.server ? 'host' : this.client ? 'client' : 'none';
  }

  /** Start hosting. Resolves with the port in use (0 asks for any free port, as the tests do). */
  async host(opts: { port?: number; tableName?: string; announce?: boolean } = {}): Promise<number> {
    this.leave();
    const server = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port ?? DEFAULT_PORT, () => resolve());
    });
    server.on('error', (err) => this.emit({ type: 'closed', reason: err.message }));
    this.server = server;
    const port = (server.address() as net.AddressInfo).port;
    if (opts.announce !== false) this.announce(opts.tableName ?? this.game.name, port);
    this.emit({ type: 'hosting', port, addresses: localAddresses() });
    return port;
  }

  private accept(socket: net.Socket): void {
    const id = `p${this.nextPeer++}`;
    socket.setNoDelay(true);
    this.peers.set(id, socket);
    socket.write(frame('welcome', { you: id }));
    this.emit({ type: 'peer-joined', peer: id });
    lineReader(socket, (line) => {
      try {
        const m = JSON.parse(line) as { k: string; text?: unknown };
        if (m.k === 'msg' && typeof m.text === 'string') this.emit({ type: 'message', from: id, text: m.text });
      } catch {
        socket.destroy();
      }
    });
    const gone = (): void => {
      if (!this.peers.delete(id)) return;
      this.emit({ type: 'peer-left', peer: id });
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  private announce(tableName: string, port: number): void {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => this.stopBeacon());
    sock.bind(() => {
      sock.setBroadcast(true);
      const call = (): void => {
        const text = JSON.stringify({ b: BEACON, name: tableName, game: this.game.name, port });
        sock.send(text, DISCOVERY_PORT, '255.255.255.255');
      };
      call();
      this.beaconTimer = setInterval(call, 1000);
    });
    this.beacon = sock;
  }

  private stopBeacon(): void {
    if (this.beaconTimer) clearInterval(this.beaconTimer);
    this.beaconTimer = null;
    try {
      this.beacon?.close();
    } catch {
      /* already closed */
    }
    this.beacon = null;
  }

  /** Join a host. Resolves once the host has said hello (with this computer's name in the game). */
  async join(address: string, port = DEFAULT_PORT, timeoutMs = 5000): Promise<string> {
    this.leave();
    return new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: address, port });
      socket.setNoDelay(true);
      let welcomed = false;
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`No game answered at ${address}:${port}.`));
      }, timeoutMs);
      socket.on('error', (err) => {
        clearTimeout(timer);
        if (!welcomed) reject(new Error(`Could not reach ${address}:${port} (${err.message}).`));
      });
      lineReader(socket, (line) => {
        let m: { k: string; you?: string; text?: unknown };
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.k === 'welcome' && typeof m.you === 'string' && !welcomed) {
          welcomed = true;
          clearTimeout(timer);
          this.client = socket;
          this.emit({ type: 'joined', peer: 'host', you: m.you });
          resolve(m.you);
        } else if (m.k === 'msg' && typeof m.text === 'string') this.emit({ type: 'message', from: 'host', text: m.text });
      });
      socket.on('close', () => {
        if (this.client === socket) {
          this.client = null;
          this.emit({ type: 'closed', reason: 'The host closed the game.' });
        }
      });
    });
  }

  /** Send a line: a host sends to one peer or to everyone ("all"); a client always sends to the host. */
  send(to: string, text: string): void {
    if (text.length > MAX_MESSAGE) throw new Error('That message is too long to send.');
    const line = frame('msg', { text });
    if (this.client) {
      this.client.write(line);
      return;
    }
    if (to === 'all') for (const s of this.peers.values()) s.write(line);
    else this.peers.get(to)?.write(line);
  }

  peerList(): string[] {
    return [...this.peers.keys()];
  }

  /** Stop hosting or leave the game. */
  leave(): void {
    this.stopBeacon();
    for (const s of this.peers.values()) s.destroy();
    this.peers.clear();
    this.server?.close();
    this.server = null;
    const c = this.client;
    this.client = null;
    c?.destroy();
  }
}

/** Listen for games on the local network for a while and list each one once. */
export function discover(ms = 2500, port = DISCOVERY_PORT): Promise<FoundGame[]> {
  return new Promise((resolve) => {
    const found = new Map<string, FoundGame>();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = (): void => {
      try {
        sock.close();
      } catch {
        /* already closed */
      }
      resolve([...found.values()]);
    };
    sock.on('error', done);
    sock.on('message', (buf, rinfo) => {
      try {
        const m = JSON.parse(buf.toString('utf8')) as { b?: string; name?: unknown; game?: unknown; port?: unknown };
        if (m.b !== BEACON || typeof m.port !== 'number') return;
        found.set(`${rinfo.address}:${m.port}`, { name: String(m.name ?? ''), game: String(m.game ?? ''), address: rinfo.address, port: m.port });
      } catch {
        /* not one of ours */
      }
    });
    sock.bind(port, () => setTimeout(done, ms));
  });
}

/**
 * The game window's side of the door (`net:*` channels): each window gets its own node, and what happens on the network
 * comes back to that window as `net:event`. `allowed` says whether the sender is a game window.
 */
export function registerGameNet(
  ipc: { handle(channel: string, fn: (e: { sender: { id: number; send(channel: string, ...args: unknown[]): void; isDestroyed(): boolean; once(ev: 'destroyed', fn: () => void): void } }, ...args: unknown[]) => unknown): void },
  prefix: string,
  gameNameFor: (senderId: number) => string | null,
  steamAppId?: number,
): void {
  const nodes = new Map<number, NetNode>();
  const steams = new Map<number, SteamNetNode>();
  const nodeFor = (sender: { id: number; send(channel: string, ...args: unknown[]): void; isDestroyed(): boolean; once(ev: 'destroyed', fn: () => void): void }): NetNode => {
    const name = gameNameFor(sender.id);
    if (name === null) throw new Error('This window is not a game.');
    let node = nodes.get(sender.id);
    if (!node) {
      node = new NetNode((ev) => {
        if (!sender.isDestroyed()) sender.send(prefix + 'net:event', ev);
      }, { name });
      nodes.set(sender.id, node);
      sender.once('destroyed', () => {
        nodes.get(sender.id)?.leave();
        nodes.delete(sender.id);
        steams.get(sender.id)?.dispose();
        steams.delete(sender.id);
      });
    }
    return node;
  };
  const steamFor = (sender: { id: number; send(channel: string, ...args: unknown[]): void; isDestroyed(): boolean; once(ev: 'destroyed', fn: () => void): void }): SteamNetNode => {
    nodeFor(sender);
    let s = steams.get(sender.id);
    if (!s) {
      const name = gameNameFor(sender.id) ?? 'Game';
      s = new SteamNetNode((ev) => {
        if (!sender.isDestroyed()) sender.send(prefix + 'net:event', ev);
      }, { name, ...(steamAppId ? { appId: steamAppId } : {}) });
      steams.set(sender.id, s);
    }
    return s;
  };
  const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 65536 ? v : fallback);
  ipc.handle(prefix + 'net:host', (e, opts) => {
    steams.get(e.sender.id)?.leave();
    const o = (opts ?? {}) as { port?: unknown; tableName?: unknown };
    return nodeFor(e.sender).host({ port: num(o.port, DEFAULT_PORT), tableName: typeof o.tableName === 'string' ? o.tableName.slice(0, 80) : undefined });
  });
  ipc.handle(prefix + 'net:join', (e, address, port) => {
    steams.get(e.sender.id)?.leave();
    if (typeof address !== 'string' || !/^[a-z0-9.:-]{1,255}$/i.test(address)) throw new Error('That is not an address.');
    return nodeFor(e.sender).join(address, num(port, DEFAULT_PORT));
  });
  ipc.handle(prefix + 'net:send', (e, to, text) => {
    if (typeof to !== 'string' || typeof text !== 'string') throw new Error('Send a peer name and a line of text.');
    const s = steams.get(e.sender.id);
    if (s?.active) {
      s.send(to, text);
      return;
    }
    nodeFor(e.sender).send(to, text);
  });
  ipc.handle(prefix + 'net:leave', (e) => {
    steams.get(e.sender.id)?.leave();
    nodeFor(e.sender).leave();
  });
  ipc.handle(prefix + 'net:peers', (e) => {
    const s = steams.get(e.sender.id);
    if (s?.active) return s.peerList();
    return nodeFor(e.sender).peerList();
  });
  ipc.handle(prefix + 'net:discover', (e, ms) => {
    nodeFor(e.sender);
    return discover(Math.min(10_000, num(ms, 2500)));
  });
  ipc.handle(prefix + 'net:addresses', () => localAddresses());
  // Steam online play (lobbies, invites, friends, P2P relay) alongside LAN
  ipc.handle(prefix + 'net:steam-status', (e) => steamFor(e.sender).status());
  ipc.handle(prefix + 'net:steam-host', (e, opts) => {
    nodeFor(e.sender).leave();
    const o = (opts ?? {}) as { tableName?: unknown; maxPlayers?: unknown; friendsOnly?: unknown };
    return steamFor(e.sender).hostLobby({
      tableName: typeof o.tableName === 'string' ? o.tableName.slice(0, 80) : undefined,
      maxPlayers: typeof o.maxPlayers === 'number' ? o.maxPlayers : undefined,
      friendsOnly: typeof o.friendsOnly === 'boolean' ? o.friendsOnly : undefined,
    });
  });
  ipc.handle(prefix + 'net:steam-join', (e, lobbyId) => {
    nodeFor(e.sender).leave();
    if (typeof lobbyId !== 'string' || !/^[0-9]{1,32}$/.test(lobbyId)) throw new Error('That is not a Steam lobby id.');
    return steamFor(e.sender).joinLobby(lobbyId);
  });
  ipc.handle(prefix + 'net:steam-invite', (e) => steamFor(e.sender).invite());
  ipc.handle(prefix + 'net:steam-friends', (e) => steamFor(e.sender).friends());
  ipc.handle(prefix + 'net:steam-lobbies', (e) => steamFor(e.sender).lobbies());
}
