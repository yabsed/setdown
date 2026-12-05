import { describe, expect, it } from 'vitest';
import { thumbnailSize } from './video-thumbnail';

describe('thumbnailSize', () => {
  it('makes a picture that lies down 200 wide and keeps its shape', () => {
    expect(thumbnailSize(1920, 1080)).toEqual({ width: 200, height: 112 });
    expect(thumbnailSize(640, 480)).toEqual({ width: 200, height: 150 });
  });
  it('makes a picture that stands 168 high', () => {
    expect(thumbnailSize(1080, 1920)).toEqual({ width: 94, height: 168 });
  });
  it('makes a square picture 168 each way', () => {
    expect(thumbnailSize(720, 720)).toEqual({ width: 168, height: 168 });
  });
  it('keeps a visible side for a strip', () => {
    expect(thumbnailSize(4000, 100)).toEqual({ width: 200, height: 16 });
    expect(thumbnailSize(100, 4000)).toEqual({ width: 16, height: 168 });
  });
  it('has no size for a file without a picture', () => {
    expect(thumbnailSize(0, 0)).toBeNull();
    expect(thumbnailSize(1920, 0)).toBeNull();
    expect(thumbnailSize(Number.NaN, 100)).toBeNull();
    expect(thumbnailSize(Number.POSITIVE_INFINITY, 100)).toBeNull();
  });
});
