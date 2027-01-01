import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { ScreenWorkArea, ViewportMetrics } from '../src/shared/types';

function createCenteringTestEnv(initialWindow: Partial<chrome.windows.Window> = {}) {
  const workArea: ScreenWorkArea = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };
  const overhead = { dx: 16, dy: 88 };
  const tabId = 101;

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
    ...initialWindow,
  };

  const sessionStore: Record<string, unknown> = {};
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.PRESETS]: [],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
  };

  const localGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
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

  const sessionGet = vi.fn().mockImplementation(async (keys?: string | string[]) => {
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
    Object.assign(sessionStore, items);
  });

  const sessionRemove = vi.fn().mockImplementation(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      delete sessionStore[k];
    }
  });

  const windowsGet = vi
    .fn()
    .mockImplementation(async (_windowId?: number, _getInfo?: chrome.windows.QueryOptions) => ({
      ...winState,
    }));

  const windowsGetLastFocused = vi
    .fn()
    .mockImplementation(async (_getInfo?: chrome.windows.QueryOptions) => ({
      ...winState,
    }));

  const windowsUpdate = vi
    .fn()
    .mockImplementation(async (_id: number, info: chrome.windows.UpdateInfo) => {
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
    if (msg.type === 'QUERY_PAGE_METRICS') {
      const metrics: ViewportMetrics = {
        innerWidth: (winState.width ?? 1280) - overhead.dx,
        innerHeight: (winState.height ?? 800) - overhead.dy,
        screen: workArea,
      };
      return metrics;
    }
    return { ok: true };
  });

  const displayGetInfo = vi.fn().mockResolvedValue([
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
  ]);

  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = {
    storage: {
      local: { get: localGet, set: vi.fn() },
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
      getZoom: vi.fn().mockResolvedValue(1),
      setZoom: vi.fn().mockResolvedValue(undefined),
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
      onCommand: { addListener: vi.fn() },
    },
  };

  return {
    getWindowState: () => ({ ...winState }),
    setWindowState: (patch: Partial<chrome.windows.Window>) => {
      winState = { ...winState, ...patch };
    },
    spies: {
      windowsGet,
      windowsGetLastFocused,
      windowsUpdate,
    },
  };
}

