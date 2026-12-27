import { describe, expect, it } from 'vitest';
import { checkProviderKeyId, pictureKeyId, secureKeyStorage } from './assistant-keys';

describe('provider credentials', () => {
  it('accepts exactly the supported assistant API key names', () => {
    expect(checkProviderKeyId('ai:openai')).toBe('ai:openai');
    expect(checkProviderKeyId('ai:gemini')).toBe('ai:gemini');
    expect(() => checkProviderKeyId('ai:other')).toThrow();
    expect(() => pictureKeyId('pictures', 'ai:openai')).toThrow();
  });

  it('requires a real keyring on Linux', () => {
    expect(secureKeyStorage('linux', false, 'unknown')).toBe(false);
    expect(secureKeyStorage('linux', true, 'basic_text')).toBe(false);
    expect(secureKeyStorage('linux', true, 'gnome_libsecret')).toBe(true);
    expect(secureKeyStorage('win32', true, '')).toBe(true);
  });
});
