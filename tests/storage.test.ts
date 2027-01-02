import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import {
  buildExportBundle,
  parseImportedConfig,
  STORAGE_KEYS,
} from '../src/shared/storage';
import type { Preset, Settings } from '../src/shared/types';

type StorageChangeMap = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type OnChangedListener = (changes: StorageChangeMap, areaName: string) => void;

type StorageMock = {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
};

function installMockChrome(options: {
  local?: StorageMock;
  sync?: StorageMock;
}) {
  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = {
    storage: {
      local: options.local ?? { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      ...(options.sync ? { sync: options.sync } : {}),
    },
  };
}

const SYNC_QUOTA_BYTES_PER_ITEM = 8192;

function createMockChromeStorage(options?: {
  initialLocal?: Record<string, unknown>;
  initialSync?: Record<string, unknown>;
  syncQuotaBytesPerItem?: number;
  failSyncSet?: boolean;
}) {
  const localStore: Record<string, unknown> = structuredClone(options?.initialLocal ?? {});
  const syncStore: Record<string, unknown> = structuredClone(options?.initialSync ?? {});
  const listeners = new Set<OnChangedListener>();
  const quota = options?.syncQuotaBytesPerItem ?? SYNC_QUOTA_BYTES_PER_ITEM;
  let failSyncSet = options?.failSyncSet ?? false;

  const cloneVal = <T>(val: T): T => (val === undefined ? val : structuredClone(val));

  const readKeys = (
    store: Record<string, unknown>,
    keys?: string | string[] | Record<string, unknown> | null
  ): Record<string, unknown> => {
    if (keys === undefined || keys === null) {
      return cloneVal(store);
    }
    const result: Record<string, unknown> = {};
    if (typeof keys === 'string') {
      if (keys in store) result[keys] = cloneVal(store[keys]);
      return result;
    }
    if (Array.isArray(keys)) {
      for (const k of keys) {
        if (k in store) result[k] = cloneVal(store[k]);
      }
      return result;
    }
    for (const [k, defVal] of Object.entries(keys)) {
      result[k] = k in store ? cloneVal(store[k]) : defVal;
    }
    return result;
  };

  const emitChanges = (changes: StorageChangeMap, areaName: string) => {
    if (Object.keys(changes).length === 0) return;
    for (const listener of listeners) {
      listener(changes, areaName);
    }
  };

  const localArea = {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
      readKeys(localStore, keys)
    ),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: StorageChangeMap = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = cloneVal(localStore[k]);
        localStore[k] = cloneVal(v);
        changes[k] = { oldValue, newValue: cloneVal(v) };
      }
      emitChanges(changes, 'local');
    }),
  };

  const syncArea = {
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) =>
      readKeys(syncStore, keys)
    ),
    set: vi.fn(async (items: Record<string, unknown>) => {
      if (failSyncSet) {
        throw new Error('MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded');
      }
      for (const [k, v] of Object.entries(items)) {
        const byteSize = new TextEncoder().encode(k + JSON.stringify(v)).byteLength;
        if (byteSize > quota) {
          throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
        }
      }
      const changes: StorageChangeMap = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = cloneVal(syncStore[k]);
        syncStore[k] = cloneVal(v);
        changes[k] = { oldValue, newValue: cloneVal(v) };
      }
      emitChanges(changes, 'sync');
    }),
  };

  const mockChrome = {
    storage: {
      local: localArea,
      sync: syncArea,
      onChanged: {
        addListener: (fn: OnChangedListener) => listeners.add(fn),
        removeListener: (fn: OnChangedListener) => listeners.delete(fn),
      },
    },
  };

  return {
    mockChrome,
    localStore,
    syncStore,
    setFailSyncSet: (val: boolean) => {
      failSyncSet = val;
    },
  };
}

