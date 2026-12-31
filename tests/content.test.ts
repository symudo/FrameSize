import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import {
  sanitizePreset,
  sanitizePresets,
  sanitizeSettings,
  STORAGE_KEYS,
} from '../src/shared/storage';
import type { Preset, Settings } from '../src/shared/types';

type StorageChangeMap = Record<string, chrome.storage.StorageChange>;
type OnChangedListener = (changes: StorageChangeMap, areaName: string) => void;

function makePresets(count: number): Preset[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `preset_${idx + 1}`,
    title: `Preset #${idx + 1}`,
    width: 1000 + idx * 20,
    height: 700 + idx * 10,
    target: idx % 2 === 0 ? 'viewport' : 'window',
    icon: 'desktop',
    alignment: 'center',
    shortcut: idx === 0 ? 'Alt+Shift+1' : undefined,
  }));
}

function createMockChromeStorage(options?: {
  initialLocal?: Record<string, unknown>;
  initialSync?: Record<string, unknown>;
  hasSync?: boolean;
  failSyncSet?: boolean;
}) {
  const localStore: Record<string, unknown> = structuredClone(options?.initialLocal ?? {});
  const syncStore: Record<string, unknown> = structuredClone(options?.initialSync ?? {});
  const listeners = new Set<OnChangedListener>();
  const hasSync = options?.hasSync ?? true;
  let failSyncSet = options?.failSyncSet ?? false;

  const cloneVal = <T>(val: T): T => (val === undefined ? val : structuredClone(val));

  const readKeys = (
    store: Record<string, unknown>,
    keys?: string | string[] | Record<string, unknown> | null
  ): Record<string, unknown> => {
    if (keys === undefined || keys === null) return cloneVal(store);
    const out: Record<string, unknown> = {};
    if (typeof keys === 'string') {
      if (keys in store) out[keys] = cloneVal(store[keys]);
      return out;
    }
    if (Array.isArray(keys)) {
      for (const k of keys) {
        if (k in store) out[k] = cloneVal(store[k]);
      }
      return out;
    }
    for (const [k, defVal] of Object.entries(keys)) {
      out[k] = k in store ? cloneVal(store[k]) : defVal;
    }
    return out;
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
        throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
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

  const sendMessage = vi.fn().mockResolvedValue(undefined);

  const mockChrome = {
    storage: {
      local: localArea,
      ...(hasSync ? { sync: syncArea } : {}),
      onChanged: {
        addListener: (fn: OnChangedListener) => listeners.add(fn),
        removeListener: (fn: OnChangedListener) => listeners.delete(fn),
      },
    },
    runtime: {
      sendMessage,
      onMessage: {
        addListener: vi.fn(),
      },
    },
  };

  return {
    mockChrome,
    localArea,
    syncArea,
    localStore,
    syncStore,
    emitChanges,
    sendMessage,
    setFailSyncSet: (val: boolean) => {
      failSyncSet = val;
    },
  };
}

describe('content script storage delta consumption and multi-tab scaling', () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  const originalBrowser = (globalThis as Record<string, unknown>).browser;
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalDocument = (globalThis as Record<string, unknown>).document;
  const originalHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

  afterEach(() => {
    const g = globalThis as Record<string, unknown>;
    if (originalChrome === undefined) delete g.chrome;
    else g.chrome = originalChrome;
    if (originalBrowser === undefined) delete g.browser;
    else g.browser = originalBrowser;
    if (originalWindow === undefined) delete g.window;
    else g.window = originalWindow;
    if (originalDocument === undefined) delete g.document;
    else g.document = originalDocument;
    if (originalHTMLElement === undefined) delete g.HTMLElement;
    else g.HTMLElement = originalHTMLElement;
    vi.resetModules();
  });

  it('consumes deltas across T=30 tabs with 0 content-script storage.get calls and exact sanitizePreset counts', async () => {
    const T = 30;
    const P = 12;
    const initialPresets = makePresets(P);
    const initialSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true };

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const storage = await import('../src/shared/storage');
    const { createContentStorageChangeHandler } = await import('../src/content/index');

    const sanitizePresetSpy = vi.fn((item: unknown) => sanitizePreset(item));
    const sanitizeSettingsSpy = vi.fn((raw: unknown) => sanitizeSettings(raw));
    const refreshSpies: Array<ReturnType<typeof vi.fn>> = [];

    const tabs = Array.from({ length: T }, () => {
      let tabSettings: Settings = structuredClone(initialSettings);
      let tabPresets: Preset[] = structuredClone(initialPresets);
      const refreshSpy = vi.fn(async () => {
        const data = await storage.loadAppData();
        tabSettings = data.settings;
        tabPresets = data.presets;
      });
      refreshSpies.push(refreshSpy);

      const handler = createContentStorageChangeHandler({
        getSettings: () => tabSettings,
        setSettings: (next) => {
          tabSettings = next;
        },
        setPresets: (next) => {
          tabPresets = next;
        },
        refreshState: refreshSpy,
        hasSyncStorage: () => Boolean(mock.mockChrome.storage.sync),
        sanitizePresetsFn: (raw) => sanitizePresets(raw, sanitizePresetSpy),
        sanitizeSettingsFn: sanitizeSettingsSpy,
      });

      mock.mockChrome.storage.onChanged.addListener(handler);

      return {
        getSettings: () => tabSettings,
        getPresets: () => tabPresets,
      };
    });

    // 1. savePresets (sync enabled): dual-area write emits 'local' then 'sync'
    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();
    sanitizePresetSpy.mockClear();
    sanitizeSettingsSpy.mockClear();

    const editedPresets = makePresets(P);
    editedPresets[0] = { ...editedPresets[0], title: 'Updated Preset 1', width: 1440 };
    await storage.savePresets(editedPresets);

    // savePresets itself reads KEY_SYNC_PREF once (string key); content scripts make 0 get calls
    const contentLocalGetsOnPresets = mock.localArea.get.mock.calls.filter((c) => Array.isArray(c[0])).length;
    expect(contentLocalGetsOnPresets).toBe(0);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(sanitizePresetSpy).toHaveBeenCalledTimes(T * P); // 30 * 12 = 360
    expect(sanitizeSettingsSpy).toHaveBeenCalledTimes(0);
    for (const spy of refreshSpies) expect(spy).not.toHaveBeenCalled();
    for (const tab of tabs) {
      expect(tab.getPresets()[0].title).toBe('Updated Preset 1');
      expect(tab.getPresets()[0].width).toBe(1440);
    }

    // 2. saveSettings (sync enabled): dual-area write emits 'local' then 'sync'
    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();
    sanitizePresetSpy.mockClear();
    sanitizeSettingsSpy.mockClear();

    await storage.saveSettings({ ...initialSettings, tooltipDuration: 4500, tooltipPosition: 'top-left' });

    expect(mock.localArea.get).toHaveBeenCalledTimes(0);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(sanitizePresetSpy).toHaveBeenCalledTimes(0);
    expect(sanitizeSettingsSpy).toHaveBeenCalledTimes(T);
    for (const spy of refreshSpies) expect(spy).not.toHaveBeenCalled();
    for (const tab of tabs) {
      expect(tab.getSettings().tooltipDuration).toBe(4500);
      expect(tab.getSettings().tooltipPosition).toBe('top-left');
      expect(tab.getSettings().syncEnabled).toBe(true);
    }

    // 3. loadAppData & loadSettings with sync disabled: 1 local.get, 0 sync.get
    mock.localStore[STORAGE_KEYS.SYNC_PREF] = false;
    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();

    const loadedApp = await storage.loadAppData();
    expect(mock.localArea.get).toHaveBeenCalledTimes(1);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(loadedApp.settings.syncEnabled).toBe(false);

    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();

    const loadedSettings = await storage.loadSettings();
    expect(mock.localArea.get).toHaveBeenCalledTimes(1);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(loadedSettings.syncEnabled).toBe(false);
  });

  it('handles sync toggles, quota fallback, cross-device sync, and missing newValue fallbacks', async () => {
    const initialPresets = makePresets(4);
    const initialSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true };

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const storage = await import('../src/shared/storage');
    const { createContentStorageChangeHandler } = await import('../src/content/index');

    let tabSettings: Settings = structuredClone(initialSettings);
    let tabPresets: Preset[] = structuredClone(initialPresets);
    const pendingRefreshes: Promise<void>[] = [];
    const refreshSpy = vi.fn(() => {
      const p = storage.loadAppData().then((data) => {
        tabSettings = data.settings;
        tabPresets = data.presets;
      });
      pendingRefreshes.push(p);
      return p;
    });

    const handler = createContentStorageChangeHandler({
      getSettings: () => tabSettings,
      setSettings: (next) => {
        tabSettings = next;
      },
      setPresets: (next) => {
        tabPresets = next;
      },
      refreshState: refreshSpy,
      hasSyncStorage: () => Boolean(mock.mockChrome.storage.sync),
    });
    mock.mockChrome.storage.onChanged.addListener(handler);

    // Cross-device sync event updates open tab when syncEnabled is true
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: {
          oldValue: initialPresets,
          newValue: [{ id: 'remote-1', title: 'Remote', width: 1600, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' }],
        },
      },
      'sync'
    );
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(tabPresets).toHaveLength(1);
    expect(tabPresets[0].id).toBe('remote-1');

    // Missing/removed newValue in authoritative area falls back to DEFAULT_PRESETS / DEFAULT_SETTINGS
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: tabPresets, newValue: undefined },
        [STORAGE_KEYS.SETTINGS]: { oldValue: tabSettings, newValue: undefined },
      },
      'sync'
    );
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(tabPresets).toHaveLength(DEFAULT_PRESETS.length);
    expect(tabSettings.tooltipDuration).toBe(DEFAULT_SETTINGS.tooltipDuration);
    expect(tabSettings.syncEnabled).toBe(true);

    // Quota fallback on savePresets: triggers KEY_SYNC_PREF true -> false and one refreshState()
    mock.setFailSyncSet(true);
    const largeList = makePresets(15);
    const fallbackRes = await storage.savePresets(largeList);
    expect(fallbackRes.usedFallback).toBe(true);
    await Promise.all(pendingRefreshes.splice(0));

    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(tabSettings.syncEnabled).toBe(false);
    expect(tabPresets).toHaveLength(15);

    // While syncEnabled is false, incoming 'sync' events are ignored
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: {
          newValue: [{ id: 'ignored-sync', title: 'Ignored', width: 500, height: 500 }],
        },
      },
      'sync'
    );
    expect(tabPresets).toHaveLength(15);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    // Local edit while sync is off updates directly with zero refreshState calls
    await storage.saveSettings({ ...tabSettings, syncEnabled: false, tooltipPosition: 'bottom-left' });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    expect(tabSettings.tooltipPosition).toBe('bottom-left');
    expect(tabSettings.syncEnabled).toBe(false);

    // Re-enabling cloud sync via enableCloudSync triggers one refreshState()
    mock.setFailSyncSet(false);
    const trimmed = makePresets(3);
    const enableRes = await storage.enableCloudSync(trimmed, tabSettings);
    expect(enableRes.usedFallback).toBe(false);
    await Promise.all(pendingRefreshes.splice(0));

    expect(refreshSpy).toHaveBeenCalledTimes(2);
    expect(tabSettings.syncEnabled).toBe(true);
    expect(tabPresets).toHaveLength(3);
  });

  it('wires the real content script module to apply deltas without extra storage reads', async () => {
    const initialPresets = makePresets(2);
    const initialSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true, enablePageShortcuts: true };

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
    });

    const keydownListeners: Array<(ev: KeyboardEvent) => void> = [];
    const fakeWindow: Record<string, unknown> = {
      innerWidth: 1280,
      innerHeight: 720,
      outerWidth: 1296,
      outerHeight: 808,
      screen: { availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0 },
      devicePixelRatio: 1,
      addEventListener: vi.fn((type: string, fn: (ev: KeyboardEvent) => void) => {
        if (type === 'keydown') keydownListeners.push(fn);
      }),
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
    };
    fakeWindow.top = fakeWindow;

    const g = globalThis as Record<string, unknown>;
    delete g.browser;
    g.chrome = mock.mockChrome;
    g.window = fakeWindow;
    g.HTMLElement = class {};
    g.document = {
      documentElement: { contains: vi.fn(() => false), appendChild: vi.fn() },
      getElementById: vi.fn(() => null),
      createElement: vi.fn(() => ({ style: {}, append: vi.fn(), appendChild: vi.fn() })),
    };

    vi.resetModules();
    const storage = await import('../src/shared/storage');
    await import('../src/content/index');

    // Wait for initial refreshState() hydration on page load
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.localArea.get).toHaveBeenCalledTimes(1);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(1);

    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();

    // Update shortcut on preset 2 via savePresets -> content script consumes sync delta with 0 gets
    const updatedPresets: Preset[] = [
      { ...initialPresets[0], shortcut: undefined },
      { ...initialPresets[1], shortcut: 'Alt+Shift+2' },
    ];
    await storage.savePresets(updatedPresets);

    const contentLocalGets = mock.localArea.get.mock.calls.filter((c) => Array.isArray(c[0])).length;
    expect(contentLocalGets).toBe(0);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);

    // Trigger Alt+Shift+2 keydown and verify the updated preset is matched
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    keydownListeners[0]({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit2',
      key: '2',
      target: null,
      preventDefault,
      stopPropagation,
    } as unknown as KeyboardEvent);

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'preset_2',
      })
    );
  });
});
