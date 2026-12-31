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
  rejectWindowsGetIds?: number[];
  rejectNormalWindowTypesGetLastFocused?: boolean;
  delayedNormalStatePolls?: number;
  rejectFirstMoveOnlyUpdate?: boolean;
  dropCoordinatesOnResize?: boolean;
  dropCoordinatesOnMoveOnly?: boolean;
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
  let pendingNormalTransition = false;
  let pendingNormalPolls = 0;
  let rejectedMoveOnlyOnce = false;
  let droppedResizeCoordsOnce = false;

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

  const windowsGet = vi.fn().mockImplementation(async (windowId?: number) => {
    callOrder.push('windows.get');
    if (windowId !== undefined && opts.rejectWindowsGetIds?.includes(windowId)) {
      throw new Error(`No window with id: ${windowId}`);
    }
    if (pendingNormalTransition) {
      if (pendingNormalPolls > 0) {
        pendingNormalPolls--;
      } else {
        winState = { ...winState, state: 'normal' };
        pendingNormalTransition = false;
      }
    }
    return { ...winState };
  });

  const windowsGetLastFocused = vi
    .fn()
    .mockImplementation(async (getInfo?: chrome.windows.QueryOptions) => {
      callOrder.push('windows.getLastFocused');
      if (
        opts.rejectNormalWindowTypesGetLastFocused &&
        getInfo?.windowTypes?.includes('normal')
      ) {
        throw new Error('No normal window found');
      }
      return { ...winState };
    });

  const windowsUpdate = vi.fn().mockImplementation(async (_id: number, info: chrome.windows.UpdateInfo) => {
    callOrder.push('windows.update');
    updateCount++;
    const isMoveOnly =
      (info.left !== undefined || info.top !== undefined) &&
      info.width === undefined &&
      info.height === undefined &&
      info.state === undefined;
    const isResizeUpdate = info.width !== undefined || info.height !== undefined;

    if (isMoveOnly && opts.rejectFirstMoveOnlyUpdate && !rejectedMoveOnlyOnce) {
      rejectedMoveOnlyOnce = true;
      throw new Error('Cannot move window without dimensions');
    }

    let nextState = info.state ?? winState.state;
    if (
      info.state === 'normal' &&
      winState.state !== 'normal' &&
      opts.delayedNormalStatePolls &&
      opts.delayedNormalStatePolls > 0
    ) {
      nextState = winState.state;
      pendingNormalTransition = true;
      pendingNormalPolls = opts.delayedNormalStatePolls;
    }

    let nextLeft = info.left ?? winState.left;
    let nextTop = info.top ?? winState.top;
    if (isResizeUpdate && opts.dropCoordinatesOnResize && !droppedResizeCoordsOnce) {
      droppedResizeCoordsOnce = true;
      nextLeft = 0;
      nextTop = 0;
    } else if (isMoveOnly && opts.dropCoordinatesOnMoveOnly) {
      nextLeft = 0;
      nextTop = 0;
    }

    winState = {
      ...winState,
      width: info.width ?? winState.width,
      height: info.height ?? winState.height,
      left: nextLeft,
      top: nextTop,
      state: nextState,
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
    vi.useRealTimers();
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

describe('window centering, closed-window fallback, and Chrome 159+ drift recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('CENTER_WINDOW falls back to normal getLastFocused when windowId is closed and retries with full dimensions when move-only update rejects', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      window: { id: 1, width: 1000, height: 700, left: 50, top: 50, state: 'normal' },
      rejectWindowsGetIds: [999],
      rejectFirstMoveOnlyUpdate: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const pending = handleMessage({ type: 'CENTER_WINDOW', windowId: 999 }) as Promise<{
      windowId: number;
      windowWidth: number;
      windowHeight: number;
    }>;
    await vi.runAllTimersAsync();
    const dims = await pending;

    expect(env.spies.windowsGet).toHaveBeenCalledWith(999, { populate: true });
    expect(env.spies.windowsGetLastFocused).toHaveBeenCalledWith({
      populate: true,
      windowTypes: ['normal'],
    });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, { left: 460, top: 170 });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      left: 460,
      top: 170,
      width: 1000,
      height: 700,
    });
    expect(dims.windowId).toBe(1);
    expect(dims.windowWidth).toBe(1000);
    expect(dims.windowHeight).toBe(700);
  });

  it('CENTER_WINDOW falls back to unconstrained getLastFocused when normal-window lookup rejects', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      window: { id: 1, width: 1000, height: 700, left: 50, top: 50, state: 'normal' },
      rejectWindowsGetIds: [999],
      rejectNormalWindowTypesGetLastFocused: true,
    });
    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const pending = handleMessage({ type: 'CENTER_WINDOW', windowId: 999 }) as Promise<{
      windowId: number;
    }>;
    await vi.runAllTimersAsync();
    const dims = await pending;

    expect(env.spies.windowsGetLastFocused).toHaveBeenNthCalledWith(1, {
      populate: true,
      windowTypes: ['normal'],
    });
    expect(env.spies.windowsGetLastFocused).toHaveBeenNthCalledWith(2, {
      populate: true,
    });
    expect(dims.windowId).toBe(1);
  });

  it('applyResize polls ensureNormalWindowState until normal before resizing and corrects (0, 0) coordinate drift', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      window: { id: 1, state: 'maximized', left: 0, top: 0, width: 1920, height: 1040 },
      delayedNormalStatePolls: 1,
      dropCoordinatesOnResize: true,
    });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const pending = applyResize({
      width: 1024,
      height: 768,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });
    await vi.runAllTimersAsync();
    const dims = await pending;

    // 1st update exits maximized state before any resize dimensions are sent
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, { state: 'normal' });
    // 2nd update sends dimensions + centered coordinates
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      width: 1040,
      height: 856,
      left: 440,
      top: 92,
    });
    // 3rd update is verifyAndCorrectPosition recovering from (0, 0) drift
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(3, 1, {
      left: 440,
      top: 92,
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(3);

    // windows.get polled twice for ensureNormalWindowState (maximized -> normal) + initial + verify + recheck
    expect(env.spies.windowsGet).toHaveBeenCalledTimes(5);
    expect(dims.windowWidth).toBe(1040);
    expect(dims.windowHeight).toBe(856);
  });

  it('verifyAndCorrectPosition sends a 2nd-pass full-dimension update when move-only correction still reads (0, 0)', async () => {
    vi.useFakeTimers();
    const env = createMockChromeEnv({
      window: { id: 1, state: 'normal', left: 100, top: 100, width: 1296, height: 808 },
      dropCoordinatesOnResize: true,
      dropCoordinatesOnMoveOnly: true,
    });
    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const pending = applyResize({
      width: 1024,
      height: 768,
      target: 'viewport',
      alignment: 'center',
      windowId: 1,
    });
    await vi.runAllTimersAsync();
    await pending;

    // 1st update: initial resize (drops to 0, 0)
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, {
      width: 1040,
      height: 856,
      left: 440,
      top: 92,
    });
    // 2nd update: 1st-pass move-only correction (still reads 0, 0 on recheck)
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      left: 440,
      top: 92,
    });
    // 3rd update: 2nd-pass full-dimension correction
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(3, 1, {
      left: 440,
      top: 92,
      width: 1040,
      height: 856,
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(3);
  });
});