function makePresets(count: number): Preset[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `custom_preset_${idx + 1}`,
    title: `Custom Viewport Preset #${idx + 1}`,
    width: 1000 + idx * 10,
    height: 700 + idx * 5,
    target: idx % 2 === 0 ? 'viewport' : 'window',
    icon: 'desktop',
    alignment: 'center',
  }));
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

  it('canonicalizes imported preset shortcuts with reordered modifiers, aliases, and macOS glyphs', () => {
    const imported = JSON.stringify({
      presets: [
        { id: 'p1', title: 'Reordered', width: 1280, height: 720, shortcut: 'Shift+Alt+r' },
        { id: 'p2', title: 'Option Alias', width: 1440, height: 900, shortcut: 'Option+Shift+1' },
        { id: 'p3', title: 'Firefox Command', width: 1024, height: 768, shortcut: 'Command+Shift+2' },
        { id: 'p4', title: 'Firefox MacCtrl', width: 800, height: 600, shortcut: 'MacCtrl+Option+K' },
        { id: 'p5', title: 'macOS Glyph', width: 390, height: 844, shortcut: '⌥⇧Z' },
        { id: 'p6', title: 'Invalid Shift Only', width: 375, height: 667, shortcut: 'Shift+A' },
        { id: 'p7', title: 'Unknown Modifier', width: 360, height: 640, shortcut: 'Foo+R' },
      ],
    });

    const parsed = parseImportedConfig(imported);
    expect(parsed.presets.map((p) => p.shortcut)).toEqual([
      'Alt+Shift+R',
      'Alt+Shift+1',
      'Meta+Shift+2',
      'Ctrl+Alt+K',
      'Alt+Shift+Z',
      undefined,
      undefined,
    ]);
  });
});

