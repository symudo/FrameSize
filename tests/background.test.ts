import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import type { Preset, ScreenWorkArea, ViewportMetrics } from '../src/shared/types';
import { STORAGE_KEYS } from '../src/shared/storage';

interface MockWindowSpec {
  id: number;
  type: chrome.windows.windowTypeEnum;
  focused: boolean;
  width: number;
  height: number;
  left: number;
  top: number;
  tabId: number;
  overhead?: { dx: number; dy: number };
  zoom?: number;
}

interface MockEnvOptions {
  presets?: Preset[];
  settings?: typeof DEFAULT_SETTINGS;
  syncEnabled?: boolean;
  window?: Partial<chrome.windows.Window>;
  windows?: MockWindowSpec[];
  tabId?: number;
  tabUrl?: string;
  zoom?: number;
  restricted?: boolean;
  metricsUnavailable?: boolean;
  workArea?: ScreenWorkArea;
  cachedScreen?: ScreenWorkArea;
  cachedOverhead?: { dx: number; dy: number };
  popOutOverhead?: { dx: number; dy: number };
  autoZoomMap?: Record<string, number>;
  refinementError?: { dx: number; dy: number };
  horizontalOverflowPx?: number;
  overflowHighlightActive?: boolean;
  overflowMatchCount?: number;
  overflowMatchCountOnToggle?: number;
}

