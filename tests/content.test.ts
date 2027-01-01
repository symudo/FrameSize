import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { Preset, RuntimeMessage, Settings } from '../src/shared/types';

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

function installFakeDomWindow(mockChrome: unknown) {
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
  g.chrome = mockChrome;
  g.window = fakeWindow;
  g.HTMLElement = class {};
  g.document = {
    hidden: false,
    documentElement: { contains: vi.fn(() => false), appendChild: vi.fn() },
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => ({ style: {}, append: vi.fn(), appendChild: vi.fn() })),
    addEventListener: vi.fn(),
  };

  return { keydownListeners };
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

  it('consumes deltas across T=30 tabs with 0 content-script storage.get calls and no redundant updates', async () => {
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

    let setPresetsCalls = 0;
    let setSettingsCalls = 0;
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
          setSettingsCalls += 1;
          tabSettings = next;
        },
        setPresets: (next) => {
          setPresetsCalls += 1;
          tabPresets = next;
        },
        refreshState: refreshSpy,
        hasSyncStorage: () => Boolean(mock.mockChrome.storage.sync),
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
    setPresetsCalls = 0;
    setSettingsCalls = 0;

    const editedPresets = makePresets(P);
    editedPresets[0] = { ...editedPresets[0], title: 'Updated Preset 1', width: 1440 };
    await storage.savePresets(editedPresets);

    // savePresets itself reads KEY_SYNC_PREF once (string key); content scripts make 0 get calls
    const contentLocalGetsOnPresets = mock.localArea.get.mock.calls.filter((c) => Array.isArray(c[0])).length;
    expect(contentLocalGetsOnPresets).toBe(0);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(setPresetsCalls).toBe(T);
    expect(setSettingsCalls).toBe(0);
    for (const spy of refreshSpies) expect(spy).not.toHaveBeenCalled();
    for (const tab of tabs) {
      expect(tab.getPresets()[0].title).toBe('Updated Preset 1');
      expect(tab.getPresets()[0].width).toBe(1440);
    }

    // 2. saveSettings (sync enabled): dual-area write emits 'local' then 'sync'
    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();
    setPresetsCalls = 0;
    setSettingsCalls = 0;

    await storage.saveSettings({ ...initialSettings, tooltipDuration: 4500, tooltipPosition: 'top-left' });

    expect(mock.localArea.get).toHaveBeenCalledTimes(0);
    expect(mock.syncArea.get).toHaveBeenCalledTimes(0);
    expect(setPresetsCalls).toBe(0);
    expect(setSettingsCalls).toBe(T);
    for (const spy of refreshSpies) expect(spy).not.toHaveBeenCalled();
    for (const tab of tabs) {
      expect(tab.getSettings().tooltipDuration).toBe(4500);
      expect(tab.getSettings().tooltipPosition).toBe('top-left');
      expect(tab.getSettings().syncEnabled).toBe(true);
    }
  });

  it('preserves field-level fallback on missing/invalid newValue and handles sync transitions cleanly', async () => {
    const localPresets = makePresets(4);
    const localSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true, tooltipDuration: 3600 };

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: true,
        [STORAGE_KEYS.PRESETS]: localPresets,
        [STORAGE_KEYS.SETTINGS]: localSettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: localPresets,
        [STORAGE_KEYS.SETTINGS]: localSettings,
      },
    });

    delete (globalThis as Record<string, unknown>).browser;
    (globalThis as Record<string, unknown>).chrome = mock.mockChrome;
    vi.resetModules();

    const storage = await import('../src/shared/storage');
    const { createContentStorageChangeHandler } = await import('../src/content/index');

    let tabSettings: Settings = structuredClone(localSettings);
    let tabPresets: Preset[] = structuredClone(localPresets);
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
          oldValue: localPresets,
          newValue: [{ id: 'remote-1', title: 'Remote', width: 1600, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' }],
        },
      },
      'sync'
    );
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(tabPresets).toHaveLength(1);
    expect(tabPresets[0].id).toBe('remote-1');

    // Missing/removed newValue in authoritative 'sync' area falls back to refreshState() -> local field-level fallback
    delete mock.syncStore[STORAGE_KEYS.PRESETS];
    delete mock.syncStore[STORAGE_KEYS.SETTINGS];
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: tabPresets, newValue: undefined },
        [STORAGE_KEYS.SETTINGS]: { oldValue: tabSettings, newValue: undefined },
      },
      'sync'
    );
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    await Promise.all(pendingRefreshes.splice(0));
    // Must fall back to localStore values rather than overwriting with DEFAULT_PRESETS / DEFAULT_SETTINGS
    expect(tabPresets).toHaveLength(4);
    expect(tabPresets[0].id).toBe('preset_1');
    expect(tabSettings.tooltipDuration).toBe(3600);
    expect(tabSettings.syncEnabled).toBe(true);

    // Invalid (non-array) presets newValue also falls back to refreshState()
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: tabPresets, newValue: { invalid: true } },
      },
      'sync'
    );
    expect(refreshSpy).toHaveBeenCalledTimes(2);
    await Promise.all(pendingRefreshes.splice(0));
    expect(tabPresets).toHaveLength(4);

    // Quota fallback on savePresets: triggers KEY_SYNC_PREF true -> false and one refreshState()
    mock.setFailSyncSet(true);
    const largeList = makePresets(15);
    const fallbackRes = await storage.savePresets(largeList);
    expect(fallbackRes.usedFallback).toBe(true);
    await Promise.all(pendingRefreshes.splice(0));

    expect(refreshSpy).toHaveBeenCalledTimes(3);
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
    expect(refreshSpy).toHaveBeenCalledTimes(3);

    // Local edit while sync is off updates directly with zero refreshState calls
    await storage.saveSettings({ ...tabSettings, syncEnabled: false, tooltipPosition: 'bottom-left' });
    expect(refreshSpy).toHaveBeenCalledTimes(3);
    expect(tabSettings.tooltipPosition).toBe('bottom-left');
    expect(tabSettings.syncEnabled).toBe(false);

    // Re-enabling cloud sync via enableCloudSync applies same-batch settings/presets immediately and triggers refreshState()
    mock.setFailSyncSet(false);
    const trimmed = makePresets(3);
    const updatedForSync: Settings = { ...tabSettings, syncEnabled: true, tooltipPosition: 'top-right' };
    const enableRes = await storage.enableCloudSync(trimmed, updatedForSync);
    expect(enableRes.usedFallback).toBe(false);
    // Immediately consistent before refreshState resolves
    expect(tabSettings.syncEnabled).toBe(true);
    expect(tabSettings.tooltipPosition).toBe('top-right');
    expect(tabPresets).toHaveLength(3);
    await Promise.all(pendingRefreshes.splice(0));

    expect(refreshSpy).toHaveBeenCalledTimes(4);
    expect(tabSettings.syncEnabled).toBe(true);
    expect(tabPresets).toHaveLength(3);
  });

  it('guards against late-resolving refreshState() overwriting newer deltas in the real content script', async () => {
    const initialPresets = makePresets(2);
    const initialSettings: Settings = { ...DEFAULT_SETTINGS, syncEnabled: true, enablePageShortcuts: true };

    let resolvePendingLocal!: (v: Record<string, unknown>) => void;
    let resolvePendingSync!: (v: Record<string, unknown>) => void;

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

    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);
    vi.resetModules();
    await import('../src/content/index');

    // Allow initial hydration to complete first
    await new Promise((r) => setTimeout(r, 0));

    // Delay the next refreshState() call (triggered by invalid newValue fallback)
    mock.localArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolvePendingLocal = resolve;
        })
    );
    mock.syncArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolvePendingSync = resolve;
        })
    );

    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: initialPresets, newValue: undefined },
      },
      'sync'
    );

    // Before that refreshState() resolves, a newer delta updates preset_2's shortcut to Alt+Shift+2
    const newerPresets: Preset[] = [
      { ...initialPresets[0], shortcut: undefined },
      { ...initialPresets[1], shortcut: 'Alt+Shift+2' },
    ];
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: initialPresets, newValue: newerPresets },
      },
      'sync'
    );

    // Now the stale refreshState() resolves with the old presets (where preset_2 had no shortcut)
    resolvePendingLocal({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.PRESETS]: initialPresets,
      [STORAGE_KEYS.SETTINGS]: initialSettings,
    });
    resolvePendingSync({
      [STORAGE_KEYS.PRESETS]: initialPresets,
      [STORAGE_KEYS.SETTINGS]: initialSettings,
    });
    await new Promise((r) => setTimeout(r, 0));

    // Trigger Alt+Shift+2 -> newer delta must NOT have been overwritten by the late-resolving refreshState()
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

  it('does not consume stale sync deltas or discard local state before initial hydration completes', async () => {
    const localPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'local_preset', shortcut: 'Alt+Shift+1' },
    ];
    const staleCloudPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'stale_cloud_preset', shortcut: 'Alt+Shift+9' },
    ];
    const localSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      enablePageShortcuts: true,
    };

    let resolveInitialLocal!: (v: Record<string, unknown>) => void;
    let resolveInitialSync!: (v: Record<string, unknown>) => void;

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: localPresets,
        [STORAGE_KEYS.SETTINGS]: localSettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: staleCloudPresets,
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true },
      },
    });

    // Delay the initial loadAppData() call so memory still holds placeholder syncEnabled: true
    mock.localArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveInitialLocal = resolve;
        })
    );
    mock.syncArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveInitialSync = resolve;
        })
    );

    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);
    vi.resetModules();
    await import('../src/content/index');

    // While initial hydration is still in flight, a stale sync event arrives
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: { oldValue: [], newValue: staleCloudPresets },
      },
      'sync'
    );

    // Resolve the delayed initial snapshot as well
    resolveInitialLocal({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: localPresets,
      [STORAGE_KEYS.SETTINGS]: localSettings,
    });
    resolveInitialSync({
      [STORAGE_KEYS.PRESETS]: staleCloudPresets,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: true },
    });
    await new Promise((r) => setTimeout(r, 0));

    // Stale cloud shortcut must NOT have been applied
    const stalePreventDefault = vi.fn();
    keydownListeners[0]({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit9',
      key: '9',
      target: null,
      preventDefault: stalePreventDefault,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(stalePreventDefault).not.toHaveBeenCalled();

    // Real local preset shortcut MUST be active (not permanently discarded)
    const localPreventDefault = vi.fn();
    keydownListeners[0]({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit1',
      key: '1',
      target: null,
      preventDefault: localPreventDefault,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(localPreventDefault).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'local_preset',
      })
    );
  });

  it('does not ignore SYNC_PREF false->true transition during initial hydration', async () => {
    const localPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'local_preset', shortcut: 'Alt+Shift+1' },
    ];
    const syncedPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'synced_preset', shortcut: 'Alt+Shift+2' },
    ];
    const localOnlySettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      enablePageShortcuts: true,
    };
    const syncedSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      enablePageShortcuts: true,
    };

    let resolveInitialLocal!: (v: Record<string, unknown>) => void;
    let resolveInitialSync!: (v: Record<string, unknown>) => void;

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: localPresets,
        [STORAGE_KEYS.SETTINGS]: localOnlySettings,
      },
      initialSync: {
        [STORAGE_KEYS.PRESETS]: syncedPresets,
        [STORAGE_KEYS.SETTINGS]: syncedSettings,
      },
    });

    // Delay the initial loadAppData() call (which captured old syncEnabled: false)
    mock.localArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveInitialLocal = resolve;
        })
    );
    mock.syncArea.get.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveInitialSync = resolve;
        })
    );

    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);
    vi.resetModules();
    await import('../src/content/index');

    // While initial refreshState() is in flight, another tab flips SYNC_PREF from false -> true
    mock.localStore[STORAGE_KEYS.SYNC_PREF] = true;
    mock.localStore[STORAGE_KEYS.SETTINGS] = syncedSettings;
    mock.localStore[STORAGE_KEYS.PRESETS] = syncedPresets;
    mock.emitChanges(
      {
        [STORAGE_KEYS.SYNC_PREF]: { oldValue: false, newValue: true },
      },
      'local'
    );

    // Wait for the re-triggered refreshState() to resolve first
    await new Promise((r) => setTimeout(r, 0));

    // Now the stale initial snapshot (with syncEnabled: false) resolves late
    resolveInitialLocal({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: localPresets,
      [STORAGE_KEYS.SETTINGS]: localOnlySettings,
    });
    resolveInitialSync({
      [STORAGE_KEYS.PRESETS]: syncedPresets,
      [STORAGE_KEYS.SETTINGS]: syncedSettings,
    });
    await new Promise((r) => setTimeout(r, 0));

    // Page must have converged to synced state (not stuck on syncEnabled: false)
    const preventDefault = vi.fn();
    keydownListeners[0]({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit2',
      key: '2',
      target: null,
      preventDefault,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'synced_preset',
      })
    );

    // Subsequent sync delta must be consumed directly with 0 extra storage.get calls
    mock.localArea.get.mockClear();
    mock.syncArea.get.mockClear();
    mock.emitChanges(
      {
        [STORAGE_KEYS.PRESETS]: {
          oldValue: syncedPresets,
          newValue: [{ ...syncedPresets[0], id: 'synced_preset_v2', shortcut: 'Alt+Shift+3' }],
        },
      },
      'sync'
    );
    expect(mock.localArea.get).not.toHaveBeenCalled();
    expect(mock.syncArea.get).not.toHaveBeenCalled();

    const preventDefaultV2 = vi.fn();
    keydownListeners[0]({
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit3',
      key: '3',
      target: null,
      preventDefault: preventDefaultV2,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(preventDefaultV2).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'synced_preset_v2',
      })
    );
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

    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);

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

interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
  style: Record<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  shadowRoot: FakeElement | null;
  className: string;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };
  attachShadow: (init: { mode: string }) => FakeElement;
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  contains: (node: FakeElement | null) => boolean;
  remove: () => void;
}

function createFakeElement(tag = 'div'): FakeElement {
  const classes = new Set<string>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    style: {},
    children: [],
    parent: null,
    shadowRoot: null,
    get className() {
      return [...classes].join(' ');
    },
    set className(value: string) {
      classes.clear();
      for (const token of value.split(/\s+/).filter(Boolean)) {
        classes.add(token);
      }
    },
    classList: {
      add: (...tokens: string[]) => {
        for (const t of tokens) classes.add(t);
      },
      remove: (...tokens: string[]) => {
        for (const t of tokens) classes.delete(t);
      },
      contains: (token: string) => classes.has(token),
    },
    attachShadow: () => {
      const root = createFakeElement('#shadow-root');
      el.shadowRoot = root;
      return root;
    },
    appendChild: (child: FakeElement) => {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    append: (...nodes: FakeElement[]) => {
      for (const node of nodes) {
        node.parent = el;
        el.children.push(node);
      }
    },
    contains: (node: FakeElement | null) => {
      if (!node) return false;
      if (node === el) return true;
      return el.children.some((c) => c.contains(node));
    },
    remove: () => {
      if (!el.parent) return;
      const idx = el.parent.children.indexOf(el);
      if (idx >= 0) el.parent.children.splice(idx, 1);
      el.parent = null;
    },
  };
  return el;
}