describe('storage sync quota fallback', () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  const originalBrowser = (globalThis as Record<string, unknown>).browser;

  afterEach(() => {
    if (originalChrome === undefined) {
      delete (globalThis as Record<string, unknown>).chrome;
    } else {
      (globalThis as Record<string, unknown>).chrome = originalChrome;
    }
    if (originalBrowser === undefined) {
      delete (globalThis as Record<string, unknown>).browser;
    } else {
      (globalThis as Record<string, unknown>).browser = originalBrowser;
    }
    vi.resetModules();
  });

  async function loadStorageWithMock(options?: Parameters<typeof createMockChromeStorage>[0]) {
    const mock = createMockChromeStorage(options);
    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();
    const storage = await import('../src/shared/storage');
    return { ...mock, storage };
  }

  it('disables sync and preserves all 68 presets across loadAppData and subsequent saves on 8,192-byte quota error', async () => {
    const initialSyncedPresets = makePresets(8);
    const { storage, localStore, syncStore } = await loadStorageWithMock({
      initialLocal: {
        framesize_sync_enabled: true,
        framesize_presets: initialSyncedPresets,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'top-left' },
      },
      initialSync: {
        framesize_presets: initialSyncedPresets,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'top-left' },
      },
    });

    const largePresetList = makePresets(68);
    expect(
      new TextEncoder().encode('framesize_presets' + JSON.stringify(largePresetList)).byteLength
    ).toBeGreaterThan(SYNC_QUOTA_BYTES_PER_ITEM);

    const saveRes = await storage.savePresets(largePresetList);
    expect(saveRes).toEqual({ usedFallback: true });

    // Sync preference and local settings.syncEnabled are disabled
    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((localStore[storage.STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect((localStore[storage.STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-left');

    // All 68 presets remain in storage.local; existing sync data is not deleted
    expect(localStore[storage.STORAGE_KEYS.PRESETS]).toHaveLength(68);
    expect(syncStore[storage.STORAGE_KEYS.PRESETS]).toHaveLength(8);

    // Reloading via loadAppData returns all 68 local presets with syncEnabled = false
    const loaded = await storage.loadAppData();
    expect(loaded.presets).toHaveLength(68);
    expect(loaded.presets[67].id).toBe('custom_preset_68');
    expect(loaded.settings.syncEnabled).toBe(false);
    expect(loaded.settings.tooltipPosition).toBe('top-left');

    // A subsequent save continues in local-only mode and preserves all presets
    const nextPresets = [...loaded.presets, ...makePresets(1).map((p) => ({ ...p, id: 'custom_preset_69' }))];
    const nextRes = await storage.savePresets(nextPresets);
    expect(nextRes).toEqual({ usedFallback: false });

    const reloaded = await storage.loadAppData();
    expect(reloaded.presets).toHaveLength(69);
    expect(reloaded.settings.syncEnabled).toBe(false);
  });

  it('reloads updated local presets when storage.onChanged fires after a fallback write', async () => {
    const initialSyncedPresets = makePresets(8);
    const { storage, mockChrome } = await loadStorageWithMock({
      initialLocal: {
        framesize_sync_enabled: true,
        framesize_presets: initialSyncedPresets,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true },
      },
      initialSync: {
        framesize_presets: initialSyncedPresets,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true },
      },
    });

    // Simulate content/index.ts storage.onChanged listener
    let contentPresets: Preset[] = [];
    let contentSettings: Settings = { ...DEFAULT_SETTINGS };
    const pendingRefreshes: Array<Promise<void>> = [];

    mockChrome.storage.onChanged.addListener((changes) => {
      if (changes[storage.STORAGE_KEYS.SETTINGS] || changes[storage.STORAGE_KEYS.PRESETS]) {
        const p = storage.loadAppData().then((data) => {
          contentPresets = data.presets;
          contentSettings = data.settings;
        });
        pendingRefreshes.push(p);
      }
    });

    const largePresetList = makePresets(68);
    const res = await storage.savePresets(largePresetList);
    expect(res.usedFallback).toBe(true);

    await Promise.all(pendingRefreshes);
    expect(contentPresets).toHaveLength(68);
    expect(contentSettings.syncEnabled).toBe(false);
  });

  it('disables sync locally when saveSettings fails to write to storage.sync', async () => {
    const { storage, localStore, syncStore } = await loadStorageWithMock({
      initialLocal: {
        framesize_sync_enabled: true,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true },
      },
      initialSync: {
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'bottom-right' },
      },
      failSyncSet: true,
    });

    const updatedSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      tooltipPosition: 'top-right',
      closePopupOnResize: false,
    };

    const res = await storage.saveSettings(updatedSettings);
    expect(res).toEqual({ usedFallback: true });
    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((localStore[storage.STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect((localStore[storage.STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-right');
    // Existing synced data is untouched
    expect((syncStore[storage.STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('bottom-right');

    const loaded = await storage.loadAppData();
    expect(loaded.settings.syncEnabled).toBe(false);
    expect(loaded.settings.tooltipPosition).toBe('top-right');
    expect(loaded.settings.closePopupOnResize).toBe(false);
  });

  it('allows re-enabling sync after trimming presets below the 8,192-byte limit and reverts if still over quota', async () => {
    const largePresetList = makePresets(68);
    const { storage, localStore, syncStore } = await loadStorageWithMock({
      initialLocal: {
        framesize_sync_enabled: false,
        framesize_presets: largePresetList,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
      initialSync: {
        framesize_presets: makePresets(8),
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true },
      },
    });

    // Attempt to re-enable sync while still over quota
    const settingsRes1 = await storage.saveSettings({ ...DEFAULT_SETTINGS, syncEnabled: true });
    expect(settingsRes1.usedFallback).toBe(false);
    const presetsRes1 = await storage.savePresets(largePresetList);
    expect(presetsRes1.usedFallback).toBe(true);
    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((await storage.loadAppData()).presets).toHaveLength(68);

    // Trim presets below quota and re-enable sync
    const trimmed = makePresets(10);
    const settingsRes2 = await storage.saveSettings({ ...DEFAULT_SETTINGS, syncEnabled: true });
    expect(settingsRes2.usedFallback).toBe(false);
    const presetsRes2 = await storage.savePresets(trimmed);
    expect(presetsRes2.usedFallback).toBe(false);

    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(true);
    expect(syncStore[storage.STORAGE_KEYS.PRESETS]).toHaveLength(10);
    const loaded = await storage.loadAppData();
    expect(loaded.settings.syncEnabled).toBe(true);
    expect(loaded.presets).toHaveLength(10);
  });

  it('enableCloudSync atomically avoids partial sync writes when presets exceed quota', async () => {
    const largePresetList = makePresets(68);
    const { storage, localStore, syncStore } = await loadStorageWithMock({
      initialLocal: {
        framesize_sync_enabled: false,
        framesize_presets: largePresetList,
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: false, tooltipPosition: 'top-left' },
      },
      initialSync: {
        framesize_presets: makePresets(8),
        framesize_settings: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'bottom-right' },
      },
    });

    const failRes = await storage.enableCloudSync(largePresetList, {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      tooltipPosition: 'top-left',
    });
    expect(failRes.usedFallback).toBe(true);
    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(false);
    // Existing cloud settings remain untouched (no half-write)
    expect((syncStore[storage.STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('bottom-right');

    const trimmed = makePresets(10);
    const okRes = await storage.enableCloudSync(trimmed, {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      tooltipPosition: 'top-left',
    });
    expect(okRes.usedFallback).toBe(false);
    expect(localStore[storage.STORAGE_KEYS.SYNC_PREF]).toBe(true);
    expect((syncStore[storage.STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-left');
    expect(syncStore[storage.STORAGE_KEYS.PRESETS]).toHaveLength(10);
  });
});

describe('storage read optimization', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('performs a single local.get call in local mode', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [{ id: 'p1', title: 'HD', width: 1280, height: 720, target: 'viewport', icon: 'desktop', alignment: 'center' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false, tooltipDuration: 3000 },
    });
    installMockChrome({ local: { get: localGet, set: vi.fn() } });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const data = await loadAppData();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([
      STORAGE_KEYS.SYNC_PREF,
      STORAGE_KEYS.PRESETS,
      STORAGE_KEYS.SETTINGS,
    ]);
    expect(data.presets).toHaveLength(1);
    expect(data.presets[0].id).toBe('p1');
    expect(data.settings.syncEnabled).toBe(false);
    expect(data.settings.tooltipDuration).toBe(3000);
  });

  it('issues local.get and sync.get in parallel in sync mode with field-level fallback', async () => {
    let resolveLocal!: (v: Record<string, unknown>) => void;
    let resolveSync!: (v: Record<string, unknown>) => void;
    const localGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveLocal = resolve;
        })
    );
    const syncGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveSync = resolve;
        })
    );
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const pending = loadAppData();

    // Both local.get and sync.get must be dispatched before either resolves (parallel round-trip)
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);

    resolveLocal({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.PRESETS]: [{ id: 'local-p', title: 'Local', width: 800, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipDuration: 1500 },
    });
    // Sync has settings but is missing presets -> should fall back to local presets while keeping sync settings
    resolveSync({
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipDuration: 4200 },
    });

    const data = await pending;
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(data.presets[0].id).toBe('local-p');
    expect(data.settings.tooltipDuration).toBe(4200);
    expect(data.settings.syncEnabled).toBe(true);
  });

  it('falls back to local data in loadSettings when sync.get rejects while KEY_SYNC_PREF is true', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipPosition: 'top-left' },
    });
    const syncGet = vi.fn().mockRejectedValue(new Error('sync unavailable'));
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadSettings } = await import('../src/shared/storage');
    const settings = await loadSettings();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(settings.tooltipPosition).toBe('top-left');
    expect(settings.syncEnabled).toBe(true);
  });

  it('falls back to local data when sync.get rejects', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.PRESETS]: [{ id: 'fallback-p', title: 'Fallback', width: 1024, height: 768, target: 'window', icon: 'laptop', alignment: 'keep' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: false },
    });
    const syncGet = vi.fn().mockRejectedValue(new Error('sync unavailable'));
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const data = await loadAppData();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(data.presets[0].id).toBe('fallback-p');
    expect(data.settings.autoZoomOversized).toBe(false);
    expect(data.settings.syncEnabled).toBe(true);
  });

  it('loadSettings reads only settings keys and skips preset reads', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: false },
    });
    const syncGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: true, tooltipDuration: 2500 },
    });
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadSettings } = await import('../src/shared/storage');
    const settings = await loadSettings();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([STORAGE_KEYS.SYNC_PREF, STORAGE_KEYS.SETTINGS]);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledWith([STORAGE_KEYS.SETTINGS]);
    expect(settings.autoZoomOversized).toBe(true);
    expect(settings.tooltipDuration).toBe(2500);
    expect(settings.syncEnabled).toBe(true);
  });
});