describe('window centering, closed-window fallback, and Chrome 159+ drift recovery', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('CENTER_WINDOW falls back to normal getLastFocused when requested windowId is closed', async () => {
    vi.useFakeTimers();
    const env = createCenteringTestEnv({
      id: 1,
      width: 1000,
      height: 700,
      left: 50,
      top: 50,
      state: 'normal',
    });
    env.spies.windowsGet.mockRejectedValueOnce(new Error('No window with id: 999'));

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
    expect(env.spies.windowsGetLastFocused).toHaveBeenCalledTimes(1);
    expect(env.spies.windowsGetLastFocused).toHaveBeenCalledWith({
      populate: true,
      windowTypes: ['normal', 'popup'],
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(1);
    expect(env.spies.windowsUpdate).toHaveBeenCalledWith(1, { left: 460, top: 170 });
    expect(env.getWindowState()).toMatchObject({ left: 460, top: 170, width: 1000, height: 700 });
    expect(dims).toMatchObject({ windowId: 1, windowWidth: 1000, windowHeight: 700 });
  });

  it('CENTER_WINDOW falls back to unconstrained getLastFocused when normal-window lookup rejects', async () => {
    vi.useFakeTimers();
    const env = createCenteringTestEnv({
      id: 1,
      width: 1000,
      height: 700,
      left: 50,
      top: 50,
      state: 'normal',
    });
    env.spies.windowsGet.mockRejectedValueOnce(new Error('No window with id: 999'));
    env.spies.windowsGetLastFocused.mockRejectedValueOnce(new Error('No normal window found'));

    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const pending = handleMessage({ type: 'CENTER_WINDOW', windowId: 999 }) as Promise<{
      windowId: number;
      windowWidth: number;
      windowHeight: number;
    }>;
    await vi.runAllTimersAsync();
    const dims = await pending;

    expect(env.spies.windowsGetLastFocused).toHaveBeenNthCalledWith(1, {
      populate: true,
      windowTypes: ['normal', 'popup'],
    });
    expect(env.spies.windowsGetLastFocused).toHaveBeenNthCalledWith(2, {
      populate: true,
    });
    expect(env.getWindowState()).toMatchObject({ left: 460, top: 170, width: 1000, height: 700 });
    expect(dims).toMatchObject({ windowId: 1, windowWidth: 1000, windowHeight: 700 });
  });

  it('CENTER_WINDOW retries with full dimensions when move-only update rejects', async () => {
    vi.useFakeTimers();
    const env = createCenteringTestEnv({
      id: 1,
      width: 1000,
      height: 700,
      left: 50,
      top: 50,
      state: 'normal',
    });
    env.spies.windowsUpdate.mockRejectedValueOnce(
      new Error('Cannot move window without dimensions')
    );

    vi.resetModules();
    const { handleMessage } = await import('../src/background/index');

    const pending = handleMessage({ type: 'CENTER_WINDOW', windowId: 1 }) as Promise<{
      windowId: number;
      windowWidth: number;
      windowHeight: number;
    }>;
    await vi.runAllTimersAsync();
    const dims = await pending;

    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, { left: 460, top: 170 });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      left: 460,
      top: 170,
      width: 1000,
      height: 700,
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(2);
    expect(env.getWindowState()).toMatchObject({ left: 460, top: 170, width: 1000, height: 700 });
    expect(dims).toMatchObject({ windowId: 1, windowWidth: 1000, windowHeight: 700 });
  });

  it('applyResize polls ensureNormalWindowState until normal before resizing and recovers (0, 0) drift', async () => {
    vi.useFakeTimers();
    const env = createCenteringTestEnv({
      id: 1,
      state: 'maximized',
      left: 0,
      top: 0,
      width: 1920,
      height: 1040,
    });

    const pollStatesBeforeResize: Array<string | undefined> = [];
    let awaitingNormalState = false;
    let resizeStarted = false;

    const defaultGet = env.spies.windowsGet.getMockImplementation()!;
    env.spies.windowsGet.mockImplementation(
      async (windowId?: number, getInfo?: chrome.windows.QueryOptions) => {
        if (awaitingNormalState && !resizeStarted) {
          if (pollStatesBeforeResize.length === 0) {
            // 1st poll still observes 'maximized' while restore animation is in flight
            pollStatesBeforeResize.push(env.getWindowState().state);
          } else {
            // Subsequent poll settles to 'normal'
            env.setWindowState({ state: 'normal' });
            awaitingNormalState = false;
            pollStatesBeforeResize.push(env.getWindowState().state);
          }
        }
        return defaultGet(windowId, getInfo);
      }
    );

    const defaultUpdate = env.spies.windowsUpdate.getMockImplementation()!;
    env.spies.windowsUpdate
      // 1st update: restore from maximized (state stays 'maximized' until polled)
      .mockImplementationOnce(async (_id, _info) => {
        awaitingNormalState = true;
        return env.getWindowState();
      })
      // 2nd update: resize+move drops coordinates to (0, 0)
      .mockImplementationOnce(async (id, info) => {
        resizeStarted = true;
        return defaultUpdate(id, { ...info, left: 0, top: 0 });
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

    expect(pollStatesBeforeResize).toEqual(['maximized', 'normal']);
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, { state: 'normal' });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      width: 1040,
      height: 856,
      left: 440,
      top: 92,
    });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(3, 1, {
      left: 440,
      top: 92,
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(3);
    expect(env.getWindowState()).toMatchObject({
      state: 'normal',
      left: 440,
      top: 92,
      width: 1040,
      height: 856,
    });
    expect(dims).toMatchObject({ windowId: 1, windowWidth: 1040, windowHeight: 856 });
  });

  it('verifyAndCorrectPosition sends a 2nd-pass full-dimension update when move-only correction still reads (0, 0)', async () => {
    vi.useFakeTimers();
    const env = createCenteringTestEnv({
      id: 1,
      state: 'normal',
      left: 100,
      top: 100,
      width: 1296,
      height: 808,
    });

    const defaultUpdate = env.spies.windowsUpdate.getMockImplementation()!;
    env.spies.windowsUpdate
      // 1st update: initial resize drops coordinates to (0, 0)
      .mockImplementationOnce(async (id, info) => defaultUpdate(id, { ...info, left: 0, top: 0 }))
      // 2nd update: 1st-pass move-only correction still drops coordinates to (0, 0)
      .mockImplementationOnce(async (id, info) => defaultUpdate(id, { ...info, left: 0, top: 0 }));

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

    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(1, 1, {
      width: 1040,
      height: 856,
      left: 440,
      top: 92,
    });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(2, 1, {
      left: 440,
      top: 92,
    });
    expect(env.spies.windowsUpdate).toHaveBeenNthCalledWith(3, 1, {
      left: 440,
      top: 92,
      width: 1040,
      height: 856,
    });
    expect(env.spies.windowsUpdate).toHaveBeenCalledTimes(3);
    expect(env.getWindowState()).toMatchObject({
      state: 'normal',
      left: 440,
      top: 92,
      width: 1040,
      height: 856,
    });
    expect(dims).toMatchObject({ windowId: 1, windowWidth: 1040, windowHeight: 856 });
  });
});
