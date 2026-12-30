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
  zoom?: number;
  restricted?: boolean;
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
    tabs: [{ id: tabId, active: true, windowId: 1 } as chrome.tabs.Tab],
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
      if (opts.restricted) {
        throw new Error('Cannot access chrome:// URL');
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
      onRemoved: { addListener: vi.fn() },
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

interface MultiWindowSpec {
  id: number;
  type: chrome.windows.windowTypeEnum;
  focused: boolean;
  width: number;
  height: number;
  left: number;
  top: number;
  tabId: number;
  overhead: { dx: number; dy: number };
}

function createMultiWindowMockEnv(opts: {
  windows: MultiWindowSpec[];
  presets?: Preset[];
  cachedOverhead?: { dx: number; dy: number };
  popOutOverhead?: { dx: number; dy: number };
}) {
  const workArea: ScreenWorkArea = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };
  const popOutOverhead = opts.popOutOverhead ?? { dx: 16, dy: 40 };

  const windowsMap = new Map<number, chrome.windows.Window>();
  const overheadByWinId = new Map<number, { dx: number; dy: number }>();
  const windowIdByTabId = new Map<number, number>();
  let nextWindowId = Math.max(...opts.windows.map((w) => w.id), 10) + 1;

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
      tabs: [{ id: spec.tabId, active: true, windowId: spec.id, url: 'https://example.com' } as chrome.tabs.Tab],
    });
    overheadByWinId.set(spec.id, spec.overhead);
    windowIdByTabId.set(spec.tabId, spec.id);
  }

  const sessionStore: Record<string, unknown> = {};
  if (opts.cachedOverhead) {
    sessionStore.framesize_overhead_cache = { ...opts.cachedOverhead };
  }

  const presets: Preset[] = opts.presets ?? [
    { id: 'p1', title: 'Preset 1', width: 800, height: 600, target: 'viewport', icon: 'desktop', alignment: 'center' },
    { id: 'p2', title: 'Preset 2', width: 900, height: 640, target: 'viewport', icon: 'desktop', alignment: 'center' },
    { id: 'p3', title: 'Preset 3', width: 1024, height: 768, target: 'viewport', icon: 'desktop', alignment: 'center' },
    { id: 'p4', title: 'Preset 4', width: 1200, height: 800, target: 'viewport', icon: 'desktop', alignment: 'center' },
  ];
  const settings = { ...DEFAULT_SETTINGS, syncEnabled: false };
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.PRESETS]: presets,
    [STORAGE_KEYS.SETTINGS]: settings,
  };

  let commandListener: ((command: string, tab?: chrome.tabs.Tab) => Promise<void> | void) | null = null;

  const localGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = localStore[k];
      return out;
    }
    if (typeof keys === 'string') return { [keys]: localStore[keys] };
    return { ...localStore };
  });

  const sessionGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = sessionStore[k];
      return out;
    }
    if (typeof keys === 'string') return { [keys]: sessionStore[keys] };
    return { ...sessionStore };
  });

  const sessionSet = vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
    Object.assign(sessionStore, items);
  });

  const sessionRemove = vi.fn().mockImplementation(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) delete sessionStore[k];
  });

  const windowsGet = vi.fn().mockImplementation(async (windowId: number) => {
    const win = windowsMap.get(windowId);
    if (!win) {
      throw new Error(`No window with id: ${windowId}`);
    }
    return { ...win, tabs: win.tabs ? win.tabs.map((t) => ({ ...t })) : undefined };
  });

  const windowsGetLastFocused = vi
    .fn()
    .mockImplementation(async (queryInfo?: chrome.windows.QueryOptions) => {
      const all = Array.from(windowsMap.values());
      const allowed = queryInfo?.windowTypes;
      const filtered = allowed
        ? all.filter((w) => w.type !== undefined && allowed.includes(w.type))
        : all;
      const match = filtered.find((w) => w.focused) ?? filtered[0];
      if (!match) {
        throw new Error('No matching window');
      }
      return { ...match, tabs: match.tabs ? match.tabs.map((t) => ({ ...t })) : undefined };
    });

  const windowsUpdate = vi.fn().mockImplementation(async (windowId: number, info: chrome.windows.UpdateInfo) => {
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
    return { ...updated };
  });

  const windowsCreate = vi.fn().mockImplementation(async (createData: chrome.windows.CreateData) => {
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

    const newTab: chrome.tabs.Tab = {
      ...(movedTab ?? ({ id: createData.tabId ?? 900, url: 'https://example.com' } as chrome.tabs.Tab)),
      active: true,
      windowId: createdId,
    };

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
    return { ...created, tabs: [newTab] };
  });

  const tabsSendMessage = vi.fn().mockImplementation(async (tid: number, msg: { type: string }) => {
    if (msg.type === 'QUERY_PAGE_METRICS') {
      const winId = windowIdByTabId.get(tid);
      const win = winId !== undefined ? windowsMap.get(winId) : undefined;
      const oh = (winId !== undefined ? overheadByWinId.get(winId) : undefined) ?? { dx: 16, dy: 88 };
      const metrics: ViewportMetrics = {
        innerWidth: Math.max(100, (win?.width ?? 1280) - oh.dx),
        innerHeight: Math.max(100, (win?.height ?? 800) - oh.dy),
        screen: workArea,
      };
      return metrics;
    }
    return { ok: true };
  });

  const chromeMock = {
    storage: {
      local: { get: localGet, set: vi.fn() },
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
      getZoom: vi.fn().mockResolvedValue(1),
      setZoom: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn() },
    },
    system: {
      display: {
        getInfo: vi.fn().mockResolvedValue([
          {
            isPrimary: true,
            isEnabled: true,
            bounds: { left: 0, top: 0, width: 1920, height: 1040 },
            workArea: { left: 0, top: 0, width: 1920, height: 1040 },
            displayZoomFactor: 1,
          },
        ]),
      },
    },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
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
    windowsMap,
    sessionStore,
    getCommandListener: () => commandListener,
    spies: {
      windowsGet,
      windowsGetLastFocused,
      windowsUpdate,
      windowsCreate,
      sessionSet,
    },
  };
}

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
      const env = createMultiWindowMockEnv({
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

      // rotate-window (viewport 1200x800 -> 800x1200, window 816x1240)
      await listener!('rotate-window', popupTab);
      expect(env.windowsMap.get(2)?.width).toBe(816);
      expect(env.windowsMap.get(2)?.height).toBe(1240);

      // undo-resize restores back to 1216x840
      await listener!('undo-resize', popupTab);
      expect(env.windowsMap.get(2)?.width).toBe(1216);
      expect(env.windowsMap.get(2)?.height).toBe(840);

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

      // Normal-window overhead cache was never overwritten by popup metrics
      expect(env.sessionStore.framesize_overhead_cache).toEqual(normalOverhead);
    }
  );

  it('applyResize with popOut: true returns windowId and dimensions of the newly created popup window', async () => {
    const normalOverhead = { dx: 16, dy: 88 };
    const env = createMultiWindowMockEnv({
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
    const env = createMultiWindowMockEnv({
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
