import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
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

export type ToolRunner = (command: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;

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

function fetchWindowsSid(run: ToolRunner): Promise<string> {
  return run('whoami.exe', ['/user', '/fo', 'csv', '/nh']).then((stdout) => {
    const match = stdout.match(/(S-1-[0-9-]+)/);
    if (!match) throw new Error(`Could not determine Windows user SID from whoami output: ${stdout.trim()}`);
    return match[1]!;
  });
}

function currentWindowsSid(run: ToolRunner = runTool): Promise<string> {
  if (run !== runTool) return fetchWindowsSid(run);
  if (!cachedWindowsSid) {
    cachedWindowsSid = fetchWindowsSid(runTool);
    void cachedWindowsSid.catch(() => { cachedWindowsSid = undefined; });
  }
  return cachedWindowsSid;
}

/** Verify that a Windows SDDL DACL is protected (no inheritance) and grants access exclusively to `ownerSid`. */
export function isOwnerOnlyDirectorySddl(sddl: string, ownerSid: string): boolean {
  const daclMatch = sddl.trim().match(/^D:([A-Z]*)(\(.*\))(?:S:.*)?$/);
  if (!daclMatch) return false;
  const flags = daclMatch[1]!;
  const acesPart = daclMatch[2]!;
  if (!flags.includes('P')) return false;
  const aces = [...acesPart.matchAll(/\(([^()]*)\)/g)];
  if (aces.length === 0 || aces.map((m) => m[0]).join('') !== acesPart) return false;
  const allowedTrustees = new Set([ownerSid]);
  if (ownerSid === 'S-1-5-18') allowedTrustees.add('SY');
  else if (ownerSid === 'S-1-5-19') allowedTrustees.add('LS');
  else if (ownerSid === 'S-1-5-20') allowedTrustees.add('NS');
  else if (/^S-1-5-21-\d+-\d+-\d+-500$/.test(ownerSid)) allowedTrustees.add('LA');
  else if (/^S-1-5-21-\d+-\d+-\d+-501$/.test(ownerSid)) allowedTrustees.add('LG');
  let hasOwnerFullInherit = false;
  for (const match of aces) {
    const fields = match[1]!.split(';');
    if (fields.length !== 6) return false;
    const [aceType, aceFlags, rights, objectGuid, inheritGuid, trustee] = fields as [string, string, string, string, string, string];
    if (aceType !== 'A' || aceFlags.includes('ID') || objectGuid !== '' || inheritGuid !== '' || !allowedTrustees.has(trustee)) {
      return false;
    }
    if (aceFlags.includes('OI') && aceFlags.includes('CI') && (rights === 'FA' || rights === 'GA' || rights.toLowerCase() === '0x1f01ff')) {
      hasOwnerFullInherit = true;
    }
  }
  return hasOwnerFullInherit;
}

function parseIcaclsSave(content: string, expectedBase: string): string | null {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 2 || lines[0]!.toLowerCase() !== expectedBase.toLowerCase()) return null;
  return lines[1]!;
}

// Windows ignores POSIX modes. Protect the dedicated directory with a fresh owner-only DACL and verify it before writing credentials.
export async function restrictWindows(dir: string, run: ToolRunner = runTool): Promise<void> {
  const resolved = path.win32.resolve(dir);
  const parent = path.win32.dirname(resolved);
  const base = path.win32.basename(resolved);
  if (base) {
    const work = await mkdtemp(path.join(tmpdir(), 'tw-mcp-acl-'));
    try {
      const sid = await currentWindowsSid(run);
      const restoreFile = path.join(work, 'restore.acl');
      const verifyFile = path.join(work, 'verify.acl');
      // Atomically replace the entire DACL with a protected owner-only entry, stripping any inherited or unrelated explicit grants.
      await writeFile(restoreFile, Buffer.from(`${base}\r\nD:P(A;OICI;FA;;;${sid})\r\n`, 'utf16le'));
      await run('icacls.exe', [parent, '/restore', restoreFile]);
      await run('icacls.exe', [resolved, '/save', verifyFile]);
      const saved = (await readFile(verifyFile)).toString('utf16le');
      const sddl = parseIcaclsSave(saved, base);
      if (sddl && isOwnerOnlyDirectorySddl(sddl, sid)) return;
    } catch {
      // Fall back to Windows PowerShell's .NET ACL API if icacls/whoami fails or does not produce a verified owner-only DACL.
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', [
      '$ErrorActionPreference = "Stop"',
      '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$info = [System.IO.DirectoryInfo]::new($env:TILEWRIGHT_MCP_PRIVATE_DIR)',
      '$acl = New-Object System.Security.AccessControl.DirectorySecurity',
      '$acl.SetOwner($sid)',
      '$acl.SetAccessRuleProtection($true, $false)',
      '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")',
      '$acl.AddAccessRule($rule)',
      // Windows PowerShell's .NET Framework API also works when the Set-Acl module cannot load.
      '$info.SetAccessControl($acl)',
      '$actual = $info.GetAccessControl()',
      'if ($actual.GetOwner([System.Security.Principal.SecurityIdentifier]) -ne $sid) { throw "MCP credential directory is not owned by the current user." }',
      'if (-not $actual.AreAccessRulesProtected) { throw "MCP credential directory ACL is not protected." }',
      '$rules = @($actual.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))',
      'if ($rules.Count -eq 0) { throw "MCP credential directory ACL has no access rules." }',
      'foreach ($r in $rules) {',
      '  if ($r.IdentityReference -ne $sid -or $r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or $r.IsInherited) {',
      '    throw "MCP credential directory ACL is not strictly owner-only."',
      '  }',
      '}',
    ].join('\n'),
  ], { ...process.env, TILEWRIGHT_MCP_PRIVATE_DIR: dir });
}

export async function writeSession(
  file: string,
  session: Session,
  options?: { platform?: NodeJS.Platform; run?: ToolRunner },
): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error('MCP credential directory must be owned by you.');
  if ((options?.platform ?? process.platform) === 'win32') await restrictWindows(dir, options?.run);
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
