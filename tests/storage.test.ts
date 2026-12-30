import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import { buildExportBundle, parseImportedConfig, STORAGE_KEYS } from '../src/shared/storage';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('storage import/export', () => {
  it('round-trips standard FrameSize export bundle', () => {
    const bundle = buildExportBundle(DEFAULT_PRESETS, DEFAULT_SETTINGS);
    const parsed = parseImportedConfig(JSON.stringify(bundle));

    expect(parsed.presets).toHaveLength(DEFAULT_PRESETS.length);
    expect(parsed.presets[0].title).toBe(DEFAULT_PRESETS[0].title);
    expect(parsed.settings?.tooltipPosition).toBe('bottom-right');
  });

  it('supports legacy Window Resizer style preset arrays and deduplicates ids', () => {
    const legacy = JSON.stringify({
      resolutions: [
        { id: 'dup', name: 'iPhone', w: 375, h: 667, type: 'viewport', device: 'phone' },
        { id: 'dup', desc: 'Desktop', width: 1920, height: 1080, type: 'window', x: 10, y: 20 },
      ],
    });

    const parsed = parseImportedConfig(legacy);
    expect(parsed.presets).toHaveLength(2);
    expect(parsed.presets[0].icon).toBe('mobile');
    expect(parsed.presets[1].alignment).toBe('custom');
    expect(parsed.presets[1].left).toBe(10);
    expect(parsed.presets[0].id).not.toBe(parsed.presets[1].id);
  });

  it('rejects invalid JSON or empty payloads', () => {
    expect(() => parseImportedConfig('{bad json')).toThrow('INVALID_JSON');
    expect(() => parseImportedConfig(JSON.stringify({ presets: [] }))).toThrow('EMPTY_PRESETS');
  });
});

describe('storage parallel reads', () => {
  const origChrome = (globalThis as Record<string, unknown>).chrome;

  afterEach(() => {
    if (origChrome === undefined) {
      delete (globalThis as Record<string, unknown>).chrome;
    } else {
      (globalThis as Record<string, unknown>).chrome = origChrome;
    }
    vi.resetModules();
  });

  it('loadAppData batches keys and reads local and sync in parallel with field-level fallback', async () => {
    const localDeferred = createDeferred<Record<string, unknown>>();
    const syncDeferred = createDeferred<Record<string, unknown>>();

    const localGet = vi.fn(() => localDeferred.promise);
    const syncGet = vi.fn(() => syncDeferred.promise);

    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: { get: localGet, set: vi.fn() },
        sync: { get: syncGet, set: vi.fn() },
      },
    };

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');

    const loadPromise = loadAppData();

    // Both local.get and sync.get must be started immediately in parallel
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([
      STORAGE_KEYS.SYNC_PREF,
      STORAGE_KEYS.PRESETS,
      STORAGE_KEYS.SETTINGS,
    ]);
    expect(syncGet).toHaveBeenCalledWith([STORAGE_KEYS.PRESETS, STORAGE_KEYS.SETTINGS]);

    // Sync has presets, local has settings -> field-level fallback should merge both without extra reads
    localDeferred.resolve({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipDuration: 3500 },
    });
    syncDeferred.resolve({
      [STORAGE_KEYS.PRESETS]: [
        { id: 'custom-1', title: 'Custom', width: 800, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' },
      ],
    });

    const result = await loadPromise;
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(result.presets).toHaveLength(1);
    expect(result.presets[0].id).toBe('custom-1');
    expect(result.settings.tooltipDuration).toBe(3500);
    expect(result.settings.syncEnabled).toBe(true);
  });

  it('loadAppData falls back to local when sync is disabled or rejects', async () => {
    const localGet = vi.fn(async () => ({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [
        { id: 'local-1', title: 'Local', width: 1024, height: 768, target: 'window', icon: 'laptop', alignment: 'keep' },
      ],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, language: 'en' },
    }));
    const syncGet = vi.fn(async () => {
      throw new Error('sync quota error');
    });

    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: { get: localGet, set: vi.fn() },
        sync: { get: syncGet, set: vi.fn() },
      },
    };

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');

    const result = await loadAppData();
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(result.presets[0].id).toBe('local-1');
    expect(result.settings.language).toBe('en');
    expect(result.settings.syncEnabled).toBe(false);
  });

  it('loadSettings reads only settings keys in parallel without fetching presets', async () => {
    const localDeferred = createDeferred<Record<string, unknown>>();
    const syncDeferred = createDeferred<Record<string, unknown>>();

    const localGet = vi.fn(() => localDeferred.promise);
    const syncGet = vi.fn(() => syncDeferred.promise);

    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: { get: localGet, set: vi.fn() },
        sync: { get: syncGet, set: vi.fn() },
      },
    };

    vi.resetModules();
    const { loadSettings } = await import('../src/shared/storage');

    const promise = loadSettings();
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([STORAGE_KEYS.SYNC_PREF, STORAGE_KEYS.SETTINGS]);
    expect(syncGet).toHaveBeenCalledWith([STORAGE_KEYS.SETTINGS]);

    localDeferred.resolve({ [STORAGE_KEYS.SYNC_PREF]: true });
    syncDeferred.resolve({
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: false },
    });

    const settings = await promise;
    expect(settings.autoZoomOversized).toBe(false);
    expect(settings.syncEnabled).toBe(true);
  });
});
