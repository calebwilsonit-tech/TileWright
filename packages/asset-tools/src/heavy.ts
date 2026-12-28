import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Env } from './install';

const GiB = 2 ** 30;
export function memoryLimit(): number {
  const free = Number(/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? 0) * 1024;
  return Math.min(14, Math.floor(free / GiB) - 3);
}

/** One step at a time, each in a scope of its own: at most 14 GB of RAM, and 4 GB of swap for a local model. A step that asks for more is stopped, and nothing else on the computer with it. The lock covers the entire process tree, across editor and CLI. Refuse local inference without cgroup accounting. */
export function bounded(command: string, args: string[], env: Env, local = false): [string, string[]] {
  if (process.platform !== 'linux') {
    if (local) throw new Error('Local generation requires Linux x86-64 with systemd and CUDA. Use the code method on Windows.');
    return [command, args];
  }
  const cap = memoryLimit();
  if (cap < (local ? 11 : 2)) throw new Error('Too little available RAM. Close other programs and try again.');
  const runtime = env.XDG_RUNTIME_DIR;
  const lock = path.join(runtime || os.homedir(), '.tilewright-3d.lock');
  const run = ['-F', lock, command, ...args];
  if (runtime && existsSync(path.join(runtime, 'systemd/private')) && existsSync('/sys/fs/cgroup/cgroup.controllers')) {
    return ['systemd-run', ['--user', '--scope', '--collect', '--quiet', '-p', 'MemoryMax=' + cap + 'G', '-p', 'MemorySwapMax=' + (local ? 4 : 1) + 'G', 'flock', ...run]];
  }
  if (local) throw new Error('Local generation requires a systemd user session and cgroup v2.');
  return ['prlimit', ['--as=' + cap * GiB, '--', 'flock', ...run]];
}
