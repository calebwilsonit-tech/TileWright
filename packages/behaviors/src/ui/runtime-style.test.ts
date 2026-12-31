import { expect, it } from 'vitest';
import { UiStyleSchema } from '@tilewright/runtime';
import { cssOf, SCREENS_CSS } from './screens-dom';

it('uses a sans fallback and keeps native scrollbars off plain panels and engine scrollers', () => {
  expect(SCREENS_CSS).toContain('var(--tw-font, system-ui, sans-serif)');
  expect(SCREENS_CSS).toMatch(/\.tw-w\.panel [^{]*\{[^}]*overflow: visible/);
  expect(cssOf({}).overflow).toBeUndefined();
  expect(cssOf({ scroll: true }).overflow).toBe('auto');
  expect(cssOf({ scroll: true }, true).overflow).toBeUndefined();
});

it('scales frame edges independently from the source slices and respects spacing and theme colors', () => {
  const style = UiStyleSchema.parse({
    nineSlice: { sprite: 'frame', slice: 8, width: 12 },
    gradient: { from: 'var(--tw-color-danger)', to: '#000' },
    blur: 4, insets: [1, 2, 3, 4], letterSpacing: 1, lineHeight: 1.25,
  });
  expect(cssOf(style, false, (sprite) => 'blob:' + sprite)).toMatchObject({
    'border-image': 'url("blob:frame") 8 fill / 12px stretch',
    'background-image': 'linear-gradient(180deg, var(--tw-color-danger), #000)',
    'backdrop-filter': 'blur(4px)', padding: '1px 2px 3px 4px', 'letter-spacing': '1px', 'line-height': '1.25',
  });
  expect(cssOf(style)['border-image']).toBeUndefined();
});
