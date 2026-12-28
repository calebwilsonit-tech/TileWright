import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export interface Session {
  port: number;
  token: string;
}

const tokenPattern = /^[a-f0-9]{64}$/;
export const newToken = (): string => randomBytes(32).toString('hex');

export function authenticates(header: string | undefined, token: string): boolean {
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  return tokenPattern.test(supplied) && timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(token, 'hex'));
}

// Windows ignores POSIX modes. Protect the dedicated directory before putting any credential in it.
const restrictWindows = (dir: string) => promisify(execFile)('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-Command', [
    '$ErrorActionPreference = "Stop"',
    '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl = New-Object System.Security.AccessControl.DirectorySecurity',
    '$acl.SetOwner($sid)',
    '$acl.SetAccessRuleProtection($true, $false)',
    '$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")',
    '$acl.AddAccessRule($rule)',
    'Set-Acl -LiteralPath $env:TILEWRIGHT_MCP_PRIVATE_DIR -AclObject $acl',
  ].join('\n'),
], { windowsHide: true, env: { ...process.env, TILEWRIGHT_MCP_PRIVATE_DIR: dir } });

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
  if (!tokenPattern.test(session?.token) || !Number.isInteger(session.port) || session.port <= 0 || session.port > 65535) {
    throw new Error('MCP credential file is invalid.');
  }
  return session;
}
