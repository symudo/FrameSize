import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import type { Preset, ScreenWorkArea, ViewportMetrics } from '../src/shared/types';
import { STORAGE_KEYS } from '../src/shared/storage';

interface MockEnvOptions {
  presets?: Preset[];
  settings?: typeof DEFAULT_SETTINGS;
  syncEnabled?: boolean;
  window?: Partial<chrome.windows.Window>;
  tabId?: number;
  tabUrl?: string;
  zoom?: number;
  restricted?: boolean;
  metricsUnavailable?: boolean;
  workArea?: ScreenWorkArea;
  cachedScreen?: ScreenWorkArea;
  cachedOverhead?: { dx: number; dy: number };
  autoZoomMap?: Record<string, number>;
  refinementError?: { dx: number; dy: number };
}

function createMockChromeEnv(opts: MockEnvOptions = {}) {
  const workArea: ScreenWorkArea = opts.workArea ?? {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };
  const overhead = { dx: 16, dy: 88 };
  const tabId = opts.tabId ?? 101;
  let currentZoom = opts.zoom ?? 1;
  let metricsUnavailable = Boolean(opts.restricted || opts.metricsUnavailable);
  let winState: chrome.windows.Window = {
    id: 1,
    focused: true,
    alwaysOnTop: false,
    incognito: false,
    type: 'normal',
    state: 'normal',
    width: 1296,
    height: 808,
    left: 100,
    top: 100,
    tabs: [
      {
        id: tabId,
        active: true,
        windowId: 1,
        ...(opts.tabUrl !== undefined ? { url: opts.tabUrl } : {}),
      } as chrome.tabs.Tab,
    ],
    ...opts.window,
  };

  const sessionStore: Record<string, unknown> = {};
  if (opts.cachedScreen) sessionStore.framesize_screen_cache = opts.cachedScreen;
  if (opts.cachedOverhead) sessionStore.framesize_overhead_cache = opts.cachedOverhead;
  if (opts.autoZoomMap) {
    for (const [tid, z] of Object.entries(opts.autoZoomMap)) {
      sessionStore[`framesize_auto_zoom_tab_${tid}`] = z;
    }
  }

  const presets: Preset[] = opts.presets ?? [
    {
      id: 'p1',
      title: 'Desktop',
      width: 1024,
      height: 768,
      target: 'viewport',
      icon: 'desktop',
      alignment: 'center',
    },
  ];
  const settings = { ...DEFAULT_SETTINGS, syncEnabled: opts.syncEnabled ?? false, ...(opts.settings ?? {}) };

  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: settings.syncEnabled,
    [STORAGE_KEYS.PRESETS]: presets,
    [STORAGE_KEYS.SETTINGS]: settings,
  };

  const callOrder: string[] = [];
  let queryCountAfterUpdate = 0;
  let updateCount = 0;

  let commandListener: ((command: string) => Promise<void> | void) | null = null;
  type TabUpdatedListener = (
    updatedTabId: number,
    changeInfo: chrome.tabs.TabChangeInfo,
    tab?: chrome.tabs.Tab
  ) => void;
  type TabRemovedListener = (removedTabId: number) => void;
  const tabUpdatedListeners = new Set<TabUpdatedListener>();
  const tabRemovedListeners = new Set<TabRemovedListener>();

  const localGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
    callOrder.push('storage.local.get');
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = localStore[k];
      return out;
    }
    if (typeof keys === 'string') {
      return { [keys]: localStore[keys] };
    }
    return { ...localStore };
  });

  const localSet = vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
    callOrder.push('storage.local.set');
    Object.assign(localStore, items);
  });

  const sessionGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
    callOrder.push('storage.session.get');
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = sessionStore[k];
      return out;
    }
    if (typeof keys === 'string') {
      return { [keys]: sessionStore[keys] };
    }
    return { ...sessionStore };
  });

  const sessionSet = vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
    callOrder.push(`storage.session.set:${Object.keys(items).sort().join(',')}`);
    Object.assign(sessionStore, items);
  });

  const sessionRemove = vi.fn().mockImplementation(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    callOrder.push(`storage.session.remove:${list.sort().join(',')}`);
    for (const k of list) {
      delete sessionStore[k];
    }
  });

  const windowsGet = vi.fn().mockImplementation(async () => {
    callOrder.push('windows.get');
    return { ...winState };
  });

  const windowsGetLastFocused = vi.fn().mockImplementation(async () => {
    callOrder.push('windows.getLastFocused');
    return { ...winState };
  });

  const windowsUpdate = vi.fn().mockImplementation(async (_id: number, info: chrome.windows.UpdateInfo) => {
    callOrder.push('windows.update');
    updateCount++;
    winState = {
      ...winState,
      width: info.width ?? winState.width,
      height: info.height ?? winState.height,
      left: info.left ?? winState.left,
      top: info.top ?? winState.top,
      state: info.state ?? winState.state,
    };
    return { ...winState };
  });

  const tabsSendMessage = vi.fn().mockImplementation(async (_tid: number, msg: { type: string }) => {
    callOrder.push(`tabs.sendMessage:${msg.type}`);
    if (msg.type === 'QUERY_PAGE_METRICS') {
      if (metricsUnavailable) {
        throw new Error(
          opts.restricted ? 'Cannot access chrome:// URL' : 'Could not establish connection'
        );
      }
      let innerWidth = Math.round(((winState.width ?? 1280) - overhead.dx) / currentZoom);
      let innerHeight = Math.round(((winState.height ?? 800) - overhead.dy) / currentZoom);
      if (updateCount === 1 && queryCountAfterUpdate === 0 && opts.refinementError) {
        innerWidth -= opts.refinementError.dx;
        innerHeight -= opts.refinementError.dy;
      }
      if (updateCount >= 1) {
        queryCountAfterUpdate++;
      }
      const metrics: ViewportMetrics = {
        innerWidth,
        innerHeight,
        screen: workArea,
      };
      return metrics;
    }
    return { ok: true };
  });

  const tabsReload = vi.fn().mockImplementation(async (_tid: number) => {
    callOrder.push('tabs.reload');
  });

  const tabsOnUpdatedAddListener = vi.fn((fn: TabUpdatedListener) => {
    tabUpdatedListeners.add(fn);
  });

  const tabsOnUpdatedRemoveListener = vi.fn((fn: TabUpdatedListener) => {
    tabUpdatedListeners.delete(fn);
  });

  const tabsOnRemovedAddListener = vi.fn((fn: TabRemovedListener) => {
    tabRemovedListeners.add(fn);
  });

  const tabsOnRemovedRemoveListener = vi.fn((fn: TabRemovedListener) => {
    tabRemovedListeners.delete(fn);
  });

  const tabsGetZoom = vi.fn().mockImplementation(async () => {
    callOrder.push('tabs.getZoom');
    return currentZoom;
  });

  const tabsSetZoom = vi.fn().mockImplementation(async (_tid: number, z: number) => {
    callOrder.push(`tabs.setZoom:${z}`);
    currentZoom = z;
  });

  const displayGetInfo = vi.fn().mockImplementation(async () => {
    callOrder.push('system.display.getInfo');
    return [
      {
        isPrimary: true,
        isEnabled: true,
        bounds: {
          left: workArea.availLeft,
          top: workArea.availTop,
          width: workArea.availWidth,
          height: workArea.availHeight,
        },
        workArea: {
          left: workArea.availLeft,
          top: workArea.availTop,
          width: workArea.availWidth,
          height: workArea.availHeight,
        },
        displayZoomFactor: workArea.systemDpr ?? 1,
      },
    ];
  });

  const chromeMock = {
    storage: {
      local: { get: localGet, set: localSet },
      session: { get: sessionGet, set: sessionSet, remove: sessionRemove },
    },
    windows: {
      get: windowsGet,
      getLastFocused: windowsGetLastFocused,
      update: windowsUpdate,
      create: vi.fn(),
      onRemoved: { addListener: vi.fn() },
    },
    tabs: {
      sendMessage: tabsSendMessage,
      getZoom: tabsGetZoom,
      setZoom: tabsSetZoom,
      reload: tabsReload,
      onUpdated: {
        addListener: tabsOnUpdatedAddListener,
        removeListener: tabsOnUpdatedRemoveListener,
      },
      onRemoved: {
        addListener: tabsOnRemovedAddListener,
        removeListener: tabsOnRemovedRemoveListener,
      },
    },
    system: {
      display: { getInfo: displayGetInfo },
    },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    commands: {
      onCommand: {
        addListener: vi.fn((fn: (cmd: string) => Promise<void> | void) => {
          commandListener = fn;
        }),
      },
    },
  };

  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = chromeMock;

  return {
    chromeMock,
    sessionStore,
    callOrder,
    getCommandListener: () => commandListener,
    setMetricsUnavailable: (value: boolean) => {
      metricsUnavailable = value;
    },
    emitTabUpdated: (updatedTabId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      for (const fn of Array.from(tabUpdatedListeners)) {
        fn(updatedTabId, changeInfo);
      }
    },
    emitTabRemoved: (removedTabId: number) => {
      for (const fn of Array.from(tabRemovedListeners)) {
        fn(removedTabId);
      }
    },
    getActiveTabUpdatedListenerCount: () => tabUpdatedListeners.size,
    getActiveTabRemovedListenerCount: () => tabRemovedListeners.size,
    spies: {
      localGet,
      sessionGet,
      sessionSet,
      windowsGet,
      windowsGetLastFocused,
      windowsUpdate,
      tabsSendMessage,
      tabsGetZoom,
      tabsSetZoom,
      tabsReload,
      tabsOnUpdatedAddListener,
      tabsOnUpdatedRemoveListener,
      tabsOnRemovedAddListener,
      tabsOnRemovedRemoveListener,
      displayGetInfo,
    },
  };
}

