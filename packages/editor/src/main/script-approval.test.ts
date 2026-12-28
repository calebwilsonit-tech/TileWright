import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
const { approvalPage } = await import('./script-approval');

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