interface ContentEnvOptions {
  hidden?: boolean;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  settings?: Partial<Settings>;
}

async function setupContentEnv(opts: ContentEnvOptions = {}) {
  vi.resetModules();
  vi.useFakeTimers();

  const settings: Settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.SETTINGS]: settings,
    [STORAGE_KEYS.PRESETS]: [],
  };

  const windowListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentElement = createFakeElement('html');

  const doc = {
    hidden: opts.hidden ?? false,
    documentElement,
    createElement: (tag: string) => createFakeElement(tag),
    getElementById: (id: string) => documentElement.children.find((c) => c.id === id) ?? null,
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = documentListeners.get(type) ?? [];
      list.push(handler);
      documentListeners.set(type, list);
    }),
  };

  const win: Record<string, unknown> = {
    innerWidth: opts.innerWidth ?? 1280,
    innerHeight: opts.innerHeight ?? 800,
    outerWidth: opts.outerWidth ?? 1296,
    outerHeight: opts.outerHeight ?? 888,
    devicePixelRatio: 1,
    screen: {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
    },
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(handler);
      windowListeners.set(type, list);
    }),
    setTimeout: vi.fn((fn: () => void, delay?: number) => globalThis.setTimeout(fn, delay) as unknown as number),
    clearTimeout: vi.fn((id: number) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>)),
  };
  win.top = win;

  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const requestAnimationFrameMock = vi.fn((cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  const cancelAnimationFrameMock = vi.fn((id: number) => {
    rafQueue.delete(id);
  });

  type MessageListener = (
    message: RuntimeMessage,
    sender: unknown,
    sendResponse: (response?: unknown) => void
  ) => boolean | void;
  let messageListener: MessageListener | null = null;

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    requestAnimationFrame?: unknown;
    cancelAnimationFrame?: unknown;
  };
  delete g.browser;
  g.window = win;
  g.document = doc;
  g.requestAnimationFrame = requestAnimationFrameMock;
  g.cancelAnimationFrame = cancelAnimationFrameMock;
  g.chrome = {
    storage: {
      local: {
        get: vi.fn().mockImplementation(async (keys?: string | string[]) => {
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          }
          if (typeof keys === 'string') return { [keys]: localStore[keys] };
          return { ...localStore };
        }),
        set: vi.fn(),
      },
      onChanged: {
        addListener: vi.fn(),
      },
    },
    runtime: {
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListener = fn;
        }),
      },
      sendMessage: vi.fn(),
    },
  };

  await import('../src/content/index');
  // Allow initial refreshState() promise to resolve so isReady becomes true
  await Promise.resolve();
  await Promise.resolve();

  const getTooltipEl = (): FakeElement | null => {
    const host = doc.getElementById('framesize-tooltip-host');
    if (!host?.shadowRoot) return null;
    return host.shadowRoot.children.find((c) => c.tagName === 'DIV') ?? null;
  };

  const dispatchResize = (w: number, h: number) => {
    win.innerWidth = w;
    win.innerHeight = h;
    for (const fn of windowListeners.get('resize') ?? []) fn();
  };

  const setHidden = (hidden: boolean, fireVisibilityChange = true) => {
    doc.hidden = hidden;
    if (fireVisibilityChange) {
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    }
  };

  const flushAnimationFrames = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(performance.now());
    }
  };

  const sendRuntimeMessage = (message: RuntimeMessage) => {
    const sendResponse = vi.fn();
    messageListener?.(message, {}, sendResponse);
    return sendResponse;
  };

  return {
    win,
    doc,
    rafQueue,
    requestAnimationFrameMock,
    cancelAnimationFrameMock,
    getTooltipEl,
    dispatchResize,
    setHidden,
    flushAnimationFrames,
    sendRuntimeMessage,
  };
}

