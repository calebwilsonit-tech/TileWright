import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface Session {
  port: number;
  pid: number;
  token: string;
}

const tokenPattern = /^[a-f0-9]{64}$/;
export const newToken = (): string => randomBytes(32).toString('hex');

/** Keep MCP discovery independent of Electron's product name and release packaging. */
export function sessionDirectory(platform = process.platform, env = process.env, home = homedir()): string {
  if (platform === 'win32') return path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Tilewright', 'mcp');
  const config = platform === 'darwin' ? path.posix.join(home, 'Library', 'Application Support') : env.XDG_CONFIG_HOME || path.posix.join(home, '.config');
  return path.posix.join(config, 'Tilewright', 'mcp');
}

export const instanceSessionFile = (dir: string, pid: number): string => path.join(dir, `session-${pid}.json`);

export async function discoverSession(dir: string): Promise<string> {
  const entries = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const sessions = await Promise.all(entries.filter((name) => /^session-[1-9][0-9]*\.json$/.test(name)).map(async (name) => {
    const file = path.join(dir, name);
    try {
      const { pid } = await readSession(file);
      if (file !== instanceSessionFile(dir, pid)) return null;
      process.kill(pid, 0);
      return file;
    } catch {
      return null;
    }
  }));
  const live = sessions.filter((file) => file !== null);
  if (live.length > 1) throw new Error(`Several Tilewright editors have MCP enabled. Choose one with --session: ${live.join(', ')}`);
  if (live.length === 0) throw new Error('Start Tilewright with --enable-mcp and open a project. Use --session for a custom editor profile.');
  return live[0]!;
}

export function removeOwnedSession(file: string, token: string): void {
  try {
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size <= 1024 && JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e;
  }
}

export function authenticates(header: string | undefined, token: string): boolean {
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  return tokenPattern.test(supplied) && timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(token, 'hex'));
}

function runTool(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(`${command} exited with code ${code}: ${Buffer.concat(err).toString('utf8').trim() || Buffer.concat(out).toString('utf8').trim()}`));
    });
  });
}

let cachedWindowsSid: Promise<string> | undefined;

function currentWindowsSid(): Promise<string> {
  if (!cachedWindowsSid) {
    cachedWindowsSid = runTool('whoami.exe', ['/user', '/fo', 'csv', '/nh']).then((stdout) => {
      const match = stdout.match(/(S-1-[0-9-]+)/);
      if (!match) throw new Error(`Could not determine Windows user SID from whoami output: ${stdout.trim()}`);
      return match[1]!;
    });
    void cachedWindowsSid.catch(() => { cachedWindowsSid = undefined; });
  }
  return cachedWindowsSid;
}

// Windows ignores POSIX modes. Protect the dedicated directory before putting any credential in it.
async function restrictWindows(dir: string): Promise<void> {
  try {
    const sid = await currentWindowsSid();
    await runTool('icacls.exe', [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`]);
    return;
  } catch {
    // Fall back to Windows PowerShell's .NET ACL API if icacls/whoami is unavailable.
  }
  await runTool('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', [
      '$ErrorActionPreference = "Stop"',
      '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$acl = New-Object System.Security.AccessControl.DirectorySecurity',
      '$acl.SetOwner($sid)',
      '$acl.SetAccessRuleProtection($true, $false)',
      '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")',
      '$acl.AddAccessRule($rule)',
      // Windows PowerShell's .NET Framework API also works when the Set-Acl module cannot load.
      '[System.IO.DirectoryInfo]::new($env:TILEWRIGHT_MCP_PRIVATE_DIR).SetAccessControl($acl)',
    ].join('\n'),
  ], { ...process.env, TILEWRIGHT_MCP_PRIVATE_DIR: dir });
}

export async function writeSession(file: string, session: Session): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error('MCP credential directory must be owned by you.');
  if (process.platform === 'win32') await restrictWindows(dir);
  else await chmod(dir, 0o700);
  const tmp = path.join(dir, `session-${newToken()}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(session), { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function readSession(file: string): Promise<Session> {
  const st = await lstat(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > 1024 || (process.getuid && ((st.mode & 0o077) !== 0 || st.uid !== process.getuid()))) {
    throw new Error('MCP credential file is not private.');
  }
  const session = JSON.parse(await readFile(file, 'utf8')) as Session;
  if (!tokenPattern.test(session?.token) || !Number.isSafeInteger(session.pid) || session.pid <= 0 || !Number.isInteger(session.port) || session.port <= 0 || session.port > 65535) {
    throw new Error('MCP credential file is invalid.');
  }
  return session;
}
