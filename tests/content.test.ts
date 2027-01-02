import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectOverflowingElements,
  createOverflowHighlighter,
  measureHorizontalOverflowPx,
  OVERFLOW_ATTR,
  OVERFLOW_STYLE_ID,
  TOOLTIP_HOST_ID,
} from '../src/content/overflow';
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
      isTrusted: true,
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
      isTrusted: true,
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
      isTrusted: true,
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
      isTrusted: true,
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
      isTrusted: true,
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
      isTrusted: true,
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

  it('ignores untrusted synthetic keydown events for page shortcuts', async () => {
    const initialPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'preset_1', shortcut: 'Alt+Shift+1' },
    ];
    const initialSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      enablePageShortcuts: true,
    };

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
    await new Promise((r) => setTimeout(r, 0));

    // Untrusted synthetic KeyboardEvent must be completely ignored
    const untrustedPreventDefault = vi.fn();
    const untrustedStopPropagation = vi.fn();
    keydownListeners[0]({
      isTrusted: false,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit1',
      key: '1',
      target: null,
      preventDefault: untrustedPreventDefault,
      stopPropagation: untrustedStopPropagation,
    } as unknown as KeyboardEvent);

    expect(untrustedPreventDefault).not.toHaveBeenCalled();
    expect(untrustedStopPropagation).not.toHaveBeenCalled();
    expect(mock.sendMessage).not.toHaveBeenCalled();

    // Genuine trusted KeyboardEvent still triggers the matching preset shortcut
    const trustedPreventDefault = vi.fn();
    const trustedStopPropagation = vi.fn();
    keydownListeners[0]({
      isTrusted: true,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit1',
      key: '1',
      target: null,
      preventDefault: trustedPreventDefault,
      stopPropagation: trustedStopPropagation,
    } as unknown as KeyboardEvent);

    expect(trustedPreventDefault).toHaveBeenCalledTimes(1);
    expect(trustedStopPropagation).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'preset_1',
      })
    );
  });

  it('matches presets with reordered modifiers or platform aliases on first key press', async () => {
    const initialPresets: Preset[] = [
      { ...makePresets(1)[0], id: 'reordered_preset', shortcut: 'Shift+Alt+R' },
      { ...makePresets(1)[0], id: 'option_alias_preset', shortcut: 'Option+Shift+1' },
      { ...makePresets(1)[0], id: 'command_alias_preset', shortcut: 'Command+Shift+2' },
    ];
    const initialSettings: Settings = {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      enablePageShortcuts: true,
    };

    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: initialPresets,
        [STORAGE_KEYS.SETTINGS]: initialSettings,
      },
    });

    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);
    vi.resetModules();
    await import('../src/content/index');
    await new Promise((r) => setTimeout(r, 0));

    // Alt+Shift+R triggers preset stored with "Shift+Alt+R"
    const preventDefault1 = vi.fn();
    keydownListeners[0]({
      isTrusted: true,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyR',
      key: 'R',
      target: null,
      preventDefault: preventDefault1,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(preventDefault1).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'reordered_preset',
      })
    );

    // Alt+Shift+1 triggers preset stored with "Option+Shift+1"
    mock.sendMessage.mockClear();
    const preventDefault2 = vi.fn();
    keydownListeners[0]({
      isTrusted: true,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'Digit1',
      key: '1',
      target: null,
      preventDefault: preventDefault2,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(preventDefault2).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'option_alias_preset',
      })
    );

    // Meta+Shift+2 triggers preset stored with "Command+Shift+2"
    mock.sendMessage.mockClear();
    const preventDefault3 = vi.fn();
    keydownListeners[0]({
      isTrusted: true,
      altKey: false,
      shiftKey: true,
      ctrlKey: false,
      metaKey: true,
      code: 'Digit2',
      key: '2',
      target: null,
      preventDefault: preventDefault3,
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(preventDefault3).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'APPLY_PRESET',
        presetId: 'command_alias_preset',
      })
    );
  });
});

interface FakeRect {
  left: number;
  right: number;
  top?: number;
  bottom?: number;
  width: number;
  height: number;
}

interface FakeComputedStyle {
  display?: string;
  visibility?: string;
  opacity?: string;
  position?: string;
  overflow?: string;
  overflowX?: string;
  overflowY?: string;
  direction?: string;
  transform?: string;
  filter?: string;
  backdropFilter?: string;
  perspective?: string;
  contain?: string;
  willChange?: string;
}

interface FakeNodeOptions {
  tagName?: string;
  id?: string;
  namespaceURI?: string;
  rect?: FakeRect;
  style?: FakeComputedStyle;
  children?: FakeNode[];
  shadowRoot?: FakeShadowRoot | null;
}

class FakeNode {
  tagName: string;
  id: string;
  namespaceURI: string;
  rect: FakeRect;
  computedStyle: FakeComputedStyle;
  children: FakeNode[];
  shadowRoot: FakeShadowRoot | null;
  attributes = new Map<string, string>();
  textContent = '';
  removed = false;
  scrollIntoView = vi.fn();
  onReadRect?: () => void;
  onMutate?: (op: string) => void;

  constructor(opts: FakeNodeOptions = {}) {
    this.tagName = (opts.tagName ?? 'DIV').toUpperCase();
    this.id = opts.id ?? '';
    this.namespaceURI = opts.namespaceURI ?? 'http://www.w3.org/1999/xhtml';
    this.rect = opts.rect ?? { left: 0, right: 100, width: 100, height: 40 };
    this.computedStyle = opts.style ?? {};
    this.children = opts.children ?? [];
    this.shadowRoot = opts.shadowRoot ?? null;
  }

