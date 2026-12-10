export type ImageOrientation = 'portrait' | 'landscape';

export interface ImageShape {
  orientation: ImageOrientation;
  /** width / height of the source image. */
  ratio: number;
}

/**
 * Classify an image by its natural size. Wider than tall is landscape;
 * square and taller-than-wide count as portrait, so they keep the
 * side-by-side layout on the display. Returns null for unusable sizes
 * (an image that has not decoded reports 0 × 0).
 */
export function imageShape(width: number, height: number): ImageShape | null {
  if (!(width > 0) || !(height > 0)) return null;
  const ratio = width / height;
  return { orientation: ratio > 1 ? 'landscape' : 'portrait', ratio };
}
