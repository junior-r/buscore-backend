import { describe, expect, it } from 'vitest';
import { resolveMediaPath } from './media-path';

describe('resolveMediaPath', () => {
  it('keeps paths inside the media root', () => {
    expect(resolveMediaPath('/data/media', 'job/playback.ogg')).toBe('/data/media/job/playback.ogg');
    expect(() => resolveMediaPath('/data/media', '../uploads/x')).toThrow(/outside/);
    expect(() => resolveMediaPath('/data/media', '/etc/passwd')).toThrow(/outside/);
  });
});
