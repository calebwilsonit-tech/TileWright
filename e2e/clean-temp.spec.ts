import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import setup from './clean-temp';

test('test runs side by side: each cleans up its own temporary files and leaves the others alone', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-clean-'));
  const before = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  const make = (name: string, ageHours = 0): string => {
    const dir = path.join(base, name);
    fs.mkdirSync(dir);
    const then = new Date(Date.now() - ageHours * 3_600_000);
    fs.utimesSync(dir, then, then);
    return dir;
  };
  try {
    // another run that is still going (a process that is alive), one that was killed, and folders of the old kind
    const running = make(`tw-run-${process.ppid}-abc123`);
    const killed = make(`tw-run-${spawnSync(process.execPath, ['-e', '']).pid}-abc123`);
    const inUse = make('tilewright-e2e-new', 24);
    const stale = make('tilewright-game-old', 24);
    process.env.TMPDIR = process.env.TEMP = process.env.TMP = base;
    const done = setup();
    const own = os.tmpdir();
    expect(path.dirname(own)).toBe(base);
    expect([running, inUse, killed, stale].map((d) => fs.existsSync(d))).toEqual([true, true, false, true]);
    // what the tests make lands in the run's own folder, and goes with it
    fs.mkdtempSync(path.join(os.tmpdir(), 'tilewright-e2e-'));
    done();
    expect(os.tmpdir()).toBe(base);
    expect(fs.readdirSync(base).sort()).toEqual(['tilewright-e2e-new', 'tilewright-game-old', path.basename(running)].sort());
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});
