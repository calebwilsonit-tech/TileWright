import { describe, expect, it } from 'vitest';
import type { NetEvent } from './game-net';
import { DEFAULT_STEAM_APP_ID, SteamNetNode, type SteamBackend, type SteamLobbyInfo } from './game-steam';

/** A fake in-memory Steam relay so tests can run host + players without a live Steam client. */
class FakeSteamCloud {
  readonly lobbies = new Map<string, { info: SteamLobbyInfo; game: string; members: Set<string> }>();
  readonly inboxes = new Map<string, { from: string; data: Uint8Array }[]>();
  readonly inviteListeners = new Map<string, ((lobbyId: string) => void)[]>();
  private nextLobby = 1001;

  backendFor(steamId: string, name: string): SteamBackend {
    this.inboxes.set(steamId, []);
    this.inviteListeners.set(steamId, []);
    return {
      steamId,
      name,
      createLobby: async (opts) => {
        const id = String(this.nextLobby++);
        const info: SteamLobbyInfo = { id, name: opts.name, owner: steamId, members: 1, maxMembers: opts.maxMembers };
        this.lobbies.set(id, { info, game: opts.game, members: new Set([steamId]) });
        return info;
      },
      joinLobby: async (lobbyId) => {
        const l = this.lobbies.get(lobbyId);
        if (!l) throw new Error('Lobby not found.');
        l.members.add(steamId);
        l.info.members = l.members.size;
        return { ...l.info };
      },
      leaveLobby: (lobbyId) => {
        const l = this.lobbies.get(lobbyId);
        if (!l) return;
        l.members.delete(steamId);
        l.info.members = l.members.size;
      },
      listLobbies: async (game) => [...this.lobbies.values()].filter((l) => l.game === game).map((l) => ({ ...l.info })),
      listFriends: () => [{ id: '76561198000000002', name: 'Ana', online: true, inGame: true }],
      openInviteDialog: () => true,
      sendPacket: (to, data) => {
        const q = this.inboxes.get(to);
        if (!q) return false;
        q.push({ from: steamId, data: new Uint8Array(data) });
        return true;
      },
      pollPackets: () => this.inboxes.get(steamId)!.splice(0),
      lobbyMembers: (lobbyId) => [...(this.lobbies.get(lobbyId)?.members ?? [])],
      onInvite: (fn) => {
        this.inviteListeners.get(steamId)!.push(fn);
        return () => undefined;
      },
    };
  }

  deliverInvite(toSteamId: string, lobbyId: string): void {
    for (const fn of this.inviteListeners.get(toSteamId) ?? []) fn(lobbyId);
  }
}

describe('SteamNetNode', () => {
  it('reports unavailable gracefully when Steam is not running', () => {
    const events: NetEvent[] = [];
    const node = new SteamNetNode((e) => events.push(e), { name: 'Tabletop' }, () => ({ reason: 'Steam is not running.' }));
    expect(node.status()).toEqual({ available: false, appId: DEFAULT_STEAM_APP_ID, reason: 'Steam is not running.' });
    expect(node.friends()).toEqual([]);
    expect(node.invite()).toBe(false);
  });

  it('hosts a lobby, joins by lobby id, exchanges messages, and handles invites and leaves', async () => {
    const cloud = new FakeSteamCloud();
    const hostEvents: NetEvent[] = [];
    const clientEvents: NetEvent[] = [];
    const host = new SteamNetNode((e) => hostEvents.push(e), { name: 'Tabletop' }, () => ({ backend: cloud.backendFor('76561198000000001', 'Mara') }));
    const client = new SteamNetNode((e) => clientEvents.push(e), { name: 'Tabletop' }, () => ({ backend: cloud.backendFor('76561198000000002', 'Ana') }));

    try {
      expect(host.status().available).toBe(true);
      expect(host.status().appId).toBe(DEFAULT_STEAM_APP_ID);
      const lobby = await host.hostLobby({ tableName: "Mara's table", maxPlayers: 6 });
      expect(lobby.id).toBe('1001');
      expect(host.invite()).toBe(true);
      expect(host.friends()[0]?.name).toBe('Ana');
      expect((await client.lobbies()).map((l) => l.name)).toEqual(["Mara's table"]);

      // Steam overlay invite reaches client
      cloud.deliverInvite('76561198000000002', lobby.id);
      expect(clientEvents).toContainEqual({ type: 'steam-invite', lobbyId: lobby.id });

      // Client joins; host ticks to send welcome
      const joinPromise = client.joinLobby(lobby.id);
      await new Promise((r) => setTimeout(r, 40));
      host.tick();
      const you = await joinPromise;
      expect(you).toBe('p1');
      expect(host.peerList()).toEqual(['p1']);
      expect(hostEvents).toContainEqual({ type: 'peer-joined', peer: 'p1' });

      // Bidirectional P2P messaging
      client.send('host', '{"t":"hello","name":"Ana"}');
      host.tick();
      expect(hostEvents).toContainEqual({ type: 'message', from: 'p1', text: '{"t":"hello","name":"Ana"}' });

      host.send('all', '{"t":"state","ok":true}');
      client.tick();
      expect(clientEvents).toContainEqual({ type: 'message', from: 'host', text: '{"t":"state","ok":true}' });

      // Client leaves -> host detects peer-left
      client.leave();
      host.tick();
      expect(hostEvents).toContainEqual({ type: 'peer-left', peer: 'p1' });
    } finally {
      host.dispose();
      client.dispose();
    }
  });
});