describe('serialized read-modify-write and error handling', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('serializes concurrent mutatePresets calls in-process without lost updates', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: [
          { id: 'p1', title: 'Initial', width: 1280, height: 720, target: 'viewport', icon: 'desktop', alignment: 'center' },
        ],
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
    });
    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { mutatePresets, loadAppData } = await import('../src/shared/storage');
    const [r1, r2] = await Promise.all([
      mutatePresets((current) => [
        ...current,
        { id: 'p2', title: 'First', width: 1024, height: 768, target: 'viewport', icon: 'tablet', alignment: 'center' },
      ]),
      mutatePresets((current) => [
        ...current,
        { id: 'p3', title: 'Second', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
      ]),
    ]);

    expect(r1.presets.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(r2.presets.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    const reloaded = await loadAppData();
    expect(reloaded.presets.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('mutateSettings reads only settings keys via loadSettings and skips presets', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: false,
          tooltipPosition: 'top-left',
        },
      },
    });
    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { mutateSettings, loadSettings } = await import('../src/shared/storage');
    const res = await mutateSettings((current) => ({ ...current, autoZoomOversized: false }));

    expect(mock.mockChrome.storage.local.get).toHaveBeenCalledWith([
      STORAGE_KEYS.SYNC_PREF,
      STORAGE_KEYS.SETTINGS,
    ]);
    expect(res.usedFallback).toBe(false);
    expect(res.settings.tooltipPosition).toBe('top-left');
    expect(res.settings.autoZoomOversized).toBe(false);
    const reloaded = await loadSettings();
    expect(reloaded.autoZoomOversized).toBe(false);
  });

  it('replaceAppData writes presets and settings in a single local.set call', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
    });
    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { replaceAppData } = await import('../src/shared/storage');
    const nextPresets: Preset[] = [
      { id: 'imp-1', title: 'Imported', width: 1366, height: 768, target: 'viewport', icon: 'laptop', alignment: 'center' },
    ];
    const nextSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: false, language: 'zh' };

    const res = await replaceAppData(nextPresets, nextSettings);
    expect(res.usedFallback).toBe(false);
    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledTimes(1);
    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledWith({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.SETTINGS]: nextSettings,
      [STORAGE_KEYS.PRESETS]: nextPresets,
    });
  });

  it('replaceAppData writes sync.set before local SYNC_PREF: true and falls back directly to false on sync failure', async () => {
    const callOrder: string[] = [];
    const seenSyncPrefs: unknown[] = [];
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: makePresets(2),
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'bottom-right' },
      },
    });
    mock.mockChrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && STORAGE_KEYS.SYNC_PREF in changes) {
        seenSyncPrefs.push(changes[STORAGE_KEYS.SYNC_PREF]?.newValue);
      }
    });

    const origLocalSet = mock.mockChrome.storage.local.set;
    const origSyncSet = mock.mockChrome.storage.sync.set;
    mock.mockChrome.storage.local.set = vi.fn(async (items: Record<string, unknown>) => {
      callOrder.push('local.set');
      return origLocalSet(items);
    });
    mock.mockChrome.storage.sync.set = vi.fn(async (items: Record<string, unknown>) => {
      callOrder.push('sync.set');
      return origSyncSet(items);
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { replaceAppData } = await import('../src/shared/storage');

    // 1. Over-quota presets with syncEnabled: true -> sync.set fails, local written once with syncEnabled: false, never emits SYNC_PREF: true
    const largePresets = makePresets(68);
    const syncedSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'top-left' };
    const failRes = await replaceAppData(largePresets, syncedSettings);

    expect(failRes.usedFallback).toBe(true);
    expect(failRes.settings?.syncEnabled).toBe(false);
    expect(callOrder).toEqual(['sync.set', 'local.set']);
    expect(seenSyncPrefs).toEqual([false]);
    expect(mock.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect(mock.localStore[STORAGE_KEYS.PRESETS]).toHaveLength(68);
    // Existing cloud data untouched
    expect(mock.syncStore[STORAGE_KEYS.PRESETS]).toHaveLength(2);

    // 2. Under-quota presets with syncEnabled: true -> sync.set succeeds before local.set enables SYNC_PREF: true
    callOrder.length = 0;
    seenSyncPrefs.length = 0;
    const smallPresets = makePresets(4);
    const okRes = await replaceAppData(smallPresets, syncedSettings);

    expect(okRes.usedFallback).toBe(false);
    expect(okRes.settings?.syncEnabled).toBe(true);
    expect(callOrder).toEqual(['sync.set', 'local.set']);
    expect(seenSyncPrefs).toEqual([true]);
    expect(mock.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(true);
    expect(mock.syncStore[STORAGE_KEYS.PRESETS]).toHaveLength(4);
  });

  it('propagates local.set rejections in savePresets, saveSettings, enableCloudSync, and replaceAppData', async () => {
    const localSet = vi.fn().mockRejectedValue(new Error('QUOTA_BYTES exceeded'));
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
      [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS,
    });
    const syncSet = vi.fn().mockResolvedValue(undefined);
    installMockChrome({
      local: { get: localGet, set: localSet },
      sync: { get: vi.fn().mockResolvedValue({}), set: syncSet },
    });

    vi.resetModules();
    const { savePresets, saveSettings, enableCloudSync, replaceAppData } = await import(
      '../src/shared/storage'
    );

    await expect(savePresets(DEFAULT_PRESETS)).rejects.toThrow('QUOTA_BYTES exceeded');
    await expect(saveSettings(DEFAULT_SETTINGS)).rejects.toThrow('QUOTA_BYTES exceeded');
    await expect(enableCloudSync(DEFAULT_PRESETS, DEFAULT_SETTINGS)).rejects.toThrow(
      'QUOTA_BYTES exceeded'
    );
    await expect(replaceAppData(DEFAULT_PRESETS, DEFAULT_SETTINGS)).rejects.toThrow(
      'QUOTA_BYTES exceeded'
    );
  });

  it('catches disableSyncLocal errors inside sync fallback paths without losing usedFallback', async () => {
    let localSetCalls = 0;
    const localSet = vi.fn().mockImplementation(async () => {
      localSetCalls += 1;
      if (localSetCalls >= 2) {
        throw new Error('local fallback write error');
      }
    });
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true },
    });
    const syncSet = vi.fn().mockRejectedValue(new Error('QUOTA_BYTES_PER_ITEM'));
    installMockChrome({
      local: { get: localGet, set: localSet },
      sync: { get: vi.fn().mockResolvedValue({}), set: syncSet },
    });

    vi.resetModules();
    const { savePresets } = await import('../src/shared/storage');
    const res = await savePresets(DEFAULT_PRESETS);

    expect(res).toEqual({ usedFallback: true });
    expect(syncSet).toHaveBeenCalledTimes(1);
    expect(localSet).toHaveBeenCalledTimes(2);
  });

  it('enableCloudSyncLatest syncs fresh presets from storage rather than stale caller state', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: [
          { id: 'p1', title: 'Base', width: 1280, height: 720, target: 'viewport', icon: 'desktop', alignment: 'center' },
          { id: 'popup-new', title: 'Popup Preset', width: 900, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' },
        ],
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
    });
    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { enableCloudSyncLatest } = await import('../src/shared/storage');
    const res = await enableCloudSyncLatest();

    expect(res.usedFallback).toBe(false);
    expect(res.settings.syncEnabled).toBe(true);
    expect(res.presets.map((p) => p.id)).toEqual(['p1', 'popup-new']);
    expect((mock.syncStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'p1',
      'popup-new',
    ]);
  });

  it('disableCloudSync atomically snapshots authoritative cloud presets and settings into storage.local in one write', async () => {
    const staleLocalPresets = makePresets(2);
    const cloudPresets: Preset[] = [
      { id: 'cloud-1', title: 'Cloud Wide', width: 1920, height: 1080, target: 'viewport', icon: 'desktop', alignment: 'center' },
      { id: 'cloud-2', title: 'Cloud Mobile', width: 390, height: 844, target: 'viewport', icon: 'mobile', alignment: 'center' },
      { id: 'cloud-3', title: 'Cloud Tablet', width: 768, height: 1024, target: 'window', icon: 'tablet', alignment: 'keep' },
    ];
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: staleLocalPresets,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'bottom-right',
          language: 'en',
        },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: cloudPresets,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'top-left',
          language: 'zh',
          tooltipDuration: 4200,
        },
      },
    });
    const observedBatches: StorageChangeMap[] = [];
    mock.mockChrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        observedBatches.push(changes);
      }
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { disableCloudSync, loadAppData } = await import('../src/shared/storage');
    const res = await disableCloudSync();

    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledTimes(1);
    expect(observedBatches).toHaveLength(1);
    expect(observedBatches[0][STORAGE_KEYS.SYNC_PREF]?.newValue).toBe(false);
    expect((observedBatches[0][STORAGE_KEYS.PRESETS]?.newValue as Preset[]).map((p) => p.id)).toEqual([
      'cloud-1',
      'cloud-2',
      'cloud-3',
    ]);
    expect((observedBatches[0][STORAGE_KEYS.SETTINGS]?.newValue as Settings).tooltipPosition).toBe('top-left');
    expect((observedBatches[0][STORAGE_KEYS.SETTINGS]?.newValue as Settings).syncEnabled).toBe(false);

    expect(res.presets.map((p) => p.id)).toEqual(['cloud-1', 'cloud-2', 'cloud-3']);
    expect(res.settings.syncEnabled).toBe(false);
    expect(res.settings.tooltipPosition).toBe('top-left');
    expect(res.settings.language).toBe('zh');
    expect(res.settings.tooltipDuration).toBe(4200);

    const reloaded = await loadAppData();
    expect(reloaded.presets.map((p) => p.id)).toEqual(['cloud-1', 'cloud-2', 'cloud-3']);
    expect(reloaded.settings.syncEnabled).toBe(false);
    expect(reloaded.settings.tooltipPosition).toBe('top-left');
    expect(reloaded.settings.language).toBe('zh');
  });

  it('disableCloudSync falls back gracefully to local values when sync.get rejects or cloud keys are absent', async () => {
    const localPresets = makePresets(2);
    const localSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      tooltipPosition: 'bottom-left',
    };
    const localSet = vi.fn().mockResolvedValue(undefined);
    installMockChrome({
      local: {
        get: vi.fn().mockResolvedValue({
          [STORAGE_KEYS.SYNC_PREF]: true,
          [STORAGE_KEYS.PRESETS]: localPresets,
          [STORAGE_KEYS.SETTINGS]: localSettings,
        }),
        set: localSet,
      },
      sync: {
        get: vi.fn().mockRejectedValue(new Error('sync read unavailable')),
        set: vi.fn().mockResolvedValue(undefined),
      },
    });

    vi.resetModules();
    const { disableCloudSync } = await import('../src/shared/storage');
    const res = await disableCloudSync();

    expect(localSet).toHaveBeenCalledTimes(1);
    expect(localSet).toHaveBeenCalledWith({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.SETTINGS]: { ...localSettings, syncEnabled: false },
      [STORAGE_KEYS.PRESETS]: localPresets,
    });
    expect(res.presets.map((p) => p.id)).toEqual(['custom_preset_1', 'custom_preset_2']);
    expect(res.settings.syncEnabled).toBe(false);
    expect(res.settings.tooltipPosition).toBe('bottom-left');
  });

  it('savePresets quota fallback preserves caller presets and copies authoritative cloud settings on a secondary device', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: makePresets(2),
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'bottom-right',
          language: 'en',
          closePopupOnResize: false,
        },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: makePresets(5),
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'top-right',
          language: 'zh',
          closePopupOnResize: true,
        },
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { savePresets, loadAppData } = await import('../src/shared/storage');
    const largePresets = makePresets(68);
    const res = await savePresets(largePresets);

    expect(res).toEqual({ usedFallback: true });
    expect(mock.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((mock.localStore[STORAGE_KEYS.PRESETS] as Preset[])).toHaveLength(68);
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-right');
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).language).toBe('zh');
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).closePopupOnResize).toBe(true);
    // Cloud store remains untouched
    expect((mock.syncStore[STORAGE_KEYS.PRESETS] as Preset[])).toHaveLength(5);

    const loaded = await loadAppData();
    expect(loaded.presets).toHaveLength(68);
    expect(loaded.settings.tooltipPosition).toBe('top-right');
    expect(loaded.settings.language).toBe('zh');
    expect(loaded.settings.syncEnabled).toBe(false);
  });

  it('saveSettings fallback preserves caller settings and copies authoritative cloud presets on a secondary device', async () => {
    const cloudPresets: Preset[] = [
      { id: 'sync-a', title: 'Sync A', width: 1440, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' },
      { id: 'sync-b', title: 'Sync B', width: 1280, height: 800, target: 'window', icon: 'laptop', alignment: 'keep' },
    ];
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: makePresets(1),
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'bottom-right',
        },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: cloudPresets,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: true,
          tooltipPosition: 'bottom-right',
        },
      },
      failSyncSet: true,
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { saveSettings, loadAppData } = await import('../src/shared/storage');
    const updatedSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      tooltipPosition: 'top-left',
      tooltipDuration: 3500,
    };
    const res = await saveSettings(updatedSettings);

    expect(res).toEqual({ usedFallback: true });
    expect(mock.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-left');
    expect((mock.localStore[STORAGE_KEYS.SETTINGS] as Settings).tooltipDuration).toBe(3500);
    expect((mock.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'sync-a',
      'sync-b',
    ]);

    const loaded = await loadAppData();
    expect(loaded.presets.map((p) => p.id)).toEqual(['sync-a', 'sync-b']);
    expect(loaded.settings.syncEnabled).toBe(false);
    expect(loaded.settings.tooltipPosition).toBe('top-left');
  });

  it('enableCloudSyncLatest recovers after quota fallback when presets are trimmed locally without resurrecting deleted cloud presets', async () => {
    const largeCloudPresets = makePresets(40).map((p, idx) => ({
      ...p,
      id: `cloud_preset_${idx + 1}`,
    }));
    const trimmedLocalPresets = largeCloudPresets.slice(0, 10);

    expect(
      new TextEncoder().encode(STORAGE_KEYS.PRESETS + JSON.stringify(trimmedLocalPresets)).byteLength
    ).toBeLessThan(SYNC_QUOTA_BYTES_PER_ITEM);

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: trimmedLocalPresets,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false, tooltipPosition: 'top-left' },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: largeCloudPresets,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'bottom-right' },
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { enableCloudSyncLatest, loadAppData } = await import('../src/shared/storage');
    const res = await enableCloudSyncLatest();

    expect(res.usedFallback).toBe(false);
    expect(res.settings.syncEnabled).toBe(true);
    expect(res.presets.map((p) => p.id)).toEqual(trimmedLocalPresets.map((p) => p.id));
    expect((mock.syncStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(
      trimmedLocalPresets.map((p) => p.id)
    );
    expect((mock.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(
      trimmedLocalPresets.map((p) => p.id)
    );
    expect(mock.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(true);

    const loaded = await loadAppData();
    expect(loaded.presets.map((p) => p.id)).toEqual(trimmedLocalPresets.map((p) => p.id));
    expect(loaded.settings.syncEnabled).toBe(true);
  });

  it('enableCloudSync failure branch performs zero storage reads and does not write KEY_PRESETS or emit PRESETS onChanged', async () => {
    const cloudPresets: Preset[] = [
      { id: 'cloud-only', title: 'Cloud Only', width: 1920, height: 1080, target: 'viewport', icon: 'desktop', alignment: 'center' },
    ];
    const callerPresets = makePresets(68);
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        // Intentionally omit KEY_PRESETS to verify DEFAULT_PRESETS and cloud presets are not written on failure
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'top-left' },
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: cloudPresets,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipPosition: 'bottom-right' },
      },
    });
    const observedLocalChanges: StorageChangeMap[] = [];
    mock.mockChrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        observedLocalChanges.push(changes);
      }
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { enableCloudSync } = await import('../src/shared/storage');
    const res = await enableCloudSync(callerPresets, {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      tooltipPosition: 'top-left',
    });

    expect(res).toEqual({ usedFallback: true });
    expect(mock.mockChrome.storage.local.get).not.toHaveBeenCalled();
    expect(mock.mockChrome.storage.sync.get).not.toHaveBeenCalled();
    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledTimes(1);
    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledWith({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.SETTINGS]: {
        ...DEFAULT_SETTINGS,
        syncEnabled: false,
        tooltipPosition: 'top-left',
      },
    });
    expect(mock.localStore[STORAGE_KEYS.PRESETS]).toBeUndefined();
    expect(observedLocalChanges).toHaveLength(1);
    expect(STORAGE_KEYS.PRESETS in observedLocalChanges[0]).toBe(false);
    // Cloud storage remains completely untouched
    expect((mock.syncStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['cloud-only']);
  });

  it('mutateSettings in pure local mode avoids redundant isSyncEnabledLocal reads', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: false,
          tooltipPosition: 'bottom-right',
        },
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const { mutateSettings } = await import('../src/shared/storage');
    const res = await mutateSettings((current) => ({ ...current, tooltipPosition: 'top-right' }));

    expect(res.usedFallback).toBe(false);
    expect(res.settings.syncEnabled).toBe(false);
    expect(res.settings.tooltipPosition).toBe('top-right');
    // Only 1 local.get from loadSettings() and 1 local.set — no extra isSyncEnabledLocal() call
    expect(mock.mockChrome.storage.local.get).toHaveBeenCalledTimes(1);
    expect(mock.mockChrome.storage.local.set).toHaveBeenCalledTimes(1);
  });
});
