const RESTRICTED_STORE_HOSTS = new Set([
  'chromewebstore.google.com',
  'addons.mozilla.org',
]);

/**
 * Returns true if the URL cannot be captured by FrameSize (non-HTTP/HTTPS schemes
 * such as chrome://, edge://, about:, extension pages, or browser extension stores).
 */
export function isRestrictedTabUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  if (RESTRICTED_STORE_HOSTS.has(host)) {
    return true;
  }
  if (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) {
    return true;
  }
  if (host === 'microsoftedge.microsoft.com' && parsed.pathname.startsWith('/addons')) {
    return true;
  }

  return false;
}

/**
 * Sanitizes a string for safe cross-platform filenames (Windows / macOS / Linux).
 */
export function sanitizeFilenamePart(input: string, fallback = 'page'): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[\x00-\x1f<>:"/\\|?*\s]+/g, '-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
    .replace(/[.-]+$/g, '');

  return cleaned || fallback;
}

/**
 * Formats a deterministic, filesystem-safe local timestamp: YYYYMMDD-HHmmss.
 */
export function formatScreenshotTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

export interface ScreenshotFilenameOptions {
  url?: string | null;
  width?: number | null;
  height?: number | null;
  date?: Date;
}

/**
 * Builds a deterministic PNG filename including sanitized host, viewport dimensions, and timestamp.
 */
export function buildScreenshotFilename(options: ScreenshotFilenameOptions): string {
  let rawHost = '';
  if (options.url) {
    try {
      rawHost = new URL(options.url).hostname;
    } catch {
      rawHost = '';
    }
  }
  const host = sanitizeFilenamePart(rawHost, 'page');

  const w =
    typeof options.width === 'number' && Number.isFinite(options.width) && options.width > 0
      ? Math.round(options.width)
      : null;
  const h =
    typeof options.height === 'number' && Number.isFinite(options.height) && options.height > 0
      ? Math.round(options.height)
      : null;
  const dims = w !== null && h !== null ? `${w}x${h}` : 'viewport';
  const timestamp = formatScreenshotTimestamp(options.date);

  return `framesize-${host}-${dims}-${timestamp}.png`;
}

/**
 * Converts a base64 PNG data URL into a Blob (needed for Firefox MV3 downloads.download).
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    throw new Error('INVALID_DATA_URL');
  }
  const mimeType = match[1];
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}