describe('content HUD visibility and animation frame lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      requestAnimationFrame?: unknown;
      cancelAnimationFrame?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.requestAnimationFrame;
    delete g.cancelAnimationFrame;
  });

  it('suppresses resize HUD in hidden tabs and updates cached dimensions to avoid spurious flash later', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // Returning to the tab with no further size change should not flash the HUD
    env.setHidden(false);
    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // A genuine resize while visible shows the HUD normally
    env.dispatchResize(1440, 900);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });

  it('cancels pending showRafId when hideTimer fires before the animation frame runs', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    const scheduledRafId = env.requestAnimationFrameMock.mock.results[0].value as number;
    expect(env.rafQueue.has(scheduledRafId)).toBe(true);

    // Simulate hideTimer expiring before rAF executes (e.g. background tab throttling)
    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(scheduledRafId);
    expect(env.rafQueue.size).toBe(0);

    // Flushing rAF afterwards must not leave .visible stuck on the tooltip
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels prior showRafId on rapid consecutive resizes on a visible tab', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1100, 800);
    const firstRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.dispatchResize(1000, 750);
    const secondRafId = env.requestAnimationFrameMock.mock.results[1].value as number;

    env.dispatchResize(900, 700);
    const thirdRafId = env.requestAnimationFrameMock.mock.results[2].value as number;

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledTimes(2);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(1, firstRafId);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(2, secondRafId);
    expect([...env.rafQueue.keys()]).toEqual([thirdRafId]);

    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels pending frame, clears hideTimer, and removes .visible when tab hides mid-transition or mid-display', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    // Case 1: tab hides while rAF is still queued (mid-transition)
    env.dispatchResize(1024, 768);
    const pendingRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.setHidden(true);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
    expect(env.win.clearTimeout).toHaveBeenCalled();

    // Case 2: tab becomes visible, displays HUD, then hides mid-display
    env.setHidden(false);
    env.dispatchResize(1366, 768);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    env.setHidden(true);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('skips adding .visible if document.hidden becomes true before queued rAF callback executes', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    // Flip document.hidden without firing visibilitychange to test the rAF guard directly
    env.setHidden(true, false);
    env.flushAnimationFrames();

    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('gates SHOW_TOOLTIP_HINT on document.hidden while preserving visible-tab hints and QUERY_PAGE_METRICS', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    const hiddenHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1296,
      windowHeight: 888,
    });
    expect(hiddenHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    const metricsResp = env.sendRuntimeMessage({ type: 'QUERY_PAGE_METRICS' });
    expect(metricsResp).toHaveBeenCalledWith({
      innerWidth: 1280,
      innerHeight: 800,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
    });

    env.setHidden(false);
    const visibleHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1440,
      windowHeight: 900,
    });
    expect(visibleHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });
});
