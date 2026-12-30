import { describe, expect, it } from 'vitest';
import { sanitizeAnimationClipName, validateVideoToAnimationInput } from './video-anim-tools';

describe('video_to_animation input validation', () => {
  it('sanitizes valid clip names and rejects empty or reserved names', () => {
    expect(sanitizeAnimationClipName('Walk Pad Take 1!')).toBe('Walk-Pad-Take-1');
    expect(sanitizeAnimationClipName('run_loop_02')).toBe('run_loop_02');
    expect(() => sanitizeAnimationClipName('CON')).toThrow();
    expect(() => sanitizeAnimationClipName('nul')).toThrow();
  });

  it('accepts valid .mp4/.webm options and rejects invalid extensions or bounds', () => {
    const parsed = validateVideoToAnimationInput({
      video: 'assets/video/walk-pad.mp4',
      name: 'pad walk',
      mode: 'body',
      startSec: 1.0,
      endSec: 2.5,
      loop: true,
      fps: 24,
      target: 'Hero',
    });
    expect(parsed).toEqual({
      video: 'assets/video/walk-pad.mp4',
      clipName: 'pad-walk',
      mode: 'body',
      startSec: 1.0,
      endSec: 2.5,
      loop: true,
      autoTrimLoop: false,
      crossfadeSec: undefined,
      fps: 24,
      target: 'Hero',
    });

    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mov', name: 'walk' })).toThrow('.mp4 or .webm');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.txt', name: 'walk' })).toThrow('.mp4 or .webm');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mp4', name: 'walk', startSec: 2, endSec: 1.5 })).toThrow('greater than startSec');
    expect(() => validateVideoToAnimationInput({ video: 'assets/video/walk.mp4', name: 'walk', crossfadeSec: 5 })).toThrow('between 0 and 2');
  });
});