describe('background IPC deduplication and parallelization', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('apply-preset-* command reads storage once and skips duplicate post-resize queries', async () => {
    const env = createMockChromeEnv();
    vi.resetModules();
    await import('../src/background/index');

    const listener = env.getCommandListener();
    expect(listener).toBeTypeOf('function');
    await listener!('apply-preset-1');

    // Storage read only once (previously 3 times: onCommand -> applyPresetById -> applyResize)
    expect(env.spies.localGet).toHaveBeenCalledTimes(1);
    // Session state read once in a single batched multi-key get
    expect(env.spies.sessionGet).toHaveBeenCalledTimes(1);
    // Active window fetched once (no trailing getCurrentDimensions)
    expect(env.spies.windowsGetLastFocused).toHaveBeenCalledTimes(1);
    // Zoom fetched once (no trailing getCurrentDimensions)
    expect(env.spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    // Display info fetched once
    expect(env.spies.displayGetInfo).toHaveBeenCalledTimes(1);
    // QUERY_PAGE_METRICS: 1 pre-resize + 1 post-resize (no 2nd post-resize since no refinement, no 3rd from getCurrentDimensions)
    const metricCalls = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'QUERY_PAGE_METRICS'
    );
    expect(metricCalls).toHaveLength(2);
    // Tooltip still notified
    const tooltipCalls = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'SHOW_TOOLTIP_HINT'
    );
    expect(tooltipCalls).toHaveLength(1);
  });

  it('APPLY_PRESET message reads storage once and returns exact CurrentDimensions directly', async () => {
    const env = createMockChromeEnv();
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const dims = (await handleMessage({
      type: 'APPLY_PRESET',
      presetId: 'p1',
      windowId: 1,
    })) as {
      windowId: number;
      windowWidth: number;
      windowHeight: number;
      viewportWidth: number | null;
      viewportHeight: number | null;
      zoom: number;
      canUndo: boolean;
      isRestrictedPage: boolean;
    };

    expect(env.spies.localGet).toHaveBeenCalledTimes(1);
    expect(env.spies.sessionGet).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    expect(env.spies.displayGetInfo).toHaveBeenCalledTimes(1);

    expect(dims.windowId).toBe(1);
    expect(dims.windowWidth).toBe(1040); // 1024 + 16
    expect(dims.windowHeight).toBe(856); // 768 + 88
    expect(dims.viewportWidth).toBe(1024);
    expect(dims.viewportHeight).toBe(768);
    expect(dims.zoom).toBe(1);
    expect(dims.canUndo).toBe(true);
    expect(dims.isRestrictedPage).toBe(false);
  });

  it('applyResize runs a second post-resize queryTabMetrics only when viewport refinement updates the window', async () => {
    const env = createMockChromeEnv({ refinementError: { dx: 6, dy: 4 } });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    await applyResize({
      width: 1024,
      height: 768,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    // 1 initial update + 1 refinement update
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(2);
    // 1 pre-resize + 1 afterMetrics + 1 after refinement
    const metricCalls = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'QUERY_PAGE_METRICS'
    );
    expect(metricCalls).toHaveLength(3);
  });

  it('resolveWorkArea skips setCachedScreen when resolved work area matches cached value', async () => {
    const cached: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      systemDpr: 1,
    };
    const env = createMockChromeEnv({ workArea: cached, cachedScreen: cached });
    vi.resetModules();
    const { resolveWorkArea } = await import('../src/background/index');

    const resolved = await resolveWorkArea({
      id: 1,
      left: 100,
      top: 100,
      width: 1200,
      height: 800,
    } as chrome.windows.Window);

    expect(resolved).toEqual(cached);
    expect(env.spies.sessionSet).not.toHaveBeenCalled();
  });

  it('preserves autoZoomOversized save-before-setZoom and restore-before-setZoom order', async () => {
    const smallWorkArea: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1280,
      availHeight: 720,
      systemDpr: 1.5,
    };
    const env = createMockChromeEnv({
      workArea: smallWorkArea,
      settings: { ...DEFAULT_SETTINGS, autoZoomOversized: true },
      zoom: 1,
    });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    // Step 1: Oversized viewport triggers auto-zoom save BEFORE setTabZoom
    const oversizedDims = await applyResize({
      width: 1920,
      height: 1080,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    expect(oversizedDims.autoZoomApplied).toBe(true);
    expect(oversizedDims.zoom).toBeLessThan(1);
    const saveIdx = env.callOrder.findIndex(
      (c) => c.startsWith('storage.session.set:') && c.includes('framesize_auto_zoom_tab_101')
    );
    const setZoomIdx = env.callOrder.findIndex((c) => c.startsWith('tabs.setZoom:'));
    expect(saveIdx).toBeGreaterThan(-1);
    expect(setZoomIdx).toBeGreaterThan(saveIdx);

    // Step 2: Normal viewport removes auto-zoom origin BEFORE restoring zoom
    env.callOrder.length = 0;
    const normalDims = await applyResize({
      width: 800,
      height: 500,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    expect(normalDims.autoZoomApplied).toBe(false);
    expect(normalDims.zoom).toBe(1);
    const popIdx = env.callOrder.findIndex(
      (c) => c.startsWith('storage.session.remove:') && c.includes('framesize_auto_zoom_tab_101')
    );
    const restoreZoomIdx = env.callOrder.findIndex((c) => c === 'tabs.setZoom:1');
    expect(popIdx).toBeGreaterThan(-1);
    expect(restoreZoomIdx).toBeGreaterThan(popIdx);
  });

  it('rotateCurrentWindow fetches window, tab metrics, zoom, display, and session once before resizing', async () => {
    const env = createMockChromeEnv({
      window: { width: 916, height: 688 },
    });
    vi.resetModules();
    const { rotateCurrentWindow } = await import('../src/background/index');

    const dims = await rotateCurrentWindow(undefined, 1);

    // Pre-resize fetches happen exactly once (not duplicated by getCurrentDimensions + applyResize)
    expect(env.spies.windowsGet).toHaveBeenCalledTimes(2); // 1 in rotateCurrentWindow + 1 in verifyAndCorrectPosition
    expect(env.spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    expect(env.spies.displayGetInfo).toHaveBeenCalledTimes(1);
    expect(env.spies.sessionGet).toHaveBeenCalledTimes(1);
    expect(env.spies.localGet).toHaveBeenCalledTimes(1);

    // Viewport rotated from 900x600 -> 600x900
    expect(dims.viewportWidth).toBe(600);
    expect(dims.viewportHeight).toBe(900);
    expect(dims.canUndo).toBe(true);
  });

  it('degrades gracefully on restricted pages without extra metric queries', async () => {
    const env = createMockChromeEnv({ restricted: true });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const dims = await applyResize({
      width: 1000,
      height: 700,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    expect(dims.isRestrictedPage).toBe(true);
    expect(dims.viewportWidth).toBeNull();
    expect(dims.viewportHeight).toBeNull();
    expect(dims.windowWidth).toBe(1016); // 1000 + default dx 16
    expect(dims.windowHeight).toBe(788); // 700 + default dy 88
    const metricCalls = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'QUERY_PAGE_METRICS'
    );
    expect(metricCalls).toHaveLength(1);
  });
});

describe('background reload recovery and uninjected auto-zoom', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('applies oversized auto-zoom on uninjected https tabs and reports needs-reload', async () => {
    const smallWorkArea: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1280,
      availHeight: 720,
      systemDpr: 1.5,
    };
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
      workArea: smallWorkArea,
      settings: { ...DEFAULT_SETTINGS, autoZoomOversized: true },
      zoom: 1,
    });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const dims = await applyResize({
      width: 1920,
      height: 1080,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    expect(env.spies.tabsSetZoom).toHaveBeenCalledTimes(1);
    expect(dims.pageStatus).toBe('needs-reload');
    expect(dims.isRestrictedPage).toBe(false);
    expect(dims.autoZoomApplied).toBe(true);
    expect(dims.zoom).toBeLessThan(1);
  });

  it('skips auto-zoom on chrome:// tabs when QUERY_PAGE_METRICS fails and reports restricted', async () => {
    const smallWorkArea: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1280,
      availHeight: 720,
      systemDpr: 1.5,
    };
    const env = createMockChromeEnv({
      tabUrl: 'chrome://extensions',
      metricsUnavailable: true,
      workArea: smallWorkArea,
      settings: { ...DEFAULT_SETTINGS, autoZoomOversized: true },
      zoom: 1,
    });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const dims = await applyResize({
      width: 1920,
      height: 1080,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });

    expect(env.spies.tabsSetZoom).not.toHaveBeenCalled();
    expect(dims.pageStatus).toBe('restricted');
    expect(dims.isRestrictedPage).toBe(true);
    expect(dims.autoZoomApplied).toBe(false);
    expect(dims.zoom).toBe(1);
  });

  it('RELOAD_ACTIVE_TAB waits for matching onUpdated complete before querying metrics and cleans up listeners', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    // Module registration adds 1 permanent tabs.onRemoved listener (clearTabAutoZoomOrigin)
    const baselineRemovedCount = env.getActiveTabRemovedListenerCount();
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);

    const reloadPromise = handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    }) as Promise<{
      pageStatus: string;
      isRestrictedPage: boolean;
      viewportWidth: number | null;
      viewportHeight: number | null;
    }>;

    await vi.advanceTimersByTimeAsync(0);

    expect(env.spies.tabsReload).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsReload).toHaveBeenCalledWith(101);
    expect(env.spies.tabsOnUpdatedAddListener).toHaveBeenCalledTimes(1);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(1);
    expect(env.spies.tabsSendMessage).not.toHaveBeenCalled();

    // Non-matching events must not prematurely resolve the waiter or trigger metric queries
    env.emitTabUpdated(999, { status: 'complete' });
    env.emitTabUpdated(101, { status: 'loading' });
    await vi.advanceTimersByTimeAsync(0);

    expect(env.spies.tabsOnUpdatedRemoveListener).not.toHaveBeenCalled();
    expect(env.getActiveTabUpdatedListenerCount()).toBe(1);
    expect(env.spies.tabsSendMessage).not.toHaveBeenCalled();

    // Content script becomes reachable only once the matching tab finishes loading
    env.callOrder.push('event:tabUpdated.complete');
    env.setMetricsUnavailable(false);
    env.emitTabUpdated(101, { status: 'complete' });

    const dims = await reloadPromise;

    const reloadIdx = env.callOrder.indexOf('tabs.reload');
    const completeIdx = env.callOrder.indexOf('event:tabUpdated.complete');
    const firstMetricsIdx = env.callOrder.indexOf('tabs.sendMessage:QUERY_PAGE_METRICS');
    expect(reloadIdx).toBeGreaterThan(-1);
    expect(completeIdx).toBeGreaterThan(reloadIdx);
    expect(firstMetricsIdx).toBeGreaterThan(completeIdx);

    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledWith(
      env.spies.tabsOnUpdatedAddListener.mock.calls[0][0]
    );
    expect(env.spies.tabsOnRemovedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);
    expect(env.getActiveTabRemovedListenerCount()).toBe(baselineRemovedCount);

    expect(dims.pageStatus).toBe('ready');
    expect(dims.isRestrictedPage).toBe(false);
    expect(dims.viewportWidth).toBe(1280);
    expect(dims.viewportHeight).toBe(720);
  });

  it('RELOAD_ACTIVE_TAB skips chrome:// tabs without calling tabs.reload or registering listeners', async () => {
    const env = createMockChromeEnv({
      tabUrl: 'chrome://extensions',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const baselineRemovedCount = env.getActiveTabRemovedListenerCount();

    const dims = (await handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    })) as {
      pageStatus: string;
      isRestrictedPage: boolean;
    };

    expect(env.spies.tabsReload).not.toHaveBeenCalled();
    expect(env.spies.tabsOnUpdatedAddListener).not.toHaveBeenCalled();
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);
    expect(env.getActiveTabRemovedListenerCount()).toBe(baselineRemovedCount);
    expect(dims.pageStatus).toBe('restricted');
    expect(dims.isRestrictedPage).toBe(true);
  });

  it('RELOAD_ACTIVE_TAB cancels waiter and removes both listeners when tabs.reload rejects', async () => {
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const baselineRemovedCount = env.getActiveTabRemovedListenerCount();
    env.spies.tabsReload.mockRejectedValueOnce(new Error('Tab reload failed'));

    await expect(
      handleMessage({
        type: 'RELOAD_ACTIVE_TAB',
        windowId: 1,
      })
    ).rejects.toThrow('Tab reload failed');

    expect(env.spies.tabsOnUpdatedAddListener).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledWith(
      env.spies.tabsOnUpdatedAddListener.mock.calls[0][0]
    );
    expect(env.spies.tabsOnRemovedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);
    expect(env.getActiveTabRemovedListenerCount()).toBe(baselineRemovedCount);
  });

  it('RELOAD_ACTIVE_TAB removes both listeners immediately when the tab is removed mid-reload', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const baselineRemovedCount = env.getActiveTabRemovedListenerCount();

    let settled = false;
    const reloadPromise = handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    }).then((res) => {
      settled = true;
      return res;
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(1);
    expect(env.spies.tabsOnUpdatedRemoveListener).not.toHaveBeenCalled();

    // Fire onRemoved and flush only 0ms (far below the 6000ms timeout) to prove onRemoved performs cleanup
    env.emitTabRemoved(101);
    await vi.advanceTimersByTimeAsync(0);

    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsOnRemovedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);
    expect(env.getActiveTabRemovedListenerCount()).toBe(baselineRemovedCount);

    // Advance only the 5 x 150ms post-waiter poll window (750ms << 6000ms) so the promise settles
    await vi.advanceTimersByTimeAsync(750);
    expect(settled).toBe(true);
    await reloadPromise;
  });

  it('RELOAD_ACTIVE_TAB falls back after 6000ms timeout and cleans up listeners when complete never fires', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const baselineRemovedCount = env.getActiveTabRemovedListenerCount();

    const reloadPromise = handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    }) as Promise<{ pageStatus: string }>;

    await vi.advanceTimersByTimeAsync(5999);
    expect(env.spies.tabsOnUpdatedRemoveListener).not.toHaveBeenCalled();
    expect(env.spies.tabsOnRemovedRemoveListener).not.toHaveBeenCalled();
    expect(env.getActiveTabUpdatedListenerCount()).toBe(1);
    expect(env.spies.tabsSendMessage).not.toHaveBeenCalled();

    env.setMetricsUnavailable(false);
    await vi.advanceTimersByTimeAsync(1);
    const dims = await reloadPromise;

    expect(env.spies.tabsOnUpdatedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.spies.tabsOnRemovedRemoveListener).toHaveBeenCalledTimes(1);
    expect(env.getActiveTabUpdatedListenerCount()).toBe(0);
    expect(env.getActiveTabRemovedListenerCount()).toBe(baselineRemovedCount);
    expect(dims.pageStatus).toBe('ready');
  });

  it('RELOAD_ACTIVE_TAB polls QUERY_PAGE_METRICS every 150ms after complete and stops early once ready', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const countMetricCalls = () =>
      env.spies.tabsSendMessage.mock.calls.filter((c) => c[1]?.type === 'QUERY_PAGE_METRICS').length;

    const reloadPromise = handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    }) as Promise<{ pageStatus: string }>;

    await vi.advanceTimersByTimeAsync(0);
    env.emitTabUpdated(101, { status: 'complete' });

    // Poll #1 runs immediately after complete
    await vi.advanceTimersByTimeAsync(0);
    expect(countMetricCalls()).toBe(1);

    // Poll #2 waits the full 150ms interval
    await vi.advanceTimersByTimeAsync(149);
    expect(countMetricCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(countMetricCalls()).toBe(2);

    // Content script becomes ready before poll #3; loop exits early without remaining polls
    env.setMetricsUnavailable(false);
    await vi.advanceTimersByTimeAsync(150);
    const dims = await reloadPromise;

    expect(dims.pageStatus).toBe('ready');
    // 3 poll attempts + 1 final getCurrentDimensions query
    expect(countMetricCalls()).toBe(4);
  });

  it('RELOAD_ACTIVE_TAB caps post-complete polling at 6 attempts (5 x 150ms) when metrics stay unavailable', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      tabUrl: 'https://example.com',
      metricsUnavailable: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const countMetricCalls = () =>
      env.spies.tabsSendMessage.mock.calls.filter((c) => c[1]?.type === 'QUERY_PAGE_METRICS').length;

    const reloadPromise = handleMessage({
      type: 'RELOAD_ACTIVE_TAB',
      windowId: 1,
    }) as Promise<{ pageStatus: string }>;

    await vi.advanceTimersByTimeAsync(0);
    env.emitTabUpdated(101, { status: 'complete' });

    await vi.advanceTimersByTimeAsync(0);
    expect(countMetricCalls()).toBe(1);

    for (let attempt = 2; attempt <= 5; attempt++) {
      await vi.advanceTimersByTimeAsync(150);
      expect(countMetricCalls()).toBe(attempt);
    }

    // 6th attempt runs at 750ms, exits loop without another sleep, then getCurrentDimensions runs 1 query
    await vi.advanceTimersByTimeAsync(150);
    const dims = await reloadPromise;

    expect(countMetricCalls()).toBe(7);
    expect(dims.pageStatus).toBe('needs-reload');
  });
});