function createMockChromeEnv(opts: MockEnvOptions = {}) {
  const workArea: ScreenWorkArea = opts.workArea ?? {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };
  const defaultOverhead = { dx: 16, dy: 88 };
  const popOutOverhead = opts.popOutOverhead ?? { dx: 16, dy: 40 };
  let metricsUnavailable = Boolean(opts.restricted || opts.metricsUnavailable);
  let currentOverflowPx = opts.horizontalOverflowPx ?? 0;
  let currentOverflowHighlightActive = opts.overflowHighlightActive ?? false;
  let currentOverflowMatchCount = opts.overflowMatchCount;

  const windowsMap = new Map<number, chrome.windows.Window>();
  const overheadByWinId = new Map<number, { dx: number; dy: number }>();
  const windowIdByTabId = new Map<number, number>();
  const zoomByTabId = new Map<number, number>();

  if (opts.windows) {
    for (const spec of opts.windows) {
      windowsMap.set(spec.id, {
        id: spec.id,
        focused: spec.focused,
        alwaysOnTop: false,
        incognito: false,
        type: spec.type,
        state: 'normal',
        width: spec.width,
        height: spec.height,
        left: spec.left,
        top: spec.top,
        tabs: [
          {
            id: spec.tabId,
            active: true,
            windowId: spec.id,
            url: 'https://example.com',
          } as chrome.tabs.Tab,
        ],
      });
      overheadByWinId.set(spec.id, spec.overhead ?? defaultOverhead);
      windowIdByTabId.set(spec.tabId, spec.id);
      zoomByTabId.set(spec.tabId, spec.zoom ?? opts.zoom ?? 1);
    }
  } else {
    const tabId = opts.tabId ?? 101;
    const singleWin: chrome.windows.Window = {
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
    const winId = singleWin.id ?? 1;
    windowsMap.set(winId, singleWin);
    overheadByWinId.set(winId, defaultOverhead);
    windowIdByTabId.set(tabId, winId);
    zoomByTabId.set(tabId, opts.zoom ?? 1);
  }

  let nextWindowId = Math.max(...windowsMap.keys(), 10) + 1;
  const cloneWindow = (win: chrome.windows.Window): chrome.windows.Window => ({
    ...win,
    tabs: win.tabs ? win.tabs.map((t) => ({ ...t })) : undefined,
  });

  const sessionStore: Record<string, unknown> = {};
  if (opts.cachedScreen) sessionStore.framesize_screen_cache = opts.cachedScreen;
  if (opts.cachedOverhead) sessionStore.framesize_overhead_cache = { ...opts.cachedOverhead };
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

  let commandListener: ((command: string, tab?: chrome.tabs.Tab) => Promise<void> | void) | null = null;
  let messageListener:
    | ((
        msg: { type: string },
        sender: unknown,
        sendResponse: (res: unknown) => void
      ) => boolean | void)
    | null = null;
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

  const windowsGet = vi.fn().mockImplementation(async (windowId: number) => {
    callOrder.push('windows.get');
    const win = windowsMap.get(windowId);
    if (!win) {
      throw new Error(`No window with id: ${windowId}`);
    }
    return cloneWindow(win);
  });

  const windowsGetLastFocused = vi
    .fn()
    .mockImplementation(async (queryInfo?: chrome.windows.QueryOptions) => {
      callOrder.push('windows.getLastFocused');
      const all = Array.from(windowsMap.values());
      const allowed = queryInfo?.windowTypes;
      const filtered = allowed
        ? all.filter((w) => w.type !== undefined && allowed.includes(w.type))
        : all;
      const match = filtered.find((w) => w.focused) ?? filtered[0];
      if (!match) {
        throw new Error('No matching window');
      }
      return cloneWindow(match);
    });

  const windowsUpdate = vi.fn().mockImplementation(async (windowId: number, info: chrome.windows.UpdateInfo) => {
    callOrder.push('windows.update');
    updateCount++;
    const win = windowsMap.get(windowId);
    if (!win) {
      throw new Error(`No window with id: ${windowId}`);
    }
    const updated: chrome.windows.Window = {
      ...win,
      width: info.width ?? win.width,
      height: info.height ?? win.height,
      left: info.left ?? win.left,
      top: info.top ?? win.top,
      state: info.state ?? win.state,
    };
    windowsMap.set(windowId, updated);
    return cloneWindow(updated);
  });

  const windowsCreate = vi.fn().mockImplementation(async (createData: chrome.windows.CreateData) => {
    callOrder.push('windows.create');
    const createdId = nextWindowId++;
    for (const w of windowsMap.values()) {
      w.focused = false;
    }

    let movedTab: chrome.tabs.Tab | undefined;
    if (createData.tabId !== undefined) {
      const oldWinId = windowIdByTabId.get(createData.tabId);
      if (oldWinId !== undefined) {
        const oldWin = windowsMap.get(oldWinId);
        if (oldWin?.tabs) {
          movedTab = oldWin.tabs.find((t) => t.id === createData.tabId);
          oldWin.tabs = oldWin.tabs.filter((t) => t.id !== createData.tabId);
        }
      }
      windowIdByTabId.set(createData.tabId, createdId);
    }

    const newTabId = createData.tabId ?? 900;
    const newTab: chrome.tabs.Tab = {
      ...(movedTab ?? ({ id: newTabId, url: 'https://example.com' } as chrome.tabs.Tab)),
      active: true,
      windowId: createdId,
    };
    if (!zoomByTabId.has(newTabId)) {
      zoomByTabId.set(newTabId, 1);
    }

    const created: chrome.windows.Window = {
      id: createdId,
      focused: createData.focused ?? true,
      alwaysOnTop: false,
      incognito: false,
      type: (createData.type as chrome.windows.windowTypeEnum) ?? 'popup',
      state: 'normal',
      width: createData.width ?? 800,
      height: createData.height ?? 600,
      left: createData.left ?? 100,
      top: createData.top ?? 100,
      tabs: [newTab],
    };
    windowsMap.set(createdId, created);
    overheadByWinId.set(createdId, popOutOverhead);
    return cloneWindow(created);
  });

  const tabsSendMessage = vi.fn().mockImplementation(async (tid: number, msg: { type: string }) => {
    callOrder.push(`tabs.sendMessage:${msg.type}`);
    if (msg.type === 'QUERY_PAGE_METRICS') {
      if (metricsUnavailable) {
        throw new Error(
          opts.restricted ? 'Cannot access chrome:// URL' : 'Could not establish connection'
        );
      }
      const winId = windowIdByTabId.get(tid);
      const win = winId !== undefined ? windowsMap.get(winId) : undefined;
      const oh = (winId !== undefined ? overheadByWinId.get(winId) : undefined) ?? defaultOverhead;
      const currentZoom = zoomByTabId.get(tid) ?? 1;
      let innerWidth = Math.round(((win?.width ?? 1280) - oh.dx) / currentZoom);
      let innerHeight = Math.round(((win?.height ?? 800) - oh.dy) / currentZoom);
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
        horizontalOverflowPx: currentOverflowPx,
        overflowHighlightActive: currentOverflowHighlightActive,
        ...(currentOverflowMatchCount !== undefined
          ? { overflowMatchCount: currentOverflowMatchCount }
          : {}),
      };
      return metrics;
    }
    if (msg.type === 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT') {
      if (opts.restricted) {
        throw new Error('Cannot access chrome:// URL');
      }
      const winId = windowIdByTabId.get(tid);
      const win = winId !== undefined ? windowsMap.get(winId) : undefined;
      const oh = (winId !== undefined ? overheadByWinId.get(winId) : undefined) ?? defaultOverhead;
      const currentZoom = zoomByTabId.get(tid) ?? 1;
      currentOverflowHighlightActive = currentOverflowPx > 0 ? !currentOverflowHighlightActive : false;
      if (opts.overflowMatchCountOnToggle !== undefined) {
        currentOverflowMatchCount = currentOverflowHighlightActive
          ? opts.overflowMatchCountOnToggle
          : 0;
      }
      return {
        innerWidth: Math.round(((win?.width ?? 1280) - oh.dx) / currentZoom),
        innerHeight: Math.round(((win?.height ?? 800) - oh.dy) / currentZoom),
        screen: workArea,
        horizontalOverflowPx: currentOverflowPx,
        overflowHighlightActive: currentOverflowHighlightActive,
        ...(currentOverflowMatchCount !== undefined
          ? { overflowMatchCount: currentOverflowMatchCount }
          : {}),
      } satisfies ViewportMetrics;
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

  const tabsGetZoom = vi.fn().mockImplementation(async (tid: number) => {
    callOrder.push('tabs.getZoom');
    return zoomByTabId.get(tid) ?? 1;
  });

  const tabsSetZoom = vi.fn().mockImplementation(async (tid: number, z: number) => {
    callOrder.push(`tabs.setZoom:${z}`);
    zoomByTabId.set(tid, z);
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
      create: windowsCreate,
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
      onMessage: {
        addListener: vi.fn(
          (
            fn: (
              msg: { type: string },
              sender: unknown,
              sendResponse: (res: unknown) => void
            ) => boolean | void
          ) => {
            messageListener = fn;
          }
        ),
      },
    },
    commands: {
      onCommand: {
        addListener: vi.fn((fn: (cmd: string, tab?: chrome.tabs.Tab) => Promise<void> | void) => {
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
    windowsMap,
    zoomByTabId,
    sessionStore,
    callOrder,
    getCommandListener: () => commandListener,
    getMessageListener: () => messageListener,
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
      sessionRemove,
      windowsGet,
      windowsGetLastFocused,
      windowsUpdate,
      windowsCreate,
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
    expect(dims.horizontalOverflowPx).toBe(0);
    expect(dims.overflowHighlightActive).toBe(false);
  });

  it('propagates horizontalOverflowPx and overflowHighlightActive in getCurrentDimensions and applyResize', async () => {
    const env = createMockChromeEnv({
      horizontalOverflowPx: 42,
      overflowHighlightActive: true,
    });
    vi.resetModules();
    const { getCurrentDimensions, applyResize } = await import('../src/background/index');

    const current = await getCurrentDimensions(undefined, false, 1);
    expect(current.horizontalOverflowPx).toBe(42);
    expect(current.overflowHighlightActive).toBe(true);

    const resized = await applyResize({
      width: 1024,
      height: 768,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });
    expect(resized.horizontalOverflowPx).toBe(42);
    expect(resized.overflowHighlightActive).toBe(true);
    expect(env.spies.tabsSendMessage).toHaveBeenCalledWith(101, { type: 'QUERY_PAGE_METRICS' });
  });

  it('routes TOGGLE_OVERFLOW_HIGHLIGHT to active tab and returns updated dimensions', async () => {
    const env = createMockChromeEnv({
      horizontalOverflowPx: 64,
      overflowHighlightActive: false,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const afterEnable = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as { horizontalOverflowPx: number; overflowHighlightActive: boolean };

    expect(env.spies.tabsSendMessage).toHaveBeenCalledWith(101, {
      type: 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT',
    });
    const queryCallsAfterEnable = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'QUERY_PAGE_METRICS'
    );
    expect(queryCallsAfterEnable).toHaveLength(0);
    expect(afterEnable.horizontalOverflowPx).toBe(64);
    expect(afterEnable.overflowHighlightActive).toBe(true);

    const afterDisable = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as { horizontalOverflowPx: number; overflowHighlightActive: boolean };

    const queryCallsAfterDisable = env.spies.tabsSendMessage.mock.calls.filter(
      (c) => c[1]?.type === 'QUERY_PAGE_METRICS'
    );
    expect(queryCallsAfterDisable).toHaveLength(0);
    expect(afterDisable.horizontalOverflowPx).toBe(64);
    expect(afterDisable.overflowHighlightActive).toBe(false);
  });

  it('ignores TOGGLE_PAGE_OVERFLOW_HIGHLIGHT in background runtime.onMessage guard', async () => {
    const env = createMockChromeEnv();
    vi.resetModules();
    await import('../src/background/index');

    const listener = env.getMessageListener();
    expect(listener).toBeTypeOf('function');
    const sendResponse = vi.fn();
    const result = listener!({ type: 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT' }, {}, sendResponse);

    expect(result).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('handles TOGGLE_OVERFLOW_HIGHLIGHT gracefully on restricted pages', async () => {
    createMockChromeEnv({
      restricted: true,
      horizontalOverflowPx: 30,
      overflowHighlightActive: false,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const dims = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as {
      isRestrictedPage: boolean;
      horizontalOverflowPx: number;
      overflowHighlightActive: boolean;
      overflowMatchCount?: number;
    };

    expect(dims.isRestrictedPage).toBe(true);
    expect(dims.horizontalOverflowPx).toBe(0);
    expect(dims.overflowHighlightActive).toBe(false);
    expect(dims.overflowMatchCount).toBe(0);
  });

  it('propagates overflowMatchCount, guards non-finite values, and preserves undefined for legacy content scripts', async () => {
    createMockChromeEnv({
      horizontalOverflowPx: 55,
      overflowHighlightActive: false,
      overflowMatchCount: 0,
      overflowMatchCountOnToggle: 4,
    });
    vi.resetModules();
    const { getCurrentDimensions, applyResize, handleMessage } = await import(
      '../src/background/index'
    );

    const initial = await getCurrentDimensions(undefined, false, 1);
    expect(initial.overflowMatchCount).toBe(0);

    const toggledOn = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as { overflowHighlightActive: boolean; overflowMatchCount?: number };
    expect(toggledOn.overflowHighlightActive).toBe(true);
    expect(toggledOn.overflowMatchCount).toBe(4);

    const resized = await applyResize({
      width: 1000,
      height: 700,
      target: 'viewport',
      alignment: 'keep',
      windowId: 1,
    });
    expect(resized.overflowHighlightActive).toBe(true);
    expect(resized.overflowMatchCount).toBe(4);

    // Non-finite numbers are sanitized to 0
    createMockChromeEnv({
      horizontalOverflowPx: Number.POSITIVE_INFINITY,
      overflowHighlightActive: true,
      overflowMatchCount: Number.NaN,
    });
    vi.resetModules();
    const bgNonFinite = await import('../src/background/index');
    const sanitized = await bgNonFinite.getCurrentDimensions(undefined, false, 1);
    expect(sanitized.horizontalOverflowPx).toBe(0);
    expect(sanitized.overflowMatchCount).toBe(0);

    // Legacy content script omitting overflowMatchCount preserves undefined when active
    createMockChromeEnv({
      horizontalOverflowPx: 42,
      overflowHighlightActive: true,
    });
    vi.resetModules();
    const bgLegacy = await import('../src/background/index');
    const legacyDims = await bgLegacy.getCurrentDimensions(undefined, false, 1);
    expect(legacyDims.overflowHighlightActive).toBe(true);
    expect(legacyDims.overflowMatchCount).toBeUndefined();
  });

  it('returns structured errorCode in runtime.onMessage error responses for known errors', async () => {
    const env = createMockChromeEnv({
      window: { id: undefined },
    });
    vi.resetModules();
    await import('../src/background/index');

    const listener = env.getMessageListener()!;

    const noWinRes = await new Promise<Record<string, unknown>>((resolve) => {
      listener({ type: 'CENTER_WINDOW' }, {}, (res) => resolve(res as Record<string, unknown>));
    });
    expect(noWinRes).toEqual({
      ok: false,
      error: 'No active browser window',
      errorCode: 'NO_ACTIVE_WINDOW',
    });

    const missingPresetRes = await new Promise<Record<string, unknown>>((resolve) => {
      listener(
        { type: 'APPLY_PRESET', presetId: 'does-not-exist' } as unknown as { type: string },
        {},
        (res) => resolve(res as Record<string, unknown>)
      );
    });
    expect(missingPresetRes).toEqual({
      ok: false,
      error: 'Preset not found: does-not-exist',
      errorCode: 'PRESET_NOT_FOUND',
    });
  });
});

const MULTI_WINDOW_PRESETS: Preset[] = [
  { id: 'p1', title: 'Preset 1', width: 800, height: 600, target: 'viewport', icon: 'desktop', alignment: 'center' },
  { id: 'p2', title: 'Preset 2', width: 900, height: 640, target: 'viewport', icon: 'desktop', alignment: 'center' },
  { id: 'p3', title: 'Preset 3', width: 1024, height: 768, target: 'viewport', icon: 'desktop', alignment: 'center' },
  { id: 'p4', title: 'Preset 4', width: 1200, height: 800, target: 'viewport', icon: 'desktop', alignment: 'center' },
];

describe('multi-window popup targeting and pop-out dimension reporting', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it.each([
    { label: 'with tab.windowId', passTab: true },
    { label: 'without tab argument', passTab: false },
  ])(
    'global commands operate on focused popup window ($label) without mutating unfocused normal window or normal overhead cache',
    async ({ passTab }) => {
      const normalOverhead = { dx: 16, dy: 88 };
      const env = createMockChromeEnv({
        presets: MULTI_WINDOW_PRESETS,
        cachedOverhead: normalOverhead,
        windows: [
          {
            id: 1,
            type: 'normal',
            focused: false,
            width: 1400,
            height: 900,
            left: 50,
            top: 40,
            tabId: 101,
            overhead: normalOverhead,
          },
          {
            id: 2,
            type: 'popup',
            focused: true,
            width: 616, // viewport 600
            height: 440, // viewport 400
            left: 20,
            top: 20,
            tabId: 202,
            overhead: { dx: 16, dy: 40 },
          },
        ],
      });

      vi.resetModules();
      await import('../src/background/index');

      const listener = env.getCommandListener();
      expect(listener).toBeTypeOf('function');
      const popupTab = passTab ? ({ id: 202, windowId: 2 } as chrome.tabs.Tab) : undefined;

      // apply-preset-1 through apply-preset-4
      const expectedPresetSizes: Array<[string, number, number]> = [
        ['apply-preset-1', 816, 640],
        ['apply-preset-2', 916, 680],
        ['apply-preset-3', 1040, 808],
        ['apply-preset-4', 1216, 840],
      ];
      for (const [cmd, expectedW, expectedH] of expectedPresetSizes) {
        await listener!(cmd, popupTab);
        expect(env.windowsMap.get(2)?.width).toBe(expectedW);
        expect(env.windowsMap.get(2)?.height).toBe(expectedH);
      }

      // rotate-window (viewport 1200x800 -> 800x1200): exceeds workArea maxContentH (1040 - 40 = 1000)
      // with default autoZoomOversized: true, so tab 202 auto-zooms to floor(1000/1200 * 100)/100 = 0.83
      // and window fits inside workArea at round(800*0.83)+16 = 680 x round(1200*0.83)+40 = 1036.
      await listener!('rotate-window', popupTab);
      expect(env.zoomByTabId.get(202)).toBe(0.83);
      expect(env.sessionStore.framesize_auto_zoom_tab_202).toBe(1);
      expect(env.windowsMap.get(2)?.width).toBe(680);
      expect(env.windowsMap.get(2)?.height).toBe(1036);

      // undo-resize restores popup window back to 1216x840, restores tab zoom to 1, and clears auto-zoom origin
      await listener!('undo-resize', popupTab);
      expect(env.windowsMap.get(2)?.width).toBe(1216);
      expect(env.windowsMap.get(2)?.height).toBe(840);
      expect(env.zoomByTabId.get(202)).toBe(1);
      expect(env.sessionStore.framesize_auto_zoom_tab_202).toBeUndefined();

      // center-window centers popup (1920 - 1216) / 2 = 352, (1040 - 840) / 2 = 100
      env.windowsMap.get(2)!.left = 10;
      env.windowsMap.get(2)!.top = 10;
      await listener!('center-window', popupTab);
      expect(env.windowsMap.get(2)?.left).toBe(352);
      expect(env.windowsMap.get(2)?.top).toBe(100);

      // Unfocused normal window was never mutated
      const updatedIds = env.spies.windowsUpdate.mock.calls.map((c) => c[0]);
      expect(updatedIds.every((id) => id === 2)).toBe(true);
      expect(env.windowsMap.get(1)?.width).toBe(1400);
      expect(env.windowsMap.get(1)?.height).toBe(900);
      expect(env.windowsMap.get(1)?.left).toBe(50);
      expect(env.windowsMap.get(1)?.top).toBe(40);
      expect(env.zoomByTabId.get(101)).toBe(1);

      // Normal-window overhead cache was never overwritten by popup metrics
      expect(env.sessionStore.framesize_overhead_cache).toEqual(normalOverhead);
    }
  );

  it('applyResize with popOut: true returns windowId and dimensions of the newly created popup window', async () => {
    const normalOverhead = { dx: 16, dy: 88 };
    const env = createMockChromeEnv({
      cachedOverhead: normalOverhead,
      popOutOverhead: { dx: 16, dy: 40 },
      windows: [
        {
          id: 1,
          type: 'normal',
          focused: true,
          width: 1400,
          height: 900,
          left: 50,
          top: 40,
          tabId: 101,
          overhead: normalOverhead,
        },
      ],
    });

    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const dims = await applyResize({
      width: 500,
      height: 700,
      target: 'viewport',
      alignment: 'center',
      popOut: true,
      windowId: 1,
    });

    expect(env.spies.windowsCreate).toHaveBeenCalledTimes(1);
    expect(dims.windowId).not.toBe(1);
    const createdWin = env.windowsMap.get(dims.windowId);
    expect(createdWin?.type).toBe('popup');
    expect(dims.windowWidth).toBe(516); // 500 + 16
    expect(dims.windowHeight).toBe(740); // 700 + 40
    expect(dims.viewportWidth).toBe(500);
    expect(dims.viewportHeight).toBe(700);
    // Normal-window overhead cache remains untouched
    expect(env.sessionStore.framesize_overhead_cache).toEqual(normalOverhead);
  });

  it('falls back cleanly when a stale windowId is provided and avoids mutating devtools windows', async () => {
    const env = createMockChromeEnv({
      presets: MULTI_WINDOW_PRESETS,
      windows: [
        {
          id: 3,
          type: 'devtools',
          focused: true,
          width: 600,
          height: 900,
          left: 0,
          top: 0,
          tabId: 303,
          overhead: { dx: 16, dy: 40 },
        },
        {
          id: 2,
          type: 'popup',
          focused: false,
          width: 716,
          height: 540,
          left: 100,
          top: 100,
          tabId: 202,
          overhead: { dx: 16, dy: 40 },
        },
      ],
    });

    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');
    const listener = env.getCommandListener();

    // Message with closed/stale windowId falls back to popup window (id: 2), not devtools (id: 3)
    const dims = (await handleMessage({
      type: 'GET_CURRENT_DIMENSIONS',
      windowId: 999,
    })) as { windowId: number; windowWidth: number; windowHeight: number };

    expect(dims.windowId).toBe(2);
    expect(dims.windowWidth).toBe(716);
    expect(dims.windowHeight).toBe(540);

    // Command with stale tab.windowId also falls back to popup window (id: 2), leaving devtools untouched
    await listener!('apply-preset-1', { id: 999, windowId: 999 } as chrome.tabs.Tab);
    expect(env.windowsMap.get(2)?.width).toBe(816);
    expect(env.windowsMap.get(2)?.height).toBe(640);
    expect(env.windowsMap.get(3)?.width).toBe(600);
    expect(env.windowsMap.get(3)?.height).toBe(900);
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

describe('UNDO_RESIZE, MAXIMIZE_WINDOW, and RESET_ZOOM handlers', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('UNDO_RESIZE restores normal bounds, restores tab zoom, clears matching auto-zoom origin, and notifies tooltip', async () => {
    const env = createMockChromeEnv({
      window: { width: 1000, height: 700, left: 200, top: 150, state: 'normal' },
      zoom: 0.75,
      autoZoomMap: { '101': 1 },
    });
    env.sessionStore.framesize_undo_win_1 = [
      {
        width: 1296,
        height: 808,
        left: 100,
        top: 100,
        state: 'normal',
        tabId: 101,
        zoom: 1,
      },
    ];
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const dims = (await handleMessage({
      type: 'UNDO_RESIZE',
      windowId: 1,
    })) as {
      windowWidth: number;
      windowHeight: number;
      zoom: number;
      canUndo: boolean;
    };

    expect(env.spies.tabsSetZoom).toHaveBeenCalledWith(101, 1);
    expect(env.zoomByTabId.get(101)).toBe(1);
    expect(env.spies.sessionRemove).toHaveBeenCalledWith(['framesize_auto_zoom_tab_101']);
    expect(env.sessionStore.framesize_auto_zoom_tab_101).toBeUndefined();
    expect(env.spies.windowsUpdate).toHaveBeenCalledWith(1, {
      width: 1296,
      height: 808,
      left: 100,
      top: 100,
    });
    expect(env.spies.tabsSendMessage).toHaveBeenCalledWith(101, {
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1296,
      windowHeight: 808,
    });
    expect(dims.windowWidth).toBe(1296);
    expect(dims.windowHeight).toBe(808);
    expect(dims.zoom).toBe(1);
    expect(dims.canUndo).toBe(false);
  });

  it.each(['maximized', 'fullscreen'] as const)(
    'UNDO_RESIZE restores %s window state directly without normal bounds update',
    async (targetState) => {
      const env = createMockChromeEnv({
        window: { width: 1024, height: 768, left: 100, top: 100, state: 'normal' },
      });
      env.sessionStore.framesize_undo_win_1 = [
        {
          width: 1920,
          height: 1040,
          left: 0,
          top: 0,
          state: targetState,
        },
      ];
      vi.resetModules();
      const { handleMessage } = await import('../src/background/index');

      const dims = (await handleMessage({
        type: 'UNDO_RESIZE',
        windowId: 1,
      })) as { canUndo: boolean };

      expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(1);
      expect(env.spies.windowsUpdate).toHaveBeenCalledWith(1, { state: targetState });
      expect(env.windowsMap.get(1)?.state).toBe(targetState);
      expect(env.spies.tabsSetZoom).not.toHaveBeenCalled();
      const tooltipCalls = env.spies.tabsSendMessage.mock.calls.filter(
        (c) => c[1]?.type === 'SHOW_TOOLTIP_HINT'
      );
      expect(tooltipCalls).toHaveLength(0);
      expect(dims.canUndo).toBe(false);
    }
  );

  it('UNDO_RESIZE is a no-op when the undo stack is empty', async () => {
    const env = createMockChromeEnv({
      window: { width: 1296, height: 808, left: 100, top: 100, state: 'normal' },
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const dims = (await handleMessage({
      type: 'UNDO_RESIZE',
      windowId: 1,
    })) as { windowWidth: number; windowHeight: number; canUndo: boolean };

    expect(env.spies.windowsUpdate).not.toHaveBeenCalled();
    expect(env.spies.tabsSetZoom).not.toHaveBeenCalled();
    expect(dims.windowWidth).toBe(1296);
    expect(dims.windowHeight).toBe(808);
    expect(dims.canUndo).toBe(false);
  });

  it('MAXIMIZE_WINDOW toggles between normal and maximized states and captures undo snapshots', async () => {
    const env = createMockChromeEnv({
      window: { width: 1296, height: 808, left: 100, top: 100, state: 'normal' },
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    // First toggle: normal -> maximized
    const afterMaximize = (await handleMessage({
      type: 'MAXIMIZE_WINDOW',
      windowId: 1,
    })) as { canUndo: boolean };

    expect(env.spies.windowsUpdate).toHaveBeenCalledWith(1, { state: 'maximized' });
    expect(env.windowsMap.get(1)?.state).toBe('maximized');
    expect(afterMaximize.canUndo).toBe(true);
    expect(env.sessionStore.framesize_undo_win_1).toEqual([
      expect.objectContaining({
        width: 1296,
        height: 808,
        left: 100,
        top: 100,
        state: 'normal',
      }),
    ]);

    // Second toggle: maximized -> normal
    const afterRestore = (await handleMessage({
      type: 'MAXIMIZE_WINDOW',
      windowId: 1,
    })) as { canUndo: boolean };

    expect(env.spies.windowsUpdate).toHaveBeenLastCalledWith(1, { state: 'normal' });
    expect(env.windowsMap.get(1)?.state).toBe('normal');
    expect(afterRestore.canUndo).toBe(true);
    expect(env.sessionStore.framesize_undo_win_1).toHaveLength(2);
    expect((env.sessionStore.framesize_undo_win_1 as Array<{ state: string }>)[1].state).toBe(
      'maximized'
    );
  });

  it('RESET_ZOOM resets active tab zoom to 1 and clears the saved auto-zoom origin', async () => {
    const env = createMockChromeEnv({
      zoom: 0.75,
      autoZoomMap: { '101': 1 },
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const dims = (await handleMessage({
      type: 'RESET_ZOOM',
      windowId: 1,
    })) as { zoom: number };

    expect(env.spies.tabsSetZoom).toHaveBeenCalledWith(101, 1);
    expect(env.zoomByTabId.get(101)).toBe(1);
    expect(env.spies.sessionRemove).toHaveBeenCalledWith(['framesize_auto_zoom_tab_101']);
    expect(env.sessionStore.framesize_auto_zoom_tab_101).toBeUndefined();
    expect(dims.zoom).toBe(1);
  });
});
