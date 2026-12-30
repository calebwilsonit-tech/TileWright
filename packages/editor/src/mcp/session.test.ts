import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { isOwnerOnlyDirectorySddl, newToken, readSession, restrictWindows, writeSession, type ToolRunner } from './session';

const execFileAsync = promisify(execFile);

describe('Windows MCP credential ACL lockdown', () => {
  const ownerSid = 'S-1-5-21-111111111-222222222-333333333-1001';

  it('validates protected owner-only SDDL strings and rejects unrelated or inherited grants', () => {
    expect(isOwnerOnlyDirectorySddl(`D:P(A;OICI;FA;;;${ownerSid})`, ownerSid)).toBe(true);
    expect(isOwnerOnlyDirectorySddl(`D:PAI(A;OICI;FA;;;${ownerSid})`, ownerSid)).toBe(true);
    expect(isOwnerOnlyDirectorySddl('D:PAI(A;OICI;FA;;;LA)', 'S-1-5-21-111111111-222222222-333333333-500')).toBe(true);
    expect(isOwnerOnlyDirectorySddl('D:P(A;OICI;FA;;;SY)', 'S-1-5-18')).toBe(true);

    // Unprotected DACL (inheritance still enabled)
    expect(isOwnerOnlyDirectorySddl(`D:AI(A;OICI;FA;;;${ownerSid})`, ownerSid)).toBe(false);
    // Unrelated explicit grant left intact alongside owner grant
    expect(isOwnerOnlyDirectorySddl(`D:P(A;OICI;FA;;;${ownerSid})(A;OICI;RX;;;BU)`, ownerSid)).toBe(false);
    expect(isOwnerOnlyDirectorySddl(`D:P(A;OICI;FA;;;${ownerSid})(A;;GR;;;WD)`, ownerSid)).toBe(false);
    expect(isOwnerOnlyDirectorySddl(`D:P(A;OICI;FA;;;${ownerSid})(A;OICI;FA;;;S-1-5-21-111111111-222222222-333333333-1002)`, ownerSid)).toBe(false);
    // Inherited ACE or Deny ACE or missing owner full-control inherit rule
    expect(isOwnerOnlyDirectorySddl(`D:P(A;OICIID;FA;;;${ownerSid})`, ownerSid)).toBe(false);
    expect(isOwnerOnlyDirectorySddl(`D:P(D;OICI;FA;;;WD)(A;OICI;FA;;;${ownerSid})`, ownerSid)).toBe(false);
    expect(isOwnerOnlyDirectorySddl(`D:P(A;;FA;;;${ownerSid})`, ownerSid)).toBe(false);
    expect(isOwnerOnlyDirectorySddl('D:P', ownerSid)).toBe(false);
  });

  it('replaces the full DACL via icacls /restore and verifies it before skipping PowerShell', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tw-mcp-acl-test-'));
    const mcpDir = path.join(dir, 'mcp');
    await mkdir(mcpDir);
    let restoredSddl = '';
    const calls: string[] = [];
    const run: ToolRunner = vi.fn(async (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'whoami.exe') return `"DESKTOP\\user","${ownerSid}"\r\n`;
      if (command === 'icacls.exe' && args[1] === '/restore') {
        restoredSddl = (await readFile(args[2]!)).toString('utf16le');
        return 'Successfully processed 1 files; Failed processing 0 files\r\n';
      }
      if (command === 'icacls.exe' && args[1] === '/save') {
        await writeFile(args[2]!, Buffer.from(`mcp\r\nD:PAI(A;OICI;FA;;;${ownerSid})\r\n`, 'utf16le'));
        return 'Successfully processed 1 files; Failed processing 0 files\r\n';
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    try {
      await restrictWindows(mcpDir, run);
      expect(restoredSddl).toBe(`mcp\r\nD:P(A;OICI;FA;;;${ownerSid})\r\n`);
      expect(calls.some((c) => c.startsWith('powershell.exe'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back to PowerShell if icacls leaves an unrelated explicit grant, and refuses to write credentials if lockdown fails', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tw-mcp-acl-fallback-'));
    const mcpDir = path.join(dir, 'mcp');
    const file = path.join(mcpDir, 'session-123.json');
    let psCalled = false;
    const leakyIcacls: ToolRunner = vi.fn(async (command, args) => {
      if (command === 'whoami.exe') return `"DESKTOP\\user","${ownerSid}"\r\n`;
      if (command === 'icacls.exe' && args[1] === '/restore') return '';
      if (command === 'icacls.exe' && args[1] === '/save') {
        // Simulate an ACL that still contains an unrelated explicit grant to Everyone (WD).
        await writeFile(args[2]!, Buffer.from(`mcp\r\nD:P(A;OICI;FA;;;${ownerSid})(A;OICI;RX;;;WD)\r\n`, 'utf16le'));
        return '';
      }
      if (command === 'powershell.exe') {
        psCalled = true;
        return '';
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const failingAll: ToolRunner = vi.fn(async (command, args) => {
      if (command === 'whoami.exe') return `"DESKTOP\\user","${ownerSid}"\r\n`;
      if (command === 'icacls.exe' && args[1] === '/restore') return '';
      if (command === 'icacls.exe' && args[1] === '/save') {
        await writeFile(args[2]!, Buffer.from(`mcp\r\nD:P(A;OICI;FA;;;${ownerSid})(A;OICI;RX;;;BU)\r\n`, 'utf16le'));
        return '';
      }
      throw new Error('ACL lockdown failed');
    });
    try {
      await writeSession(file, { port: 31234, pid: process.pid, token: newToken() }, { platform: 'win32', run: leakyIcacls });
      expect(psCalled).toBe(true);

      const file2 = path.join(mcpDir, 'session-456.json');
      await expect(writeSession(file2, { port: 31235, pid: process.pid, token: newToken() }, { platform: 'win32', run: failingAll })).rejects.toThrow('ACL lockdown failed');
      await expect(readSession(file2)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'win32')('strips unrelated explicit grants on an existing Windows directory and credential file', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'tw-mcp-win-acl-'));
    const dir = path.join(base, 'mcp');
    const file = path.join(dir, `session-${process.pid}.json`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(file, '{"stale":true}');
      // Add unrelated explicit grants to Everyone (S-1-1-0) and BUILTIN\Users (S-1-5-32-545).
      await execFileAsync('icacls.exe', [dir, '/grant', '*S-1-1-0:(OI)(CI)R', '/grant', '*S-1-5-32-545:(OI)(CI)RX'], { windowsHide: true });
      await execFileAsync('icacls.exe', [file, '/grant', '*S-1-1-0:R'], { windowsHide: true });

      const session = { port: 31234, pid: process.pid, token: newToken() };
      await writeSession(file, session);
      expect(await readSession(file)).toEqual(session);

      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', [
          '$ErrorActionPreference = "Stop"',
          '$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()',
          '$me = $id.User.Value',
          '$tokenOwner = $id.Owner.Value',
          'function Inspect($p, $isDir) {',
          '  $acl = if ($isDir) { [System.IO.DirectoryInfo]::new($p).GetAccessControl() } else { [System.IO.FileInfo]::new($p).GetAccessControl() }',
          '  $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {',
          '    @{ sid = $_.IdentityReference.Value; type = $_.AccessControlType.ToString(); inherited = $_.IsInherited }',
          '  })',
          '  @{ owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; protected = $acl.AreAccessRulesProtected; rules = $rules }',
          '}',
          '@{ me = $me; tokenOwner = $tokenOwner; dir = (Inspect $env:TW_TEST_DIR $true); file = (Inspect $env:TW_TEST_FILE $false) } | ConvertTo-Json -Depth 5 -Compress',
        ].join('\n'),
      ], { windowsHide: true, env: { ...process.env, TW_TEST_DIR: dir, TW_TEST_FILE: file } });

      type Rule = { sid: string; type: string; inherited: boolean };
      const inspected = JSON.parse(stdout) as {
        me: string;
        tokenOwner: string;
        dir: { owner: string; protected: boolean; rules: Rule | Rule[] };
        file: { owner: string; protected: boolean; rules: Rule | Rule[] };
      };
      const asArray = (r: Rule | Rule[]): Rule[] => (Array.isArray(r) ? r : [r]);
      const dirRules = asArray(inspected.dir.rules);
      const fileRules = asArray(inspected.file.rules);
      // Elevated Windows processes assign TokenOwner (e.g. Administrators) to newly created objects; DACL rules must still be strictly user-only.
      const allowedOwners = [inspected.me, inspected.tokenOwner];
      expect(allowedOwners).toContain(inspected.dir.owner);
      expect(inspected.dir.protected).toBe(true);
      expect(dirRules.length).toBeGreaterThan(0);
      expect(dirRules.every((r) => r.sid === inspected.me && r.type === 'Allow' && !r.inherited)).toBe(true);

      expect(allowedOwners).toContain(inspected.file.owner);
      expect(fileRules.length).toBeGreaterThan(0);
      expect(fileRules.every((r) => r.sid === inspected.me && r.type === 'Allow')).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
