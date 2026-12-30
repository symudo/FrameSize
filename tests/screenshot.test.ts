import { describe, expect, it } from 'vitest';
import {
  buildScreenshotFilename,
  dataUrlToBlob,
  formatScreenshotTimestamp,
  isRestrictedTabUrl,
  sanitizeFilenamePart,
} from '../src/shared/screenshot';

describe('screenshot utilities', () => {
  it('identifies restricted browser URLs and allows standard HTTP/HTTPS pages', () => {
    expect(isRestrictedTabUrl('https://example.com/dashboard?tab=1')).toBe(false);
    expect(isRestrictedTabUrl('http://localhost:3000/app')).toBe(false);
    expect(isRestrictedTabUrl('http://127.0.0.1:8080/')).toBe(false);

    expect(isRestrictedTabUrl('chrome://extensions')).toBe(true);
    expect(isRestrictedTabUrl('edge://settings/profiles')).toBe(true);
    expect(isRestrictedTabUrl('about:addons')).toBe(true);
    expect(isRestrictedTabUrl('about:blank')).toBe(true);
    expect(isRestrictedTabUrl('chrome-extension://abcdef/popup/index.html')).toBe(true);
    expect(isRestrictedTabUrl('moz-extension://123456/popup/index.html')).toBe(true);
    expect(isRestrictedTabUrl('view-source:https://example.com')).toBe(true);
    expect(isRestrictedTabUrl('https://chromewebstore.google.com/detail/framesize')).toBe(true);
    expect(isRestrictedTabUrl('https://chrome.google.com/webstore/detail/framesize')).toBe(true);
    expect(isRestrictedTabUrl('https://addons.mozilla.org/en-US/firefox/addon/framesize/')).toBe(
      true
    );
    expect(isRestrictedTabUrl('https://microsoftedge.microsoft.com/addons/detail/test')).toBe(
      true
    );
    expect(isRestrictedTabUrl('')).toBe(true);
    expect(isRestrictedTabUrl(undefined)).toBe(true);
    expect(isRestrictedTabUrl('not a url')).toBe(true);
  });

  it('sanitizes filename segments by removing invalid filesystem characters', () => {
    expect(sanitizeFilenamePart('Example.COM')).toBe('example.com');
    expect(sanitizeFilenamePart('my:host/with*bad?chars<>|"\\')).toBe('my-host-with-bad-chars');
    expect(sanitizeFilenamePart('...---...')).toBe('page');
    expect(sanitizeFilenamePart('', 'fallback')).toBe('fallback');
    expect(sanitizeFilenamePart('a'.repeat(100)).length).toBeLessThanOrEqual(64);
  });

  it('formats timestamps deterministically without invalid filename characters', () => {
    const fixedDate = new Date(2026, 11, 30, 5, 9, 7);
    expect(formatScreenshotTimestamp(fixedDate)).toBe('20261230-050907');
  });

  it('builds deterministic PNG filenames with host, viewport dimensions, and timestamp', () => {
    const fixedDate = new Date(2026, 11, 30, 14, 25, 3);

    expect(
      buildScreenshotFilename({
        url: 'https://Docs.Example.com:8443/guide',
        width: 1280,
        height: 720,
        date: fixedDate,
      })
    ).toBe('framesize-docs.example.com-1280x720-20261230-142503.png');

    expect(
      buildScreenshotFilename({
        url: 'http://localhost:5173/',
        width: 390.4,
        height: 843.6,
        date: fixedDate,
      })
    ).toBe('framesize-localhost-390x844-20261230-142503.png');

    expect(
      buildScreenshotFilename({
        url: undefined,
        width: null,
        height: null,
        date: fixedDate,
      })
    ).toBe('framesize-page-viewport-20261230-142503.png');
  });

  it('converts base64 PNG data URLs to Blobs and rejects invalid data URLs', async () => {
    // 1x1 transparent PNG
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const blob = dataUrlToBlob(`data:image/png;base64,${pngBase64}`);
    expect(blob.type).toBe('image/png');
    expect(blob.size).toBeGreaterThan(0);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    // PNG magic header: 89 50 4E 47
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    expect(() => dataUrlToBlob('https://example.com/image.png')).toThrow('INVALID_DATA_URL');
  });
});
