import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeWindowsZip } from './windows-archive';

const mocks = vi.hoisted(() => ({ execFile: vi.fn(), rm: vi.fn(), stat: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: mocks.execFile }));
vi.mock('node:fs/promises', () => ({ default: { rm: mocks.rm, stat: mocks.stat } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.rm.mockResolvedValue(undefined);
  mocks.stat.mockResolvedValue({ size: 2 * 1_048_576 });
});

afterEach(() => vi.useRealTimers());

it('reports archive progress and stops updates when Windows tar returns', async () => {
  let finish!: (error: Error | null) => void;
  mocks.execFile.mockImplementation((_file, _args, _options, callback: typeof finish) => { finish = callback; });
  const report = vi.fn();
  const writing = writeWindowsZip('archive.zip', 'out', 'The Game', report);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(mocks.execFile).toHaveBeenCalledWith(expect.stringMatching(/System32[/\\]tar\.exe$/),
    ['-a', '-c', '-f', 'archive.zip', '-C', 'out', 'The Game'], { timeout: 600_000, windowsHide: true }, expect.any(Function));
  expect(report.mock.calls.map(([message]) => message)).toEqual([
    'Preparing the Windows ZIP archive...',
    'Compressing with Windows tar.exe (0s elapsed)...',
    'Compressing with Windows tar.exe (5s elapsed)...',
    'Compressing with Windows tar.exe (10s elapsed, 2.0 MiB written)...',
  ]);
  finish(null);
  await writing;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(report).toHaveBeenCalledTimes(5);
  expect(report).toHaveBeenLastCalledWith('Windows ZIP archive created.');
});

it('distinguishes failure before compression from a subprocess timeout without exposing paths', async () => {
  const report = vi.fn();
  mocks.rm.mockRejectedValueOnce(new Error('Permission denied at private/export/archive.zip'));
  await expect(writeWindowsZip('archive.zip', 'out', '.', report)).rejects.toThrow(
    'Could not clear the previous Windows ZIP archive. Check that the file is not in use.',
  );
  expect(mocks.execFile).not.toHaveBeenCalled();

  mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(Object.assign(new Error('Command failed: tar private/export/archive.zip'), { killed: true }));
  });
  await expect(writeWindowsZip('archive.zip', 'out', '.', report)).rejects.toThrow('Windows ZIP compression timed out after 10 minutes.');
  expect(vi.getTimerCount()).toBe(0);
});
