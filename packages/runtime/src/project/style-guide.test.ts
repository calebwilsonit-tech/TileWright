import { describe, expect, it } from 'vitest';
import { defaultStyleGuide, formatStyleGuide, mergeStyleGuide, parseStyleGuide } from './style-guide';

describe('Project StyleGuide', () => {
  it('parses a complete style guide covering overview, palette, models, ui, audio, and rules', () => {
    const parsed = parseStyleGuide({
      version: 1,
      overview: { title: 'Sunlit Dune', genre: 'Rally', mood: 'Warm adventure', referenceKeywords: ['terracotta', 'brass'], avoid: ['neon'] },
      palette: { primary: '#d9a05b', accent: '#187470', background: '#14161b' },
      models: { style: 'realistic', scaleConvention: '1 unit = 1m', polyBudget: '< 15k tris per hero prop' },
      ui: { theme: 'dark', fontFamily: 'Inter', cornerRadius: '8px' },
      audio: { musicMood: 'Acoustic desert percussion', tempoBpm: 118, sfxStyle: 'Dry gravel and punchy turbo' },
      rules: ['All meshes must rest flush on Y=0.'],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const text = formatStyleGuide(parsed.value);
    expect(text).toContain('## Overview');
    expect(text).toContain('## Palette');
    expect(text).toContain('## Models & 3D/2D Art');
    expect(text).toContain('## UI');
    expect(text).toContain('## Audio');
    expect(text).toContain('All meshes must rest flush on Y=0.');
  });

  it('rejects invalid hex lengths, unknown keys, whitespace-only rules, and out-of-range tempoBpm', () => {
    expect(parseStyleGuide({ palette: { primary: 'orange' } }).ok).toBe(false);
    expect(parseStyleGuide({ palette: { primary: '#12345' } }).ok).toBe(false);
    expect(parseStyleGuide({ palette: { primary: '#1234567' } }).ok).toBe(false);
    expect(parseStyleGuide({ palette: { primary: '#abc' } }).ok).toBe(true);
    expect(parseStyleGuide({ palette: { primary: '#11223344' } }).ok).toBe(true);
    expect(parseStyleGuide({ audio: { tempoBpm: 500 } }).ok).toBe(false);
    expect(parseStyleGuide({ models: { polyCount: '10k' } }).ok).toBe(false);
    expect(parseStyleGuide({ rules: ['   '] }).ok).toBe(false);
    expect(parseStyleGuide({ version: 2 }).ok).toBe(false);
  });

  it('deep-merges sections without clobbering unrelated sections, clones arrays, and clears empty fields/rules', () => {
    const base = mergeStyleGuide(defaultStyleGuide(), {
      overview: { title: 'Test', referenceKeywords: ['warm'] },
      models: { style: 'stylized', polyBudget: '8k tris' },
      ui: { theme: 'dark', fontFamily: 'Georgia' },
      audio: { musicMood: 'Mysterious', tempoBpm: 92 },
      rules: ['Rule A'],
    });
    const next = mergeStyleGuide(base, {
      models: { materialRules: 'Matte hand-painted wood and stone', polyBudget: '' },
      rules: [],
    });
    expect(next.models).toEqual({ style: 'stylized', materialRules: 'Matte hand-painted wood and stone' });
    expect(next.ui).toEqual({ theme: 'dark', fontFamily: 'Georgia' });
    expect(next.audio).toEqual({ musicMood: 'Mysterious', tempoBpm: 92 });
    expect(next.rules).toBeUndefined();
    // Unpatched sections have independent array copies
    next.overview?.referenceKeywords?.push('mutated');
    expect(base.overview?.referenceKeywords).toEqual(['warm']);
    expect(formatStyleGuide(defaultStyleGuide())).toBe('(Style guide is empty.)');
  });
});
