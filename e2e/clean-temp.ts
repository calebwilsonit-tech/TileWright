import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The tests make throwaway projects, user-data folders and (for the export test) whole copies of the game runtime,
 * hundreds of megabytes each. Each run keeps all of them in a temporary folder of its own and removes that when it ends,
 * so runs side by side (two checkouts, say) never clean up each other's. What a run that was killed left behind is removed
 * by the next one.
 */

const RUN = /^tw-run-(\d+)-/;
/** Folders from before runs had one of their own: only old ones, which no run can still be using. */
const LOOSE = /^tilewright-(e2e|game)-/;
const LOOSE_AGE_MS = 6 * 60 * 60 * 1000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function remove(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    /* something still has it open: a later run removes it */
  }
}

function sweep(base: string): void {
  for (const name of fs.readdirSync(base)) {
    const dir = path.join(base, name);
    const owner = RUN.exec(name)?.[1];
    if (owner !== undefined) {
      if (!alive(Number(owner))) remove(dir);
    } else if (LOOSE.test(name)) {
      const changed = fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs;
      if (changed !== undefined && Date.now() - changed > LOOSE_AGE_MS) remove(dir);
    }
  }
}

/** Playwright's global setup: give this run its temporary folder. What it returns runs when the run ends. */
export default function setup(): () => void {
  const base = os.tmpdir();
  sweep(base);
  const own = fs.mkdtempSync(path.join(base, `tw-run-${process.pid}-`));
  const before = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  // the workers, and the apps they start, are made after this and inherit it
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = own;
  return () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    remove(own);
  };
}
