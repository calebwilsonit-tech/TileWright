import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openHeadless } from './headless';

const dirs: string[] = [];
function makeProject(extraProject: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tw-mcp-headless-'));
  dirs.push(dir);
  writeFileSync(
    path.join(dir, 'project.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'StyleTest',
      startScene: 'scenes/main.scene.json',
      scenes: ['scenes/main.scene.json'],
      ...extraProject,
    }),
  );
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('MCP headless read_style_guide', () => {
  it('handles missing, valid, corrupt JSON, and schema-invalid style-guide.json', async () => {
    const dir = makeProject();
    const call = await openHeadless(dir);

    const missing = await call('read_style_guide', {});
    expect(missing.content).toContain('No project style guide exists yet');

    writeFileSync(
      path.join(dir, 'style-guide.json'),
      JSON.stringify({
        version: 1,
        overview: { title: 'Lantern Vale', mood: 'Cozy twilight' },
        palette: { primary: '#d9a05b', accent: '#38bdf8' },
        models: { style: 'stylized', polyBudget: '< 10k tris' },
        ui: { theme: 'dark', fontFamily: 'Inter' },
        audio: { musicMood: 'Warm harp', tempoBpm: 96 },
      }),
    );
    const valid = await call('read_style_guide', {});
    expect(valid.content).toContain('## Overview');
    expect(valid.content).toContain('Lantern Vale');
    expect(valid.content).toContain('#d9a05b');
    expect(valid.content).toContain('Warm harp');

    writeFileSync(path.join(dir, 'style-guide.json'), '{ not valid json');
    const corrupt = await call('read_style_guide', {});
    expect(corrupt.content).toContain('not valid JSON');

    writeFileSync(path.join(dir, 'style-guide.json'), JSON.stringify({ version: 1, palette: { primary: 'bad-hex' } }));
    const invalid = await call('read_style_guide', {});
    expect(invalid.content).toContain('format problem');
  });
});