  getBoundingClientRect(): DOMRect {
    this.onReadRect?.();
    return {
      left: this.rect.left,
      right: this.rect.right,
      top: this.rect.top ?? 0,
      bottom: this.rect.bottom ?? this.rect.height,
      width: this.rect.width,
      height: this.rect.height,
      x: this.rect.left,
      y: this.rect.top ?? 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  setAttribute(name: string, value: string): void {
    this.onMutate?.(`set:${name}`);
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.onMutate?.(`remove:${name}`);
    this.attributes.delete(name);
  }

  appendChild(child: FakeNode): FakeNode {
    this.onMutate?.('appendChild');
    this.children.push(child);
    return child;
  }

  remove(): void {
    this.onMutate?.('remove');
    this.removed = true;
  }
}

class FakeShadowRoot {
  children: FakeNode[];

  constructor(children: FakeNode[] = []) {
    this.children = children;
  }

  getElementById(id: string): FakeNode | null {
    return this.children.find((c) => !c.removed && c.id === id) ?? null;
  }

  querySelector(selector: string): FakeNode | null {
    if (selector.startsWith('#')) {
      return this.getElementById(selector.slice(1));
    }
    return null;
  }

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
}

function createFakeEnv(params: {
  clientWidth?: number;
  innerWidth?: number;
  clientHeight?: number;
  innerHeight?: number;
  scrollWidth?: number;
  scrollX?: number;
  direction?: 'ltr' | 'rtl';
  bodyChildren?: FakeNode[];
  prefersReducedMotion?: boolean;
}) {
  const head = new FakeNode({ tagName: 'HEAD' });
  const body = new FakeNode({ tagName: 'BODY', children: params.bodyChildren ?? [] });
  const docEl = {
    clientWidth: params.clientWidth ?? 1000,
    ...(params.clientHeight !== undefined ? { clientHeight: params.clientHeight } : {}),
    scrollWidth: params.scrollWidth ?? 1200,
    scrollLeft: params.scrollX ?? 0,
    computedStyle: { direction: params.direction ?? 'ltr' } as FakeComputedStyle,
    appendChild: (node: FakeNode) => head.appendChild(node),
  };

  const doc = {
    documentElement: docEl,
    head,
    body,
    getElementById(id: string): FakeNode | null {
      return head.children.find((c) => !c.removed && c.id === id) ?? null;
    },
    createElement(tag: string): FakeNode {
      return new FakeNode({ tagName: tag });
    },
  } as unknown as Document;

  const timers: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  const rafs: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  let nextId = 1;

  const matchMedia = vi.fn((query: string) => ({
    matches:
      query === '(prefers-reduced-motion: reduce)' && Boolean(params.prefersReducedMotion),
  }));

  const win = {
    innerWidth: params.innerWidth ?? params.clientWidth ?? 1000,
    ...(params.innerHeight !== undefined
      ? { innerHeight: params.innerHeight }
      : params.clientHeight !== undefined
        ? { innerHeight: params.clientHeight }
        : {}),
    scrollX: params.scrollX ?? 0,
    matchMedia,
    getComputedStyle(el: FakeNode): CSSStyleDeclaration {
      const s = el.computedStyle ?? {};
      return {
        display: s.display ?? 'block',
        visibility: s.visibility ?? 'visible',
        opacity: s.opacity ?? '1',
        position: s.position ?? 'static',
        overflow: s.overflow ?? 'visible',
        overflowX: s.overflowX ?? s.overflow ?? 'visible',
        overflowY: s.overflowY ?? s.overflow ?? 'visible',
        direction: s.direction ?? 'ltr',
        transform: s.transform ?? 'none',
        filter: s.filter ?? 'none',
        backdropFilter: s.backdropFilter ?? 'none',
        perspective: s.perspective ?? 'none',
        contain: s.contain ?? 'none',
        willChange: s.willChange ?? 'auto',
      } as CSSStyleDeclaration;
    },
    setTimeout(cb: () => void): number {
      const id = nextId++;
      timers.push({ id, cb, cleared: false });
      return id;
    },
    clearTimeout(id: number): void {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    requestAnimationFrame(cb: () => void): number {
      const id = nextId++;
      rafs.push({ id, cb, cleared: false });
      return id;
    },
    cancelAnimationFrame(id: number): void {
      const r = rafs.find((x) => x.id === id);
      if (r) r.cleared = true;
    },
  } as unknown as Window;

  const flushTimers = () => {
    for (const t of timers.splice(0)) {
      if (!t.cleared) t.cb();
    }
  };
  const flushRafs = () => {
    for (const r of rafs.splice(0)) {
      if (!r.cleared) r.cb();
    }
  };

  return { doc, win, docEl, head, body, timers, rafs, flushTimers, flushRafs };
}

describe('content overflow detection & highlighting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('measures horizontal overflow and ignores sub-pixel deltas <= 1px', () => {
    const env0 = createFakeEnv({ clientWidth: 1000, scrollWidth: 1000 });
    expect(measureHorizontalOverflowPx(env0.doc)).toBe(0);

    const envSubPixel = createFakeEnv({ clientWidth: 1000, scrollWidth: 1001 });
    expect(measureHorizontalOverflowPx(envSubPixel.doc)).toBe(0);

    const envOverflow = createFakeEnv({ clientWidth: 1000, scrollWidth: 1176 });
    expect(measureHorizontalOverflowPx(envOverflow.doc)).toBe(176);
  });

  it('batches all getBoundingClientRect reads before DOM mutations and cleans up on clear()', () => {
    const ops: string[] = [];
    const okEl = new FakeNode({ rect: { left: 0, right: 500, width: 500, height: 40 } });
    const wideEl = new FakeNode({ rect: { left: 0, right: 1200, width: 1200, height: 40 } });
    for (const node of [okEl, wideEl]) {
      node.onReadRect = () => ops.push('read');
      node.onMutate = (op) => ops.push(`write:${op}`);
    }

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [okEl, wideEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.apply()).toBe(true);
    expect(highlighter.isActive()).toBe(true);
    expect(okEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).not.toBeNull();

    // Verify no write occurred before any read
    const lastReadIdx = ops.lastIndexOf('read');
    const firstWriteIdx = ops.findIndex((o) => o.startsWith('write:'));
    expect(lastReadIdx).toBeGreaterThanOrEqual(0);
    expect(firstWriteIdx).toBeGreaterThan(lastReadIdx);

    highlighter.clear();
    expect(highlighter.isActive()).toBe(false);
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
  });

  it('does not falsely flag position: fixed elements when page is horizontally scrolled', () => {
    const fixedHeader = new FakeNode({
      rect: { left: 0, right: 1000, width: 1000, height: 56 },
      style: { position: 'fixed' },
    });
    const fixedOverflowing = new FakeNode({
      rect: { left: 900, right: 1120, width: 220, height: 40 },
      style: { position: 'fixed' },
    });
    const normalOverflowing = new FakeNode({
      // When scrolled right by 150px, a 1200px element has rect.right = 1050 -> absRight = 1200
      rect: { left: -150, right: 1050, width: 1200, height: 40 },
      style: { position: 'static' },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      scrollX: 150,
      bodyChildren: [fixedHeader, fixedOverflowing, normalOverflowing],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(fixedHeader.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(fixedOverflowing.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(normalOverflowing.getAttribute(OVERFLOW_ATTR)).toBe('true');
  });

  it.each(['hidden', 'clip', 'scroll', 'auto'] as const)(
    'excludes wide children inside overflow-x: %s clipping containers while flagging overflowing containers themselves',
    (overflowVal) => {
      const clippedChild = new FakeNode({
        rect: { left: 0, right: 1500, width: 1500, height: 40 },
      });
      const safeClipContainer = new FakeNode({
        rect: { left: 0, right: 800, width: 800, height: 100 },
        style: { overflowX: overflowVal },
        children: [clippedChild],
      });

      const innerChildOfOverflowingContainer = new FakeNode({
        rect: { left: 0, right: 1800, width: 1800, height: 40 },
      });
      const overflowingClipContainer = new FakeNode({
        rect: { left: 0, right: 1250, width: 1250, height: 100 },
        style: { overflowX: overflowVal },
        children: [innerChildOfOverflowingContainer],
      });

      const env = createFakeEnv({
        clientWidth: 1000,
        scrollWidth: 1250,
        bodyChildren: [safeClipContainer, overflowingClipContainer],
      });
      const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
      highlighter.apply();

      expect(safeClipContainer.getAttribute(OVERFLOW_ATTR)).toBeNull();
      expect(clippedChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
      expect(overflowingClipContainer.getAttribute(OVERFLOW_ATTR)).toBe('true');
      expect(innerChildOfOverflowingContainer.getAttribute(OVERFLOW_ATTR)).toBeNull();
    }
  );

  it('excludes invisible elements (display: none, opacity: 0, visibility: hidden) and SVG child elements', () => {
    const displayNoneChild = new FakeNode({ rect: { left: 0, right: 1400, width: 1400, height: 40 } });
    const displayNoneEl = new FakeNode({
      rect: { left: 0, right: 1400, width: 1400, height: 40 },
      style: { display: 'none' },
      children: [displayNoneChild],
    });

    const zeroOpacityChild = new FakeNode({ rect: { left: 0, right: 1400, width: 1400, height: 40 } });
    const zeroOpacityEl = new FakeNode({
      rect: { left: 0, right: 1400, width: 1400, height: 40 },
      style: { opacity: '0' },
      children: [zeroOpacityChild],
    });

    const visibleChildOfHiddenParent = new FakeNode({
      rect: { left: 0, right: 1300, width: 1300, height: 40 },
      style: { visibility: 'visible' },
    });
    const visibilityHiddenEl = new FakeNode({
      rect: { left: 0, right: 1300, width: 1300, height: 40 },
      style: { visibility: 'hidden' },
      children: [visibleChildOfHiddenParent],
    });

    const svgPath = new FakeNode({
      tagName: 'path',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
    });
    const svgGroup = new FakeNode({
      tagName: 'g',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      children: [svgPath],
    });
    const svgRoot = new FakeNode({
      tagName: 'svg',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1150, width: 1150, height: 60 },
      children: [svgGroup],
    });

    const tooltipChild = new FakeNode({ rect: { left: 0, right: 1500, width: 1500, height: 40 } });
    const tooltipHost = new FakeNode({
      id: TOOLTIP_HOST_ID,
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      shadowRoot: new FakeShadowRoot([tooltipChild]),
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1300,
      bodyChildren: [displayNoneEl, zeroOpacityEl, visibilityHiddenEl, svgRoot, tooltipHost],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(displayNoneEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(displayNoneChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(zeroOpacityEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(zeroOpacityChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(visibilityHiddenEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(visibleChildOfHiddenParent.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(svgRoot.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(svgGroup.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(svgPath.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(tooltipHost.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(tooltipChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('penetrates Open Shadow DOM, injects highlight style into shadow root, and cleans up on clear()', () => {
    const shadowOverflowEl = new FakeNode({
      rect: { left: 0, right: 1220, width: 1220, height: 50 },
    });
    const shadowRoot = new FakeShadowRoot([shadowOverflowEl]);
    const customHost = new FakeNode({
      tagName: 'MY-WIDGET',
      rect: { left: 0, right: 900, width: 900, height: 50 },
      shadowRoot,
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1220,
      bodyChildren: [customHost],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    highlighter.apply();
    expect(customHost.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(shadowOverflowEl.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(shadowRoot.getElementById(OVERFLOW_STYLE_ID)).not.toBeNull();

    highlighter.clear();
    expect(shadowOverflowEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(shadowRoot.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
  });

  it('debounces and uses rAF for scheduleSync on repeated resizes, and clears immediately when overflow hits 0', () => {
    let rectReads = 0;
    const wideEl = new FakeNode({ rect: { left: 0, right: 1200, width: 1200, height: 40 } });
    wideEl.onReadRect = () => {
      rectReads += 1;
    };

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [wideEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win, debounceMs: 120 });

    highlighter.apply();
    expect(rectReads).toBe(1);

    // Rapid resize burst should NOT synchronously rescan
    highlighter.scheduleSync();
    highlighter.scheduleSync();
    highlighter.scheduleSync();
    expect(rectReads).toBe(1);

    // Flushing debounce queues a single rAF; still hasn't scanned yet
    env.flushTimers();
    expect(rectReads).toBe(1);

    // Flushing rAF executes exactly one rescan
    env.flushRafs();
    expect(rectReads).toBe(2);

    // When overflow drops to 0, scheduleSync clears immediately without waiting
    env.docEl.scrollWidth = 1000;
    highlighter.scheduleSync();
    expect(highlighter.isActive()).toBe(false);
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('reuses pre-measured overflowPx in scheduleSync without re-reading layout while staying backward compatible', () => {
    const wideEl = new FakeNode({ rect: { left: 0, right: 1200, width: 1200, height: 40 } });
    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [wideEl],
    });

    let layoutReads = 0;
    let currentScrollWidth = 1200;
    let currentClientWidth = 1000;
    Object.defineProperty(env.docEl, 'scrollWidth', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return currentScrollWidth;
      },
      set: (v: number) => {
        currentScrollWidth = v;
      },
    });
    Object.defineProperty(env.docEl, 'clientWidth', {
      configurable: true,
      get: () => {
        layoutReads += 1;
        return currentClientWidth;
      },
      set: (v: number) => {
        currentClientWidth = v;
      },
    });

    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win, debounceMs: 120 });
    highlighter.apply();
    expect(highlighter.isActive()).toBe(true);

    // Passing pre-measured overflowPx > 0 skips measureHorizontalOverflowPx(doc)
    layoutReads = 0;
    highlighter.scheduleSync(200);
    expect(layoutReads).toBe(0);
    expect(env.timers.filter((t) => !t.cleared)).toHaveLength(1);

    // Passing pre-measured overflowPx === 0 clears immediately without reading layout
    layoutReads = 0;
    highlighter.scheduleSync(0);
    expect(layoutReads).toBe(0);
    expect(highlighter.isActive()).toBe(false);
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBeNull();

    // Omitting overflowPx remains backward compatible and reads layout
    highlighter.apply();
    layoutReads = 0;
    currentScrollWidth = 1000;
    highlighter.scheduleSync();
    expect(layoutReads).toBe(2); // scrollWidth + clientWidth
    expect(highlighter.isActive()).toBe(false);

    // Non-finite values (NaN / Infinity) fall back to measureHorizontalOverflowPx(doc)
    currentScrollWidth = 1200;
    highlighter.apply();
    expect(highlighter.isActive()).toBe(true);

    layoutReads = 0;
    currentScrollWidth = 1000;
    highlighter.scheduleSync(Number.NaN);
    expect(layoutReads).toBe(2);
    expect(highlighter.isActive()).toBe(false);

    currentScrollWidth = 1200;
    highlighter.apply();
    expect(highlighter.isActive()).toBe(true);

    layoutReads = 0;
    currentScrollWidth = 1000;
    highlighter.scheduleSync(Number.POSITIVE_INFINITY);
    expect(layoutReads).toBe(2);
    expect(highlighter.isActive()).toBe(false);
  });

  it('ignores left off-screen elements in LTR pages (skip-link, collapsed drawer, sr-only) and checks left side in RTL pages', () => {
    const skipLink = new FakeNode({
      rect: { left: -9999, right: -9899, width: 100, height: 24 },
      style: { position: 'absolute' },
    });
    const collapsedDrawer = new FakeNode({
      rect: { left: -300, right: 0, width: 300, height: 600 },
      style: { position: 'fixed', transform: 'translateX(-100%)' },
    });
    const srOnly = new FakeNode({
      rect: { left: -10000, right: -9999, width: 1, height: 1 },
      style: { position: 'absolute' },
    });
    const rightOverflowEl = new FakeNode({
      rect: { left: 0, right: 1200, width: 1200, height: 40 },
    });

    const ltrEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      direction: 'ltr',
      bodyChildren: [skipLink, collapsedDrawer, srOnly, rightOverflowEl],
    });
    const ltrHighlighter = createOverflowHighlighter({ doc: ltrEnv.doc, win: ltrEnv.win });
    ltrHighlighter.apply();

    expect(skipLink.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(collapsedDrawer.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(srOnly.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(rightOverflowEl.getAttribute(OVERFLOW_ATTR)).toBe('true');

    // In RTL pages, left-side overflow causes the scrollbar while right off-screen elements do not
    const rtlLeftOverflow = new FakeNode({
      rect: { left: -200, right: 1000, width: 1200, height: 40 },
    });
    const rtlRightOffscreen = new FakeNode({
      rect: { left: 1100, right: 1400, width: 300, height: 40 },
      style: { position: 'absolute' },
    });

    const rtlEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      direction: 'rtl',
      bodyChildren: [rtlLeftOverflow, rtlRightOffscreen],
    });
    const rtlHighlighter = createOverflowHighlighter({ doc: rtlEnv.doc, win: rtlEnv.win });
    rtlHighlighter.apply();

    expect(rtlLeftOverflow.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(rtlRightOffscreen.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('detects escaping fixed/absolute descendants inside clipping containers while pruning trapped ones', () => {
    const escapingAbs = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'absolute' },
    });
    const escapingFixed = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    const clippedStatic = new FakeNode({
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      style: { position: 'static' },
    });
    const staticClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', position: 'static' },
      children: [clippedStatic, escapingAbs, escapingFixed],
    });

    const trappedAbs = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'absolute' },
    });
    const escapingFixedFromRel = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    const relativeClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', position: 'relative' },
      children: [trappedAbs, escapingFixedFromRel],
    });

    let trappedFixedRead = false;
    const trappedFixed = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    trappedFixed.onReadRect = () => {
      trappedFixedRead = true;
    };
    const transformedClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', transform: 'translateZ(0)' },
      children: [trappedFixed],
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [staticClipper, relativeClipper, transformedClipper],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(clippedStatic.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(escapingAbs.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(escapingFixed.getAttribute(OVERFLOW_ATTR)).toBe('true');

    expect(trappedAbs.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(escapingFixedFromRel.getAttribute(OVERFLOW_ATTR)).toBe('true');

    expect(trappedFixed.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(trappedFixedRead).toBe(false);
  });

  it('returns false, keeps isActive() false, injects no style, and reports count 0 when zero elements match', () => {
    const hiddenWide = new FakeNode({
      rect: { left: 0, right: 1400, top: 20, bottom: 60, width: 1400, height: 40 },
      style: { visibility: 'hidden' },
    });
    const zeroOpacityWide = new FakeNode({
      rect: { left: 0, right: 1300, top: 80, bottom: 120, width: 1300, height: 40 },
      style: { opacity: '0' },
    });
    const contentsWide = new FakeNode({
      rect: { left: 0, right: 1250, top: 140, bottom: 180, width: 1250, height: 40 },
      style: { display: 'contents' },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1400,
      bodyChildren: [hiddenWide, zeroOpacityWide, contentsWide],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.apply()).toBe(false);
    expect(highlighter.isActive()).toBe(false);
    expect(highlighter.getMatchCount()).toBe(0);
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
    expect(env.head.children).toHaveLength(0);
    expect(hiddenWide.scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls the first off-screen match with smooth behavior and skips scrolling when any match is visible', () => {
    const firstOffscreen = new FakeNode({
      rect: { left: 0, right: 1250, top: 1200, bottom: 1260, width: 1250, height: 60 },
    });
    const secondOffscreen = new FakeNode({
      rect: { left: 0, right: 1350, top: 1800, bottom: 1860, width: 1350, height: 60 },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1350,
      bodyChildren: [firstOffscreen, secondOffscreen],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.toggle()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(2);
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    expect(secondOffscreen.scrollIntoView).not.toHaveBeenCalled();

    // Repeated apply() while active must not re-scroll
    expect(highlighter.apply()).toBe(true);
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledTimes(1);

    // When any match intersects the viewport, do not scroll
    const offscreenFirst = new FakeNode({
      rect: { left: 0, right: 1250, top: -300, bottom: -240, width: 1250, height: 60 },
    });
    const visibleSecond = new FakeNode({
      rect: { left: 0, right: 1200, top: 200, bottom: 260, width: 1200, height: 60 },
    });
    const visibleEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [offscreenFirst, visibleSecond],
    });
    const visibleHighlighter = createOverflowHighlighter({ doc: visibleEnv.doc, win: visibleEnv.win });
    expect(visibleHighlighter.toggle()).toBe(true);
    expect(offscreenFirst.scrollIntoView).not.toHaveBeenCalled();
    expect(visibleSecond.scrollIntoView).not.toHaveBeenCalled();
  });

  it('uses instant scroll behavior under prefers-reduced-motion: reduce and falls back to auto on legacy TypeError', () => {
    const offscreen = new FakeNode({
      rect: { left: 0, right: 1250, top: 1400, bottom: 1460, width: 1250, height: 60 },
    });
    const env = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [offscreen],
      prefersReducedMotion: true,
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.toggle()).toBe(true);
    expect(offscreen.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'instant',
      block: 'center',
      inline: 'nearest',
    });

    // Legacy browser fallback when 'instant' throws TypeError
    const legacyNode = new FakeNode({
      rect: { left: 0, right: 1250, top: 1400, bottom: 1460, width: 1250, height: 60 },
    });
    legacyNode.scrollIntoView.mockImplementationOnce(() => {
      throw new TypeError("The provided value 'instant' is not a valid enum value of type ScrollBehavior.");
    });
    const legacyEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [legacyNode],
      prefersReducedMotion: true,
    });
    const legacyHighlighter = createOverflowHighlighter({ doc: legacyEnv.doc, win: legacyEnv.win });
    expect(legacyHighlighter.toggle()).toBe(true);
    expect(legacyNode.scrollIntoView).toHaveBeenNthCalledWith(1, {
      behavior: 'instant',
      block: 'center',
      inline: 'nearest',
    });
    expect(legacyNode.scrollIntoView).toHaveBeenNthCalledWith(2, {
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    });
  });

  it('uses window.innerHeight over inflated documentElement.clientHeight, skips viewport-fixed scroll targets, and respects nested scroll containers', () => {
    // 1. html { height: 3000px } inflates docEl.clientHeight above window.innerHeight (800)
    const belowInnerHeight = new FakeNode({
      rect: { left: 0, right: 1250, top: 1000, bottom: 1060, width: 1250, height: 60 },
    });
    const tallHtmlEnv = createFakeEnv({
      clientWidth: 1000,
      clientHeight: 3000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [belowInnerHeight],
    });
    const tallHtmlHighlighter = createOverflowHighlighter({
      doc: tallHtmlEnv.doc,
      win: tallHtmlEnv.win,
    });
    expect(tallHtmlHighlighter.toggle()).toBe(true);
    expect(belowInnerHeight.scrollIntoView).toHaveBeenCalledTimes(1);

    // 2. Viewport-fixed off-screen match is highlighted and counted, but skipped for scrollIntoView
    const fixedOffscreen = new FakeNode({
      rect: { left: 1050, right: 1250, top: 1000, bottom: 1060, width: 200, height: 60 },
      style: { position: 'fixed' },
    });
    const fixedOnlyEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [fixedOffscreen],
    });
    const fixedOnlyHighlighter = createOverflowHighlighter({
      doc: fixedOnlyEnv.doc,
      win: fixedOnlyEnv.win,
    });
    expect(fixedOnlyHighlighter.toggle()).toBe(true);
    expect(fixedOnlyHighlighter.getMatchCount()).toBe(1);
    expect(fixedOffscreen.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(fixedOffscreen.scrollIntoView).not.toHaveBeenCalled();

    // When a viewport-fixed match precedes a normal off-screen match, scroll the normal match
    const fixedFirst = new FakeNode({
      rect: { left: 1050, right: 1250, top: 1000, bottom: 1060, width: 200, height: 60 },
      style: { position: 'fixed' },
    });
    const flowSecond = new FakeNode({
      rect: { left: 0, right: 1250, top: 1200, bottom: 1260, width: 1250, height: 60 },
    });
    const mixedEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [fixedFirst, flowSecond],
    });
    createOverflowHighlighter({ doc: mixedEnv.doc, win: mixedEnv.win }).toggle();
    expect(fixedFirst.scrollIntoView).not.toHaveBeenCalled();
    expect(flowSecond.scrollIntoView).toHaveBeenCalledTimes(1);

    // A position: static overflowing descendant inside a viewport-fixed container is also skipped
    // for scrollIntoView (even when the fixed container itself does not overflow)
    const staticInFixed = new FakeNode({
      rect: { left: 1050, right: 1250, top: 1000, bottom: 1060, width: 200, height: 60 },
      style: { position: 'static' },
    });
    const fixedWrapper = new FakeNode({
      rect: { left: 0, right: 200, top: 1000, bottom: 1060, width: 200, height: 60 },
      style: { position: 'fixed' },
      children: [staticInFixed],
    });
    const normalAfterFixedWrapper = new FakeNode({
      rect: { left: 0, right: 1250, top: 1300, bottom: 1360, width: 1250, height: 60 },
    });
    const fixedDescendantEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [fixedWrapper, normalAfterFixedWrapper],
    });
    const fixedDescendantHighlighter = createOverflowHighlighter({
      doc: fixedDescendantEnv.doc,
      win: fixedDescendantEnv.win,
    });
    expect(fixedDescendantHighlighter.toggle()).toBe(true);
    expect(fixedDescendantHighlighter.getMatchCount()).toBe(2);
    expect(staticInFixed.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(staticInFixed.scrollIntoView).not.toHaveBeenCalled();
    expect(normalAfterFixedWrapper.scrollIntoView).toHaveBeenCalledTimes(1);

    // Conversely, a position: static overflowing descendant inside a fixed container that is itself
    // inside a fixed containing block (e.g. transform) scrolls with the page and remains scrollable
    const staticInTransformedFixed = new FakeNode({
      rect: { left: 0, right: 1250, top: 1400, bottom: 1460, width: 1250, height: 60 },
      style: { position: 'static' },
    });
    const fixedInTransform = new FakeNode({
      rect: { left: 0, right: 200, top: 1400, bottom: 1460, width: 200, height: 60 },
      style: { position: 'fixed' },
      children: [staticInTransformedFixed],
    });
    const transformAncestor = new FakeNode({
      rect: { left: 0, right: 1000, top: 1400, bottom: 1460, width: 1000, height: 60 },
      style: { transform: 'translateZ(0)' },
      children: [fixedInTransform],
    });
    const transformedFixedEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [transformAncestor],
    });
    const transformedFixedHighlighter = createOverflowHighlighter({
      doc: transformedFixedEnv.doc,
      win: transformedFixedEnv.win,
    });
    expect(transformedFixedHighlighter.toggle()).toBe(true);
    expect(transformedFixedHighlighter.getMatchCount()).toBe(1);
    expect(staticInTransformedFixed.scrollIntoView).toHaveBeenCalledTimes(1);

    // 3. Nested vertical scroll container clips child below its bottom (200px) even though top (350px) < innerHeight (800px)
    const clippedInNestedScroll = new FakeNode({
      rect: { left: 0, right: 1250, top: 350, bottom: 400, width: 1250, height: 50 },
    });
    const nestedScroller = new FakeNode({
      rect: { left: 0, right: 1000, top: 0, bottom: 200, width: 1000, height: 200 },
      style: { overflowX: 'visible', overflowY: 'auto' },
      children: [clippedInNestedScroll],
    });
    const nestedEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [nestedScroller],
    });
    const nestedHighlighter = createOverflowHighlighter({
      doc: nestedEnv.doc,
      win: nestedEnv.win,
    });
    expect(nestedHighlighter.toggle()).toBe(true);
    expect(nestedHighlighter.getMatchCount()).toBe(1);
    expect(clippedInNestedScroll.scrollIntoView).toHaveBeenCalledTimes(1);

    // 4. Escaping absolute leaf inside a clippedFlow container (cachedRect === undefined)
    // still updates anyInViewport and firstScrollableMatch via checkAndRecordOverflow
    const offscreenEscapingAbs = new FakeNode({
      rect: { left: 0, right: 1250, top: 1200, bottom: 1260, width: 1250, height: 60 },
      style: { position: 'absolute' },
    });
    const clippedFlowWrapper = new FakeNode({
      rect: { left: 0, right: 800, top: 0, bottom: 200, width: 800, height: 200 },
      style: { overflowX: 'hidden', position: 'static' },
      children: [offscreenEscapingAbs],
    });
    const escapingEnv = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [clippedFlowWrapper],
    });
    const escapingHighlighter = createOverflowHighlighter({
      doc: escapingEnv.doc,
      win: escapingEnv.win,
    });
    expect(escapingHighlighter.toggle()).toBe(true);
    expect(escapingHighlighter.getMatchCount()).toBe(1);
    expect(offscreenEscapingAbs.scrollIntoView).toHaveBeenCalledTimes(1);

    // 5. Element hidden behind a 15px vertical scrollbar (left between clientWidth and innerWidth)
    // is treated as off-screen and scrolled into view
    const behindScrollbar = new FakeNode({
      rect: { left: 1002, right: 1012, top: 100, bottom: 140, width: 10, height: 40 },
    });
    const scrollbarEnv = createFakeEnv({
      clientWidth: 1000,
      innerWidth: 1015,
      innerHeight: 800,
      scrollWidth: 1012,
      bodyChildren: [behindScrollbar],
    });
    const scrollbarHighlighter = createOverflowHighlighter({
      doc: scrollbarEnv.doc,
      win: scrollbarEnv.win,
    });
    expect(scrollbarHighlighter.toggle()).toBe(true);
    expect(scrollbarHighlighter.getMatchCount()).toBe(1);
    expect(behindScrollbar.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('updates match count during scheduleSync and clears if matches drop to zero without scrolling', () => {
    const visibleEl = new FakeNode({
      rect: { left: 0, right: 1200, top: 100, bottom: 140, width: 1200, height: 40 },
    });
    const offscreenEl = new FakeNode({
      rect: { left: 0, right: 1250, top: 1500, bottom: 1540, width: 1250, height: 40 },
    });
    const env = createFakeEnv({
      clientWidth: 1000,
      innerHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [visibleEl, offscreenEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win, debounceMs: 50 });

    expect(highlighter.toggle()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(2);
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();

    visibleEl.rect = { left: 0, right: 900, top: 100, bottom: 140, width: 900, height: 40 };
    highlighter.scheduleSync();
    env.flushTimers();
    env.flushRafs();

    expect(highlighter.isActive()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(1);
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();

    offscreenEl.computedStyle = { visibility: 'hidden' };
    highlighter.scheduleSync();
    env.flushTimers();
    env.flushRafs();

    expect(highlighter.isActive()).toBe(false);
    expect(highlighter.getMatchCount()).toBe(0);
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();
  });

  it('skips getComputedStyle for non-overflowing and zero-size leaf elements while checking overflowing leaves', () => {
    const safeLeaf = new FakeNode({
      rect: { left: 0, right: 400, width: 400, height: 32 },
    });
    const zeroSizeLeaf = new FakeNode({
      rect: { left: 1500, right: 1500, width: 0, height: 0 },
    });
    const safeSvgChild = new FakeNode({
      tagName: 'path',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 200, width: 200, height: 20 },
    });
    const safeSvg = new FakeNode({
      tagName: 'svg',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 200, width: 200, height: 20 },
      children: [safeSvgChild],
    });
    const overflowLeaf = new FakeNode({
      rect: { left: 0, right: 1200, width: 1200, height: 32 },
    });
    const displayContentsLeaf = new FakeNode({
      rect: { left: 0, right: 1200, width: 1200, height: 32 },
      style: { display: 'contents' },
    });
    const collapsedLeaf = new FakeNode({
      rect: { left: 0, right: 1200, width: 1200, height: 32 },
      style: { visibility: 'collapse' },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [
        safeLeaf,
        zeroSizeLeaf,
        safeSvg,
        overflowLeaf,
        displayContentsLeaf,
        collapsedLeaf,
      ],
    });

    const styledNodes = new Set<unknown>();
    const origGetComputedStyle = env.win.getComputedStyle.bind(env.win);
    env.win.getComputedStyle = ((el: Element) => {
      styledNodes.add(el);
      return origGetComputedStyle(el);
    }) as typeof env.win.getComputedStyle;

    const result = collectOverflowingElements(env.doc, env.win);

    expect(styledNodes.has(safeLeaf)).toBe(false);
    expect(styledNodes.has(zeroSizeLeaf)).toBe(false);
    expect(styledNodes.has(safeSvg)).toBe(false);
    expect(styledNodes.has(overflowLeaf)).toBe(true);
    expect(styledNodes.has(displayContentsLeaf)).toBe(true);
    expect(styledNodes.has(collapsedLeaf)).toBe(true);

    expect(result.elements.size).toBe(1);
    expect(result.elements.has(overflowLeaf as unknown as Element)).toBe(true);
  });

  it('skips createsFixedContainingBlock property reads on unclipped containers while still pruning clipped containers', () => {
    const unclippedChild = new FakeNode({
      rect: { left: 0, right: 500, width: 500, height: 24 },
    });
    const unclippedContainer = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'visible' },
      children: [unclippedChild],
    });

    const trappedChild = new FakeNode({
      rect: { left: 0, right: 1500, width: 1500, height: 24 },
      style: { position: 'fixed' },
    });
    const clippedContainer = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', transform: 'translateZ(0)' },
      children: [trappedChild],
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [unclippedContainer, clippedContainer],
    });

    const fixedCbProps = new Set([
      'transform',
      'filter',
      'perspective',
      'backdropFilter',
      'webkitBackdropFilter',
      'contain',
      'willChange',
    ]);
    const checkedFixedCbNodes = new Set<unknown>();
    const origGetComputedStyle = env.win.getComputedStyle.bind(env.win);
    env.win.getComputedStyle = ((el: Element) => {
      const base = origGetComputedStyle(el);
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && fixedCbProps.has(prop)) {
            checkedFixedCbNodes.add(el);
          }
          return Reflect.get(target, prop, receiver);
        },
      });
    }) as typeof env.win.getComputedStyle;

    const result = collectOverflowingElements(env.doc, env.win);

    expect(checkedFixedCbNodes.has(unclippedContainer)).toBe(false);
    expect(checkedFixedCbNodes.has(clippedContainer)).toBe(true);
    expect(result.elements.has(trappedChild as unknown as Element)).toBe(false);
  });

  it('reports overflowing fixed and scrolled leaves accurately in LTR and RTL modes', () => {
    const ltrSafeLeaf = new FakeNode({
      rect: { left: 0, right: 500, width: 500, height: 24 },
    });
    const ltrFixedInViewport = new FakeNode({
      rect: { left: 0, right: 950, width: 950, height: 48 },
      style: { position: 'fixed' },
    });
    const ltrFixedOverflowing = new FakeNode({
      rect: { left: 850, right: 1080, width: 230, height: 48 },
      style: { position: 'fixed' },
    });
    const ltrScrolledOverflowing = new FakeNode({
      rect: { left: -200, right: 950, width: 1150, height: 24 },
      style: { position: 'static' },
    });

    const ltrEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      scrollX: 200,
      direction: 'ltr',
      bodyChildren: [
        ltrSafeLeaf,
        ltrFixedInViewport,
        ltrFixedOverflowing,
        ltrScrolledOverflowing,
      ],
    });
    const ltrStyled = new Set<unknown>();
    const origLtrStyle = ltrEnv.win.getComputedStyle.bind(ltrEnv.win);
    ltrEnv.win.getComputedStyle = ((el: Element) => {
      ltrStyled.add(el);
      return origLtrStyle(el);
    }) as typeof ltrEnv.win.getComputedStyle;

    const ltrResult = collectOverflowingElements(ltrEnv.doc, ltrEnv.win);
    expect(ltrStyled.has(ltrSafeLeaf)).toBe(false);
    expect(ltrResult.elements.has(ltrSafeLeaf as unknown as Element)).toBe(false);
    expect(ltrResult.elements.has(ltrFixedInViewport as unknown as Element)).toBe(false);
    expect(ltrResult.elements.has(ltrFixedOverflowing as unknown as Element)).toBe(true);
    expect(ltrResult.elements.has(ltrScrolledOverflowing as unknown as Element)).toBe(true);

    const rtlSafeLeaf = new FakeNode({
      rect: { left: 300, right: 900, width: 600, height: 24 },
    });
    const rtlFixedInViewport = new FakeNode({
      rect: { left: 50, right: 1000, width: 950, height: 48 },
      style: { position: 'fixed' },
    });
    const rtlFixedOverflowing = new FakeNode({
      rect: { left: -80, right: 200, width: 280, height: 48 },
      style: { position: 'fixed' },
    });
    const rtlScrolledOverflowing = new FakeNode({
      rect: { left: 50, right: 1200, width: 1150, height: 24 },
      style: { position: 'static' },
    });

    const rtlEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      scrollX: -200,
      direction: 'rtl',
      bodyChildren: [
        rtlSafeLeaf,
        rtlFixedInViewport,
        rtlFixedOverflowing,
        rtlScrolledOverflowing,
      ],
    });
    const rtlStyled = new Set<unknown>();
    const origRtlStyle = rtlEnv.win.getComputedStyle.bind(rtlEnv.win);
    rtlEnv.win.getComputedStyle = ((el: Element) => {
      rtlStyled.add(el);
      return origRtlStyle(el);
    }) as typeof rtlEnv.win.getComputedStyle;

    const rtlResult = collectOverflowingElements(rtlEnv.doc, rtlEnv.win);
    expect(rtlStyled.has(rtlSafeLeaf)).toBe(false);
    expect(rtlResult.elements.has(rtlSafeLeaf as unknown as Element)).toBe(false);
    expect(rtlResult.elements.has(rtlFixedInViewport as unknown as Element)).toBe(false);
    expect(rtlResult.elements.has(rtlFixedOverflowing as unknown as Element)).toBe(true);
    expect(rtlResult.elements.has(rtlScrolledOverflowing as unknown as Element)).toBe(true);
  });

  it('preserves zero getBoundingClientRect reads for clipped static leaves while still detecting escaping positioned leaves', () => {
    let clippedLeafRectReads = 0;
    const clippedCarouselItem = new FakeNode({
      rect: { left: 1200, right: 1600, width: 400, height: 120 },
      style: { position: 'static' },
    });
    clippedCarouselItem.onReadRect = () => {
      clippedLeafRectReads += 1;
    };

    const escapingAbsLeaf = new FakeNode({
      rect: { left: 900, right: 1300, width: 400, height: 40 },
      style: { position: 'absolute' },
    });

    const staticCarousel = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 120 },
      style: { overflowX: 'hidden', position: 'static' },
      children: [clippedCarouselItem, escapingAbsLeaf],
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1300,
      bodyChildren: [staticCarousel],
    });

    const result = collectOverflowingElements(env.doc, env.win);

    expect(clippedLeafRectReads).toBe(0);
    expect(result.elements.has(clippedCarouselItem as unknown as Element)).toBe(false);
    expect(result.elements.has(escapingAbsLeaf as unknown as Element)).toBe(true);
  });

  it('does not read shadowRoot or children on SVG root elements', () => {
    const svgRoot = new FakeNode({
      tagName: 'svg',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 200, width: 200, height: 20 },
    });

    let shadowRootReads = 0;
    let childrenReads = 0;
    Object.defineProperty(svgRoot, 'shadowRoot', {
      configurable: true,
      get() {
        shadowRootReads += 1;
        return null;
      },
    });
    Object.defineProperty(svgRoot, 'children', {
      configurable: true,
      get() {
        childrenReads += 1;
        return [];
      },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [svgRoot],
    });

    collectOverflowingElements(env.doc, env.win);

    expect(shadowRootReads).toBe(0);
    expect(childrenReads).toBe(0);
  });
});

interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
  clientWidth: number;
  scrollWidth: number;
  style: Record<string, string>;
  attributes: Map<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  shadowRoot: FakeElement | null;
  className: string;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  attachShadow: (init: { mode: string }) => FakeElement;
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  contains: (node: FakeElement | null) => boolean;
  remove: () => void;
}

function createFakeElement(tag = 'div'): FakeElement {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    clientWidth: 0,
    scrollWidth: 0,
    style: {},
    attributes,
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
    setAttribute: (name: string, value: string) => {
      attributes.set(name, value);
    },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    removeAttribute: (name: string) => {
      attributes.delete(name);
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
  documentElement.clientWidth = opts.innerWidth ?? 1280;
  documentElement.scrollWidth = opts.innerWidth ?? 1280;

  const doc = {
    hidden: opts.hidden ?? false,
    documentElement,
    createElement: (tag: string) => createFakeElement(tag),
    createElementNS: (_ns: string, tag: string) => createFakeElement(tag),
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

  const dispatchPageHide = () => {
    for (const fn of windowListeners.get('pagehide') ?? []) fn();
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
    documentElement,
    rafQueue,
    requestAnimationFrameMock,
    cancelAnimationFrameMock,
    getTooltipEl,
    dispatchResize,
    dispatchPageHide,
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

    // A genuine resize while visible shows the HUD normally (resize rAF -> show rAF)
    env.dispatchResize(1440, 900);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()).not.toBeNull();
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(2);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });

  it('cancels pending showRafId when hideTimer fires before the animation frame runs', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    // Flush resize rAF so showTooltip runs, starts hideTimer, and queues showRafId
    env.flushAnimationFrames();
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(2);
    const showRafId = env.requestAnimationFrameMock.mock.results[1].value as number;
    expect(env.rafQueue.has(showRafId)).toBe(true);

    // Simulate hideTimer expiring before show rAF executes (e.g. background tab throttling)
    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(showRafId);
    expect(env.rafQueue.size).toBe(0);

    // Flushing rAF afterwards must not leave .visible stuck on the tooltip
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('coalesces multiple resize events within one frame into a single HUD update and preserves .visible on subsequent frames', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    let overflowReads = 0;
    let scrollW = 1280;
    let clientW = 1280;
    Object.defineProperty(env.documentElement, 'scrollWidth', {
      configurable: true,
      get: () => {
        overflowReads += 1;
        return scrollW;
      },
      set: (v: number) => {
        scrollW = v;
      },
    });
    Object.defineProperty(env.documentElement, 'clientWidth', {
      configurable: true,
      get: () => clientW,
      set: (v: number) => {
        clientW = v;
      },
    });

    // Three rapid resizes in the same animation frame coalesce into one rAF
    env.dispatchResize(1100, 800);
    env.dispatchResize(1000, 750);
    env.dispatchResize(900, 700);

    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    expect(env.getTooltipEl()).toBeNull();
    expect(overflowReads).toBe(0);

    // Flushing the resize frame performs one measurement and renders the latest dimensions
    env.flushAnimationFrames();
    expect(overflowReads).toBe(1);
    const tip = env.getTooltipEl();
    expect(tip).not.toBeNull();
    expect(tip?.children[0].children[1].textContent).toBe('900 × 700');
    expect(tip?.classList.contains('visible')).toBe(false);

    // First show schedules showRafId for the fade-in transition
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(2);
    env.flushAnimationFrames();
    expect(tip?.classList.contains('visible')).toBe(true);

    // Subsequent resize while already visible preserves .visible and does not schedule showRafId
    env.dispatchResize(880, 700);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(3);
    env.flushAnimationFrames();
    expect(overflowReads).toBe(2);
    expect(tip?.children[0].children[1].textContent).toBe('880 × 700');
    expect(tip?.classList.contains('visible')).toBe(true);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);
    expect(tip?.classList.contains('visible')).toBe(false);
  });

  it('reads horizontal overflow before any Shadow DOM creation or mutation in showTooltip', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    const ops: string[] = [];
    let scrollW = 1400;
    let clientW = 1280;
    Object.defineProperty(env.documentElement, 'scrollWidth', {
      configurable: true,
      get: () => {
        ops.push('read:scrollWidth');
        return scrollW;
      },
      set: (v: number) => {
        scrollW = v;
      },
    });
    Object.defineProperty(env.documentElement, 'clientWidth', {
      configurable: true,
      get: () => {
        ops.push('read:clientWidth');
        return clientW;
      },
      set: (v: number) => {
        clientW = v;
      },
    });

    const origCreateElement = env.doc.createElement;
    env.doc.createElement = (tag: string) => {
      ops.push(`write:createElement:${tag}`);
      return origCreateElement(tag);
    };

    // First show: measureHorizontalOverflowPx must run before ensureTooltipDom creates any element
    env.dispatchResize(1200, 800);
    env.flushAnimationFrames();

    const firstWriteIdx = ops.findIndex((o) => o.startsWith('write:'));
    const lastReadIdx = Math.max(ops.lastIndexOf('read:scrollWidth'), ops.lastIndexOf('read:clientWidth'));
    expect(lastReadIdx).toBeGreaterThanOrEqual(0);
    expect(firstWriteIdx).toBeGreaterThan(lastReadIdx);

    // Flush showRafId so HUD becomes visible
    env.flushAnimationFrames();
    const tip = env.getTooltipEl()!;
    expect(tip.classList.contains('visible')).toBe(true);

    // Instrument Shadow DOM textContent setter for subsequent show while visible
    const vpValEl = tip.children[0].children[1];
    let currentVpText = vpValEl.textContent;
    Object.defineProperty(vpValEl, 'textContent', {
      configurable: true,
      get: () => currentVpText,
      set: (v: string) => {
        ops.push(`write:vpText:${v}`);
        currentVpText = v;
      },
    });

    ops.length = 0;
    env.dispatchResize(1150, 800);
    env.flushAnimationFrames();

    const secondFirstWriteIdx = ops.findIndex((o) => o.startsWith('write:'));
    const secondLastReadIdx = Math.max(
      ops.lastIndexOf('read:scrollWidth'),
      ops.lastIndexOf('read:clientWidth')
    );
    expect(secondLastReadIdx).toBeGreaterThanOrEqual(0);
    expect(secondFirstWriteIdx).toBeGreaterThan(secondLastReadIdx);
    expect(ops.filter((o) => o === 'read:scrollWidth')).toHaveLength(1);
    expect(currentVpText).toBe('1150 × 800');
  });

  it('cancels pending frame, clears hideTimer, and removes .visible when tab hides mid-transition or mid-display', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    // Case 1: tab hides while resize rAF is pending
    env.dispatchResize(1100, 768);
    const pendingResizeRafId = env.requestAnimationFrameMock.mock.results[0].value as number;
    env.setHidden(true);
    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingResizeRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()).toBeNull();

    // Case 2: tab hides while show rAF is queued (mid-transition)
    env.setHidden(false);
    env.dispatchResize(1024, 768);
    env.flushAnimationFrames();
    const pendingShowRafId = env.requestAnimationFrameMock.mock.results[2].value as number;

    env.setHidden(true);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingShowRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
    expect(env.win.clearTimeout).toHaveBeenCalled();

    // Case 3: tab becomes visible, displays HUD, then hides mid-display
    env.setHidden(false);
    env.dispatchResize(1366, 768);
    env.flushAnimationFrames();
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    env.setHidden(true);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('skips adding .visible if document.hidden becomes true before queued rAF callback executes', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    env.flushAnimationFrames();
    // Flip document.hidden without firing visibilitychange to test the show rAF guard directly
    env.setHidden(true, false);
    env.flushAnimationFrames();

    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels pending resize frame and hides HUD on pagehide', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    // Pending resize rAF is canceled on pagehide
    env.dispatchResize(1024, 768);
    const pendingResizeRafId = env.requestAnimationFrameMock.mock.results[0].value as number;
    env.dispatchPageHide();
    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingResizeRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()).toBeNull();

    // Visible HUD is hidden on pagehide
    env.dispatchResize(1120, 768);
    env.flushAnimationFrames();
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    env.dispatchPageHide();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('gates SHOW_TOOLTIP_HINT on document.hidden while preserving override dimensions, visible-tab hints, and QUERY_PAGE_METRICS', async () => {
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
      horizontalOverflowPx: 0,
      overflowHighlightActive: false,
      overflowMatchCount: 0,
    });

    env.setHidden(false);
    // Queue a pending resize frame, then send SHOW_TOOLTIP_HINT with override dimensions
    env.dispatchResize(1200, 760);
    const pendingResizeRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    const visibleHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1440,
      windowHeight: 900,
    });
    expect(visibleHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingResizeRafId);
    const tip = env.getTooltipEl();
    expect(tip).not.toBeNull();
    // winValEl is inside winItemEl (index 2 -> child index 1)
    expect(tip?.children[2].children[1].textContent).toBe('1440 × 900');

    env.flushAnimationFrames();
    expect(tip?.classList.contains('visible')).toBe(true);
  });

  it('calls overflowHighlighter.scheduleSync directly when !settings.tooltipEnabled without queuing redundant resize rAF', async () => {
    const env = await setupContentEnv({
      hidden: false,
      innerWidth: 1280,
      innerHeight: 800,
      settings: { tooltipEnabled: false },
    });

    // When highlight is inactive, resize schedules neither rAF nor timers and creates no tooltip DOM
    env.dispatchResize(1100, 800);
    env.dispatchResize(1000, 760);
    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // When highlight is active, resize delegates directly to scheduleSync() so hiding the tab
    // before the next frame does not cancel the scheduled overflow sync
    const overflowingEl = createFakeElement('div') as FakeElement & {
      getBoundingClientRect?: () => DOMRect;
    };
    overflowingEl.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 1400,
        top: 0,
        bottom: 40,
        width: 1400,
        height: 40,
      }) as DOMRect;
    env.documentElement.appendChild(overflowingEl);
    env.win.getComputedStyle = () => ({});
    env.documentElement.scrollWidth = 1400;
    env.documentElement.clientWidth = 1000;
    const toggleResp = env.sendRuntimeMessage({ type: 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT' });
    expect(toggleResp).toHaveBeenCalledWith(
      expect.objectContaining({ overflowHighlightActive: true, overflowMatchCount: 1 })
    );

    env.dispatchResize(960, 760);
    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.win.setTimeout).toHaveBeenCalledTimes(1);

    // Hiding the tab before the next frame must not cancel scheduleSync's pending debounce timer
    env.setHidden(true);
    env.documentElement.scrollWidth = 960;
    env.documentElement.clientWidth = 960;
    vi.advanceTimersByTime(120);
    env.flushAnimationFrames();

    const metricsResp = env.sendRuntimeMessage({ type: 'QUERY_PAGE_METRICS' });
    expect(metricsResp).toHaveBeenCalledWith(
      expect.objectContaining({ overflowHighlightActive: false })
    );
    expect(env.getTooltipEl()).toBeNull();
  });

  it('registers pagehide cleanup listener without registering beforeunload', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });
    const addListenerCalls = (env.win.addEventListener as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0]
    );
    expect(addListenerCalls).toContain('pagehide');
    expect(addListenerCalls).not.toContain('beforeunload');
  });
});

