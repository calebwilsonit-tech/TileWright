import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ZIP_TIMEOUT_MS = 10 * 60_000;

function describeFailure(error: unknown): string {
  const problem = error as { killed?: boolean; signal?: string; code?: string | number } | null;
  if (problem?.killed) return 'Windows ZIP compression timed out after 10 minutes.';
  if (problem?.code === 'ENOENT') return 'Windows tar.exe was not found.';
  if (problem?.code === 'EACCES' || problem?.code === 'EPERM') return 'Windows denied access while creating the ZIP archive.';
  if (typeof problem?.code === 'number') return `Windows tar.exe exited with status ${problem.code}.`;
  if (problem?.signal) return 'Windows tar.exe stopped before completing the ZIP archive.';
  return 'Windows tar.exe could not create the ZIP archive.';
}

/** Use Windows' bundled bsdtar. A GNU tar earlier in PATH cannot create ZIP archives. */
export async function writeWindowsZip(zip: string, folder: string, member: string, report: (progress: string) => void): Promise<void> {
  report('Preparing the Windows ZIP archive...');
  try {
    await fs.rm(zip, { force: true });
  } catch (error) {
    throw new Error('Could not clear the previous Windows ZIP archive. Check that the file is not in use.', { cause: error });
  }

  const started = Date.now();
  let size = 0;
  let checkingSize = false;
  const progress = () => {
    const seconds = Math.floor((Date.now() - started) / 1_000);
    const written = size > 0 ? `, ${(size / 1_048_576).toFixed(1)} MiB written` : '';
    report(`Compressing with Windows tar.exe (${seconds}s elapsed${written})...`);
  };
  progress();
  const timer = setInterval(() => {
    progress();
    if (checkingSize) return;
    checkingSize = true;
    void fs.stat(zip).then((stat) => { size = stat.size; }, () => undefined).finally(() => { checkingSize = false; });
  }, 5_000);
  try {
    await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'),
      ['-a', '-c', '-f', zip, '-C', folder, member], { timeout: ZIP_TIMEOUT_MS, windowsHide: true });
  } catch (error) {
    throw new Error(describeFailure(error), { cause: error });
  } finally {
    clearInterval(timer);
  }
  report('Windows ZIP archive created.');
}
