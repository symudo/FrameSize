import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScreenWorkArea } from '../src/shared/types';

function setMockChrome(mock: Record<string, unknown>) {
  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = mock;
}

describe('extracted background modules (direct imports without runtime listeners)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('workArea: merges system display, hint, metrics, and cached screen without touching runtime listeners', async () => {
    const onInstalledAdd = vi.fn();
    const onMessageAdd = vi.fn();
    const sessionStore: Record<string, unknown> = {};
    setMockChrome({
      runtime: {
        onInstalled: { addListener: onInstalledAdd },
        onMessage: { addListener: onMessageAdd },
      },
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(sessionStore, items);
          }),
        },
      },
      system: {
        display: {
          getInfo: vi.fn(async () => [
            {
              isPrimary: true,
              bounds: { left: 0, top: 0, width: 1920, height: 1080 },
              workArea: { left: 0, top: 0, width: 1920, height: 1040 },
            },
          ]),
        },
      },
    });

    const { areOverheadsEqual, areWorkAreasEqual, mergeWorkArea, resolveWorkArea } = await import(
      '../src/background/workArea'
    );

    // Direct import must not register any top-level background listeners
    expect(onInstalledAdd).not.toHaveBeenCalled();
    expect(onMessageAdd).not.toHaveBeenCalled();

    const hintScreen: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1600,
      availHeight: 900,
      systemDpr: 1.5,
    };
    const metricsScreen: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1280,
      availHeight: 720,
      systemDpr: 2.25,
    };

    const merged = mergeWorkArea(null, undefined, undefined, metricsScreen, 1.5);
    expect(merged).toEqual({
      availLeft: 0,
      availTop: 0,
      availWidth: 1280,
      availHeight: 720,
      systemDpr: 1.5,
    });

    expect(areWorkAreasEqual(hintScreen, { ...hintScreen })).toBe(true);
    expect(areWorkAreasEqual(hintScreen, metricsScreen)).toBe(false);
    expect(areOverheadsEqual({ dx: 16, dy: 88 }, { dx: 16, dy: 88 })).toBe(true);
    expect(areOverheadsEqual(null, { dx: 16, dy: 88 })).toBe(false);

    const resolved = await resolveWorkArea(
      { id: 1, left: 100, top: 100, width: 1200, height: 800 } as chrome.windows.Window,
      hintScreen
    );
    expect(resolved).toEqual({
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      systemDpr: 1.5,
    });
    expect(sessionStore['framesize_screen_cache']).toEqual(resolved);
  });

  it('tabBridge: handles metrics messaging, zoom fallbacks, and restricted-page errors gracefully', async () => {
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ innerWidth: 1280, innerHeight: 720, horizontalOverflowPx: 12 })
      .mockRejectedValueOnce(new Error('Cannot access chrome:// URL'))
      .mockResolvedValueOnce(undefined);
    const getZoom = vi
      .fn()
      .mockResolvedValueOnce(1.25)
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error('Tab closed'));
    const setZoom = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Zoom denied'));

    setMockChrome({
      tabs: { sendMessage, getZoom, setZoom },
    });

    const { getTabZoom, notifyTooltip, queryTabMetrics, setTabZoomSafe, toggleTabOverflowHighlight } =
      await import('../src/background/tabBridge');

    expect(await queryTabMetrics(undefined)).toBeNull();
    expect(await queryTabMetrics(10)).toEqual({
      innerWidth: 1280,
      innerHeight: 720,
      horizontalOverflowPx: 12,
    });
    expect(await toggleTabOverflowHighlight(10)).toBeNull();

    expect(await getTabZoom(undefined)).toBe(1);
    expect(await getTabZoom(10)).toBe(1.25);
    expect(await getTabZoom(10)).toBe(1);
    expect(await getTabZoom(10)).toBe(1);

    expect(await setTabZoomSafe(undefined, 1)).toBe(false);
    expect(await setTabZoomSafe(10, 0.8)).toBe(true);
    expect(await setTabZoomSafe(10, 0.8)).toBe(false);

    await notifyTooltip(10, 1280, 800);
    expect(sendMessage).toHaveBeenLastCalledWith(10, {
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1280,
      windowHeight: 800,
    });
  });

  it('windowPosition: restores maximized windows and corrects drifted positions', async () => {
    vi.useFakeTimers();
    const state = { current: 'maximized' as chrome.windows.windowStateEnum, left: 0, top: 0 };
    const get = vi.fn(async () => ({
      id: 7,
      state: state.current,
      width: 1000,
      height: 700,
      left: state.left,
      top: state.top,
    }));
    const update = vi.fn(async (_id: number, info: chrome.windows.UpdateInfo) => {
      if (info.state) state.current = info.state;
      if (info.left !== undefined) state.left = info.left;
      if (info.top !== undefined) state.top = info.top;
      return {
        id: 7,
        state: state.current,
        width: 1000,
        height: 700,
        left: state.left,
        top: state.top,
      };
    });

    setMockChrome({
      windows: { get, update },
    });

    const { ensureNormalWindowState, verifyAndCorrectPosition } = await import(
      '../src/background/windowPosition'
    );

    const restorePromise = ensureNormalWindowState({
      id: 7,
      state: 'maximized',
    } as chrome.windows.Window);
    await vi.advanceTimersByTimeAsync(100);
    await restorePromise;
    expect(update).toHaveBeenCalledWith(7, { state: 'normal' });

    const workArea: ScreenWorkArea = {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
    };
    const verifyPromise = verifyAndCorrectPosition(7, 'center', workArea, {});
    await vi.advanceTimersByTimeAsync(150);
    const finalWin = await verifyPromise;

    expect(finalWin.left).toBe(460);
    expect(finalWin.top).toBe(170);
  });

  it('dimensions: finalizeCurrentDimensions persists changed screen and frame overhead', async () => {
    const sessionSet = vi.fn(async () => {});
    setMockChrome({
      storage: {
        session: {
          get: vi.fn(async () => ({})),
          set: sessionSet,
        },
      },
    });

    const { finalizeCurrentDimensions } = await import('../src/background/dimensions');
    const result = await finalizeCurrentDimensions({
      win: {
        id: 4,
        type: 'normal',
        state: 'normal',
        width: 1296,
        height: 808,
      } as chrome.windows.Window,
      tab: { id: 40, url: 'https://example.com' } as chrome.tabs.Tab,
      metrics: {
        innerWidth: 1280,
        innerHeight: 720,
        screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040 },
        horizontalOverflowPx: 24,
        overflowHighlightActive: true,
      },
      zoom: 1,
      sysArea: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040 },
      sessionState: {
        overhead: { dx: 16, dy: 80 },
        hasOverhead: true,
        screen: undefined,
        undoStack: [],
      },
      autoZoomApplied: false,
    });

    expect(sessionSet).toHaveBeenCalledTimes(1);
    expect(sessionSet).toHaveBeenCalledWith({
      framesize_screen_cache: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: undefined,
      },
      framesize_overhead_cache: { dx: 16, dy: 88 },
    });
    expect(result.windowId).toBe(4);
    expect(result.viewportWidth).toBe(1280);
    expect(result.viewportHeight).toBe(720);
    expect(result.horizontalOverflowPx).toBe(24);
    expect(result.overflowHighlightActive).toBe(true);
    expect(result.pageStatus).toBe('ready');
  });

  it('actions: createTabReloadWaiter resolves on complete/remove/cancel and cleans up listeners', async () => {
    const updatedListeners = new Set<(tabId: number, info: chrome.tabs.TabChangeInfo) => void>();
    const removedListeners = new Set<(tabId: number) => void>();
    setMockChrome({
      tabs: {
        onUpdated: {
          addListener: vi.fn((fn) => updatedListeners.add(fn)),
          removeListener: vi.fn((fn) => updatedListeners.delete(fn)),
        },
        onRemoved: {
          addListener: vi.fn((fn) => removedListeners.add(fn)),
          removeListener: vi.fn((fn) => removedListeners.delete(fn)),
        },
      },
    });

    const { createTabReloadWaiter } = await import('../src/background/actions');

    const w1 = createTabReloadWaiter(55, 5000);
    expect(updatedListeners.size).toBe(1);
    expect(removedListeners.size).toBe(1);
    for (const fn of updatedListeners) {
      fn(55, { status: 'complete' });
    }
    await w1.promise;
    expect(updatedListeners.size).toBe(0);
    expect(removedListeners.size).toBe(0);

    const w2 = createTabReloadWaiter(56, 5000);
    w2.cancel();
    await w2.promise;
    expect(updatedListeners.size).toBe(0);
    expect(removedListeners.size).toBe(0);
  });
});
