import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import setup from './clean-temp';

it('sweeps only dead run folders and tears down only its own run', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-sweep-'));
  try {
    for (const key of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(key, base);
    const live = fs.mkdtempSync(path.join(base, `tw-run-${process.pid}-`));
    const sibling = fs.mkdtempSync(path.join(live, 'tilewright-e2e-'));
    const loose = fs.mkdtempSync(path.join(base, 'tilewright-e2e-'));
    fs.utimesSync(loose, 1, 1);
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    const stale = fs.mkdtempSync(path.join(base, `tw-run-${dead}-`));
    const teardown = setup();
    const own = os.tmpdir();
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(own)).toBe(true);
    teardown();
    expect(os.tmpdir()).toBe(base);
    expect(fs.existsSync(own)).toBe(false);
    expect(fs.existsSync(sibling)).toBe(true);
    expect(fs.existsSync(loose)).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
