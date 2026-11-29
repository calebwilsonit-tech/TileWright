import { afterEach, describe, expect, it } from 'vitest';
import { NetNode, type NetEvent } from './game-net';

const nodes: NetNode[] = [];
afterEach(() => {
  for (const n of nodes.splice(0)) n.leave();
});

function node(): { n: NetNode; events: NetEvent[]; next(type: NetEvent['type']): Promise<NetEvent> } {
  const events: NetEvent[] = [];
  const waiting: { type: string; resolve(e: NetEvent): void }[] = [];
  const n = new NetNode((e) => {
    events.push(e);
    const i = waiting.findIndex((w) => w.type === e.type);
    if (i >= 0) waiting.splice(i, 1)[0]!.resolve(e);
  }, { name: 'Test' });
  nodes.push(n);
  return {
    n,
    events,
    next: (type) => {
      const seen = events.findIndex((e) => e.type === type);
      if (seen >= 0) return Promise.resolve(events.splice(seen, 1)[0]!);
      return new Promise((resolve) => waiting.push({ type, resolve }));
    },
  };
}

describe('game network door', () => {
  it('a host and two players talk over the loopback', async () => {
    const host = node();
    const port = await host.n.host({ port: 0, announce: false });
    const a = node();
    const b = node();
    const idA = await a.n.join('127.0.0.1', port);
    const idB = await b.n.join('127.0.0.1', port);
    expect(idA).not.toBe(idB);
    await host.next('peer-joined');
    await host.next('peer-joined');
    expect(host.n.peerList().sort()).toEqual([idA, idB].sort());

    a.n.send('host', JSON.stringify({ intent: 'attack', target: 'goblin-1' }));
    const got = (await host.next('message')) as Extract<NetEvent, { type: 'message' }>;
    expect(got.from).toBe(idA);
    expect(JSON.parse(got.text)).toEqual({ intent: 'attack', target: 'goblin-1' });

    host.n.send('all', 'roll:17');
    expect(((await a.next('message')) as Extract<NetEvent, { type: 'message' }>).text).toBe('roll:17');
    expect(((await b.next('message')) as Extract<NetEvent, { type: 'message' }>).text).toBe('roll:17');

    b.n.leave();
    expect(((await host.next('peer-left')) as Extract<NetEvent, { type: 'peer-left' }>).peer).toBe(idB);

    host.n.leave();
    expect(((await a.next('closed')) as Extract<NetEvent, { type: 'closed' }>).reason).toMatch(/host/);
  });

  it('joining where no game is says so', async () => {
    const a = node();
    await expect(a.n.join('127.0.0.1', 1, 1500)).rejects.toThrow(/127\.0\.0\.1:1/);
  });
});
