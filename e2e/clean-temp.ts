import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The tests make throwaway projects, user-data folders and (for the export test) whole copies of the game runtime,
 * hundreds of megabytes each. Each run keeps all of them in a temporary folder of its own and removes that when it ends,
 * so runs side by side (two checkouts, say) never clean up each other's. What a run that was killed left behind is removed
 * by the next one.
 */

// Legacy loose folders have no ownership record. Even an old one may belong to a live Electron process.
const RUN = /^tw-run-([1-9]\d*)-[a-zA-Z0-9]{6}$/;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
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
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const owner = RUN.exec(entry.name)?.[1];
    if (owner && !alive(Number(owner))) remove(path.join(base, entry.name));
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
