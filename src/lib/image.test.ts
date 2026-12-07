import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRasterIconDataUrl, optimizeWallpaper, sanitizeRasterDataUrl } from './image';

function bitmap(width: number, height: number) {
  return { width, height, close: vi.fn() } as unknown as ImageBitmap;
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AAAA') as unknown as HTMLCanvasElement['toDataURL'];
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap(64, 64)));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sanitizeRasterDataUrl', () => {
  it('accepts bounded PNG and WebP data URLs', () => {
    expect(sanitizeRasterDataUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(sanitizeRasterDataUrl('data:image/webp;base64,QUJD')).toBe('data:image/webp;base64,QUJD');
  });

  it('rejects SVG, other formats, and oversized payloads', () => {
    expect(sanitizeRasterDataUrl('data:image/svg+xml;base64,AAAA')).toBeNull();
    expect(sanitizeRasterDataUrl('data:image/gif;base64,AAAA')).toBeNull();
    expect(sanitizeRasterDataUrl('https://evil.example/icon.png')).toBeNull();
    const huge = `data:image/png;base64,${'A'.repeat(120_001)}`;
    expect(sanitizeRasterDataUrl(huge)).toBeNull();
  });

  it('rejects non-strings and malformed base64', () => {
    expect(sanitizeRasterDataUrl(null)).toBeNull();
    expect(sanitizeRasterDataUrl(42)).toBeNull();
    expect(sanitizeRasterDataUrl('data:image/png;base64,not base64!')).toBeNull();
  });
});

describe('createRasterIconDataUrl', () => {
  it('refuses non-PNG/WebP files before touching the decoder', async () => {
    const file = new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' });
    await expect(createRasterIconDataUrl(file, 64)).rejects.toThrow('PNG or WebP');
    expect(createImageBitmap).not.toHaveBeenCalled();
  });

  it('refuses files above the 512 KB limit', async () => {
    const file = new File([new Uint8Array(513 * 1024)], 'big.png', { type: 'image/png' });
    await expect(createRasterIconDataUrl(file, 64)).rejects.toThrow('512 KB');
  });

  it('rejects absurd source dimensions', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap(4, 4)));
    const file = new File(['x'], 'tiny.png', { type: 'image/png' });
    await expect(createRasterIconDataUrl(file, 64)).rejects.toThrow('8 pixels');
  });
});

describe('optimizeWallpaper', () => {
  it('keeps a small already-optimized file untouched', async () => {
    const file = new File([new Uint8Array(1024)], 'small.png', { type: 'image/png' });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap(1280, 720)));
    await expect(optimizeWallpaper(file)).resolves.toBe(file);
  });

  it('rejects images above 40 megapixels', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap(8_000, 6_000)));
    const file = new File(['x'], 'huge.png', { type: 'image/png' });
    await expect(optimizeWallpaper(file)).rejects.toThrow('40 megapixels');
  });
});
