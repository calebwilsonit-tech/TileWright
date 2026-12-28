import { describe, expect, it, vi } from 'vitest';

/** A window that only remembers what it was told to do. */
class FakeWindow {
  static last: FakeWindow;
  url = '';
  hooks = new Map<string, (...args: unknown[]) => void>();
  webContents = { setWindowOpenHandler: () => undefined, on: (name: string, fn: (...args: unknown[]) => void) => void this.hooks.set(name, fn) };
  constructor() {
    FakeWindow.last = this;
  }
  setMenu = () => undefined;
  on = () => undefined;
  once = () => undefined;
  isDestroyed = () => false;
  destroy = () => undefined;
  async loadURL(url: string): Promise<void> {
    this.url = url;
  }
}
vi.mock('electron', () => ({ BrowserWindow: FakeWindow }));
const { approvalPage, askInWindow } = await import('./script-approval');

const plan = {
  files: [
    { path: 'assets/models/crate.glb', exists: true },
    { path: 'assets/models/crate.blender.py', exists: false },
  ],
  others: ['assets/models/crate-lod1.glb'],
};

describe('the page that asks before a modelling script runs', () => {
  const script = [...Array.from({ length: 80 }, (_, i) => `line_${i}`), `long = "${'x'.repeat(500)}TAIL"`, 'import os  # <script>alert(1)</script>'].join('\n');
  const page = approvalPage({ name: 'crate', script, args: { seed: 7, target: '/home/me/.ssh' }, replace: true }, '/games/a', plan);

  it('holds the whole script, however long, and the values it is given', () => {
    expect(page).toContain('line_0');
    expect(page).toContain('line_79');
    expect(page).toContain(`${'x'.repeat(500)}TAIL`);
    expect(page).toContain('82 lines');
    expect(page).toContain('&#34;target&#34;: &#34;/home/me/.ssh&#34;');
  });

  it('says where it writes and what it replaces', () => {
    expect(page).toContain('/games/a');
    expect(page).toContain('<code>assets/models/crate.glb</code>: REPLACES the existing file');
    expect(page).toContain('<code>assets/models/crate.blender.py</code>: new file');
    expect(page).toContain('<code>assets/models/crate-lod1.glb</code>: REPLACED if the script makes it again');
  });

  it('calls an unchanged script unchanged, not refused', () => {
    const again = approvalPage({ name: 'crate', script: 'x' }, '/games/a', { files: [{ path: 'assets/models/crate.blender.py', exists: true, same: true }], others: [] });
    expect(again).toContain('unchanged: the same script is written again');
    expect(again).not.toContain('will be refused');
  });

  it('takes the answer by its fragment, however the system spells the address of the page', async () => {
    for (const [hash, answer] of [['#run', true], ['#cancel', false]] as const) {
      FakeWindow.last = undefined as never;
      const asked = askInWindow({} as never, '<p>page</p>');
      await vi.waitFor(() => expect(FakeWindow.last?.url).toContain('approve.html'));
      FakeWindow.last.hooks.get('did-navigate-in-page')!({}, `file:///C:/Users/SHORTN~1/approve.html${hash}`);
      expect(await asked).toBe(answer);
    }
  });

  it('runs none of it, and hides none of it', () => {
    expect(page).not.toContain('<script');
    expect(page).toContain("default-src 'none'");
    const sneaky = approvalPage({ name: 'a', script: 'ok = 1\rimport os\n# \u202Egnp.exe' }, '/games/a', plan);
    expect(sneaky).toContain('3 lines');
    expect(sneaky).toContain('⟨U+202E⟩');
    expect(sneaky).not.toContain('\u202E');
    expect(sneaky).toContain('TW_ARGS');
  });
});
