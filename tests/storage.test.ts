import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import type { Preset, Settings } from '../src/shared/types';

const mockState = vi.hoisted(() => {
  let localStore: Record<string, unknown> = {};
  let syncStore: Record<string, unknown> = {};
  let syncSetError: Error | null = null;

  const readStore = (
    store: Record<string, unknown>,
    keys?: string | string[] | Record<string, unknown> | null
  ): Record<string, unknown> => {
    if (keys === undefined || keys === null) {
      return { ...store };
    }
    if (typeof keys === 'string') {
      return keys in store ? { [keys]: store[keys] } : {};
    }
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (k in store) out[k] = store[k];
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, defVal] of Object.entries(keys)) {
      out[k] = k in store ? store[k] : defVal;
    }
    return out;
  };

  return {
    reset() {
      localStore = {};
      syncStore = {};
      syncSetError = null;
    },
    get localStore() {
      return localStore;
    },
    get syncStore() {
      return syncStore;
    },
    setSyncError(err: Error | null) {
      syncSetError = err;
    },
    ext: {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
            readStore(localStore, keys)
          ),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStore, items);
          }),
        },
        sync: {
          get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
            readStore(syncStore, keys)
          ),
          set: vi.fn(async (items: Record<string, unknown>) => {
            if (syncSetError) {
              throw syncSetError;
            }
            Object.assign(syncStore, items);
          }),
        },
      },
    },
  };
});

vi.mock('../src/shared/ext', () => ({
  ext: mockState.ext,
}));

import {
  buildExportBundle,
  loadAppData,
  parseImportedConfig,
  retryCloudSync,
  savePresets,
  saveSettings,
  STORAGE_KEYS,
} from '../src/shared/storage';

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

  it('rejects invalid JSON, invalid schema, or empty payloads', () => {
    expect(() => parseImportedConfig('{bad json')).toThrow('INVALID_JSON');
    expect(() => parseImportedConfig(JSON.stringify({ foo: 'bar' }))).toThrow('INVALID_SCHEMA');
    expect(() => parseImportedConfig(JSON.stringify({ presets: [] }))).toThrow('EMPTY_PRESETS');
  });
});

describe('storage sync fallback and recovery', () => {
  beforeEach(() => {
    mockState.reset();
    vi.clearAllMocks();
  });

  it('pauses sync and preserves local presets on sync write failure across reloads', async () => {
    const staleCloudPresets: Preset[] = [
      {
        id: 'stale-1',
        title: 'Stale Cloud Preset',
        width: 800,
        height: 600,
        target: 'viewport',
        icon: 'desktop',
        alignment: 'center',
      },
    ];
    mockState.syncStore[STORAGE_KEYS.PRESETS] = staleCloudPresets;
    mockState.syncStore[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS };

    const newLocalPresets: Preset[] = [
      ...staleCloudPresets,
      {
        id: 'local-2',
        title: 'New Local Preset',
        width: 1440,
        height: 900,
        target: 'viewport',
        icon: 'laptop',
        alignment: 'center',
      },
    ];

    mockState.setSyncError(new Error('QUOTA_BYTES_PER_ITEM quota exceeded'));
    const saveRes = await savePresets(newLocalPresets);

    expect(saveRes).toEqual({ usedFallback: true });
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PAUSED]).toBe(true);
    expect(mockState.localStore[STORAGE_KEYS.PRESETS]).toEqual(newLocalPresets);

    // Reloading app data must return local presets rather than reverting to stale cloud presets
    const reloaded = await loadAppData();
    expect(reloaded.presets.map((p) => p.id)).toEqual(['stale-1', 'local-2']);
    expect(reloaded.settings.syncEnabled).toBe(false);
    expect(reloaded.syncPaused).toBe(true);
  });

  it('pauses sync and preserves local settings on sync write failure across reloads', async () => {
    mockState.syncStore[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS, language: 'zh' };
    mockState.syncStore[STORAGE_KEYS.PRESETS] = DEFAULT_PRESETS;

    const updatedSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      language: 'en',
      tooltipDuration: 4500,
    };

    mockState.setSyncError(new Error('MAX_WRITE_OPERATIONS_PER_MINUTE'));
    const saveRes = await saveSettings(updatedSettings);

    expect(saveRes).toEqual({ usedFallback: true });
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PAUSED]).toBe(true);

    const reloaded = await loadAppData();
    expect(reloaded.settings.language).toBe('en');
    expect(reloaded.settings.tooltipDuration).toBe(4500);
    expect(reloaded.settings.syncEnabled).toBe(false);
    expect(reloaded.syncPaused).toBe(true);

    // Changing another setting while paused should keep syncPaused active unless explicitly cleared
    mockState.setSyncError(null);
    await saveSettings({ ...reloaded.settings, tooltipEnabled: false });
    const afterOtherEdit = await loadAppData();
    expect(afterOtherEdit.settings.tooltipEnabled).toBe(false);
    expect(afterOtherEdit.syncPaused).toBe(true);
  });

  it('keeps local state intact when retry fails and resumes sync when retry succeeds', async () => {
    const localPresets: Preset[] = [
      {
        id: 'custom-1',
        title: 'Custom 1280',
        width: 1280,
        height: 800,
        target: 'viewport',
        icon: 'laptop',
        alignment: 'center',
      },
    ];
    const localSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      language: 'en',
    };

    mockState.setSyncError(new Error('QUOTA_BYTES_PER_ITEM quota exceeded'));
    await savePresets(localPresets);
    await saveSettings({ ...localSettings, syncEnabled: false });

    // Failed retry must not clear or overwrite local data
    const failedRetry = await retryCloudSync(localPresets, { ...localSettings, syncEnabled: false });
    expect(failedRetry).toEqual({ ok: false });
    expect(mockState.localStore[STORAGE_KEYS.PRESETS]).toEqual(localPresets);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PAUSED]).toBe(true);

    // Successful retry syncs both presets and settings and clears paused state
    mockState.setSyncError(null);
    const okRetry = await retryCloudSync(localPresets, { ...localSettings, syncEnabled: false });
    expect(okRetry).toEqual({ ok: true });
    expect(mockState.syncStore[STORAGE_KEYS.PRESETS]).toEqual(localPresets);
    expect((mockState.syncStore[STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(true);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(true);
    expect(mockState.localStore[STORAGE_KEYS.SYNC_PAUSED]).toBe(false);

    const reloaded = await loadAppData();
    expect(reloaded.syncPaused).toBe(false);
    expect(reloaded.settings.syncEnabled).toBe(true);
    expect(reloaded.presets).toHaveLength(1);
    expect(reloaded.presets[0].id).toBe('custom-1');
  });
});