describe('content script injection guards and editable-target shortcut suppression', () => {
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

  it('skips listener registration when running inside an iframe (window !== window.top)', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: makePresets(2),
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
    });
    installFakeDomWindow(mock.mockChrome);
    const fakeWin = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const fakeDoc = (globalThis as unknown as { document: { addEventListener: ReturnType<typeof vi.fn> } })
      .document;
    fakeWin.top = {};

    vi.resetModules();
    await import('../src/content/index');

    expect(fakeWin.__framesizeContentLoaded).toBeUndefined();
    expect(fakeWin.addEventListener).not.toHaveBeenCalled();
    expect(fakeDoc.addEventListener).not.toHaveBeenCalled();
    expect(mock.mockChrome.runtime.onMessage.addListener).not.toHaveBeenCalled();
  });

  it('skips duplicate listener registration when __framesizeContentLoaded is already set', async () => {
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: makePresets(2),
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
      },
    });
    installFakeDomWindow(mock.mockChrome);
    const fakeWin = (globalThis as unknown as { window: Record<string, unknown> }).window;
    const fakeDoc = (globalThis as unknown as { document: { addEventListener: ReturnType<typeof vi.fn> } })
      .document;

    vi.resetModules();
    await import('../src/content/index');

    expect(fakeWin.__framesizeContentLoaded).toBe(true);
    const winListenerCallsAfterFirst = (fakeWin.addEventListener as ReturnType<typeof vi.fn>).mock
      .calls.length;
    const docListenerCallsAfterFirst = fakeDoc.addEventListener.mock.calls.length;
    const msgListenerCallsAfterFirst =
      mock.mockChrome.runtime.onMessage.addListener.mock.calls.length;
    expect(winListenerCallsAfterFirst).toBeGreaterThan(0);
    expect(msgListenerCallsAfterFirst).toBe(1);

    // Re-importing the module on the same window must not register duplicate listeners
    vi.resetModules();
    await import('../src/content/index');

    expect(fakeWin.addEventListener).toHaveBeenCalledTimes(winListenerCallsAfterFirst);
    expect(fakeDoc.addEventListener).toHaveBeenCalledTimes(docListenerCallsAfterFirst);
    expect(mock.mockChrome.runtime.onMessage.addListener).toHaveBeenCalledTimes(
      msgListenerCallsAfterFirst
    );
  });

  it('suppresses APPLY_PRESET for INPUT, TEXTAREA, SELECT, and contentEditable targets while allowing non-editable targets', async () => {
    class FakeHTMLElement {
      tagName: string;
      isContentEditable: boolean;
      constructor(tagName: string, isContentEditable = false) {
        this.tagName = tagName;
        this.isContentEditable = isContentEditable;
      }
    }

    const presets = makePresets(2);
    const mock = createMockChromeStorage({
      initialLocal: {
        [STORAGE_KEYS.SYNC_PREF]: false,
        [STORAGE_KEYS.PRESETS]: presets,
        [STORAGE_KEYS.SETTINGS]: {
          ...DEFAULT_SETTINGS,
          syncEnabled: false,
          enablePageShortcuts: true,
        },
      },
    });
    const { keydownListeners } = installFakeDomWindow(mock.mockChrome);
    (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = FakeHTMLElement;

    vi.resetModules();
    await import('../src/content/index');
    // Allow async refreshState() hydration to complete
    await vi.waitFor(() => {
      expect(mock.localArea.get).toHaveBeenCalled();
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(keydownListeners).toHaveLength(1);
    const onKeydown = keydownListeners[0];

    const makeShortcutEvent = (target: unknown) => {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      const ev = {
        isTrusted: true,
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        key: '1',
        code: 'Digit1',
        target,
        preventDefault,
        stopPropagation,
      } as unknown as KeyboardEvent;
      return { ev, preventDefault, stopPropagation };
    };

    // Editable targets must suppress APPLY_PRESET
    const editableTargets = [
      new FakeHTMLElement('INPUT', false),
      new FakeHTMLElement('TEXTAREA', false),
      new FakeHTMLElement('SELECT', false),
      new FakeHTMLElement('DIV', true),
    ];
    for (const target of editableTargets) {
      const { ev, preventDefault, stopPropagation } = makeShortcutEvent(target);
      onKeydown(ev);
      expect(preventDefault).not.toHaveBeenCalled();
      expect(stopPropagation).not.toHaveBeenCalled();
    }
    expect(mock.sendMessage).not.toHaveBeenCalled();

    // Non-editable HTMLElement target dispatches APPLY_PRESET
    const divEvent = makeShortcutEvent(new FakeHTMLElement('DIV', false));
    onKeydown(divEvent.ev);
    expect(divEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(divEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenLastCalledWith({
      type: 'APPLY_PRESET',
      presetId: presets[0].id,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
    });

    // Non-HTMLElement / null target also dispatches APPLY_PRESET
    const nullEvent = makeShortcutEvent(null);
    onKeydown(nullEvent.ev);
    expect(nullEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(nullEvent.stopPropagation).toHaveBeenCalledTimes(1);
    expect(mock.sendMessage).toHaveBeenCalledTimes(2);
  });
});
