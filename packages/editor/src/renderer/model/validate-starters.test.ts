import { describe, expect, it } from 'vitest';
import { listTemplates } from '../project/templates';
import { EditorDoc } from './doc';
import { validateScene } from './validate';

describe('the built-in starters', () => {
  it.each(listTemplates().map((t) => [t.id, t] as const))('%s has nothing that stops an export (but a missing player, in the empty ones)', (_id, t) => {
    const doc = EditorDoc.fromScene(t.build('T').scene);
    expect(validateScene(doc).filter((p) => p.severity === 'error' && p.id !== 'no-player')).toEqual([]);
  });
});
