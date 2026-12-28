import { createServer, type IncomingMessage } from 'node:http';
import { MCP_TIMEOUT_MS, type BridgeRequest } from '../shared/mcp';
import { authenticates, newToken, readSession, writeSession } from './session';
import { rm } from 'node:fs/promises';

const MAX_REQUEST = 2 * 1024 * 1024;

async function payload(req: IncomingMessage): Promise<BridgeRequest> {
  if (Number(req.headers['content-length']) > MAX_REQUEST) throw new Error('Request is too large.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST) throw new Error('Request is too large.');
    chunks.push(chunk);
  }
  const raw = JSON.parse(Buffer.concat(chunks).toString()) as Partial<BridgeRequest>;
  if (raw?.method === 'list') return { method: 'list' };
  if (raw?.method === 'call' && typeof raw.name === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.name) &&
    typeof raw.client === 'string' && /^[a-f0-9]{64}$/.test(raw.client) && raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args)) {
    return { method: 'call', name: raw.name, client: raw.client, args: raw.args };
  }
  throw new Error('Invalid MCP bridge request.');
}

export async function startBridge(file: string, dispatch: (req: BridgeRequest, signal: AbortSignal) => Promise<unknown>): Promise<() => Promise<void>> {
  const token = newToken();
  let active = 0;
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/tool' || req.headers.origin || !authenticates(req.headers.authorization, token)) {
      res.writeHead(401).end();
      return;
    }
    if (active >= 8) {
      res.writeHead(429).end();
      return;
    }
    active++;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), MCP_TIMEOUT_MS);
    res.once('close', () => abort.abort());
    res.setHeader('content-type', 'application/json');
    try {
      const data = await payload(req);
      if (abort.signal.aborted) throw new Error('The MCP request ended.');
      res.end(JSON.stringify({ data: await dispatch(data, abort.signal) }));
    } catch (e) {
      if (!res.destroyed) res.writeHead(400).end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
    } finally {
      clearTimeout(timer);
      active--;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('MCP could not open a loopback endpoint.');
    await writeSession(file, { port: address.port, token });
  } catch (e) {
    server.close();
    throw e;
  }
  return async () => {
    server.close();
    server.closeAllConnections();
    if ((await readSession(file).catch(() => null))?.token === token) await rm(file, { force: true });
  };
}
