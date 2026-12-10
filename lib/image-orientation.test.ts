import { describe, expect, it } from 'vitest';
import { imageShape } from './image-orientation';

describe('imageShape', () => {
  it('classifies wider-than-tall images as landscape', () => {
    expect(imageShape(1600, 906)).toEqual({ orientation: 'landscape', ratio: 1600 / 906 });
  });

  it('classifies taller-than-wide images as portrait', () => {
    expect(imageShape(900, 1600)).toEqual({ orientation: 'portrait', ratio: 900 / 1600 });
  });

  it('treats square images as portrait so they stay side by side', () => {
    expect(imageShape(800, 800)?.orientation).toBe('portrait');
  });

  it('returns null for sizes of an image that has not decoded', () => {
    expect(imageShape(0, 0)).toBeNull();
    expect(imageShape(100, 0)).toBeNull();
    expect(imageShape(Number.NaN, 100)).toBeNull();
  });
});
