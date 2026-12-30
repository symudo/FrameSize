import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import type { CurrentDimensions, ViewportMetrics, WindowSnapshot } from '../src/shared/types';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface MockWindowRecord {
  id: number;
  width: number;
  height: number;
  left: number;
  top: number;
  state: chrome.windows.windowStateEnum;
  type: chrome.windows.windowTypeEnum;
  tabs: chrome.tabs.Tab[];
}

interface MockChromeEnv {
  sessionStore: Map<string, unknown>;
  localStore: Map<string, unknown>;
  windowsMap: Map<number, MockWindowRecord>;
  tabZooms: Map<number, number>;
  windowUpdates: Array<{ windowId: number; info: chrome.windows.UpdateInfo }>;
  tooltipCalls: Array<{ tabId: number; width?: number; height?: number }>;
  listeners: {
    tabRemoved: Array<(tabId: number) => void>;
    windowRemoved: Array<(windowId: number) => void>;
    command: Array<(command: string) => void | Promise<void>>;
  };
  setNextUpdateError: (err: Error | null) => void;
  setViewportOverhead: (dx: number, dy: number) => void;
  setViewportErrorOnce: (errW: number, errH: number) => void;
  setStorageLatency: (ms: number) => void;
}

function createMockChromeEnv(): MockChromeEnv {
  const sessionStore = new Map<string, unknown>();
  const localStore = new Map<string, unknown>();
  const windowsMap = new Map<number, MockWindowRecord>();
  const tabZooms = new Map<number, number>();
  const windowUpdates: Array<{ windowId: number; info: chrome.windows.UpdateInfo }> = [];
  const tooltipCalls: Array<{ tabId: number; width?: number; height?: number }> = [];
  const listeners = {
    tabRemoved: [] as Array<(tabId: number) => void>,
    windowRemoved: [] as Array<(windowId: number) => void>,
    command: [] as Array<(command: string) => void | Promise<void>>,
  };

  let nextUpdateError: Error | null = null;
  let overheadDx = 16;
  let overheadDy = 88;
  let viewportErrorOnce: { w: number; h: number } | null = null;
  let storageLatencyMs = 5;

  const makeStorageArea = (map: Map<string, unknown>) => ({
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (storageLatencyMs > 0) await delay(storageLatencyMs);
      const result: Record<string, unknown> = {};
      if (keys == null) {
        for (const [k, v] of map.entries()) {
          result[k] = structuredClone(v);
        }
        return result;
      }
      const keyList =
        typeof keys === 'string'
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : Object.keys(keys);
      for (const k of keyList) {
        if (map.has(k)) {
          result[k] = structuredClone(map.get(k));
        } else if (typeof keys === 'object' && !Array.isArray(keys) && k in keys) {
          result[k] = structuredClone((keys as Record<string, unknown>)[k]);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>) {
      if (storageLatencyMs > 0) await delay(storageLatencyMs);
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      if (storageLatencyMs > 0) await delay(storageLatencyMs);
      const keyList = typeof keys === 'string' ? [keys] : keys;
      for (const k of keyList) {
        map.delete(k);
      }
    },
  });

  // Seed default presets/settings in local storage so loadAppData() works cleanly
  localStore.set('framesize_presets_v1', DEFAULT_PRESETS);
  localStore.set('framesize_settings_v1', DEFAULT_SETTINGS);

  const defaultWin: MockWindowRecord = {
    id: 1,
    width: 1200,
    height: 800,
    left: 100,
    top: 80,
    state: 'normal',
    type: 'normal',
    tabs: [{ id: 101, windowId: 1, active: true } as chrome.tabs.Tab],
  };
  windowsMap.set(1, defaultWin);
  tabZooms.set(101, 1);

  const chromeMock = {
    storage: {
      session: makeStorageArea(sessionStore),
      local: makeStorageArea(localStore),
      sync: makeStorageArea(new Map<string, unknown>()),
    },
    windows: {
      async get(windowId: number) {
        const win = windowsMap.get(windowId);
        if (!win) throw new Error(`Window ${windowId} not found`);
        return structuredClone(win);
      },
      async getLastFocused() {
        const first = windowsMap.get(1) ?? Array.from(windowsMap.values())[0];
        if (!first) throw new Error('No windows');
        return structuredClone(first);
      },
      async update(windowId: number, info: chrome.windows.UpdateInfo) {
        if (nextUpdateError) {
          const err = nextUpdateError;
          nextUpdateError = null;
          throw err;
        }
        const win = windowsMap.get(windowId);
        if (!win) throw new Error(`Window ${windowId} not found`);
        windowUpdates.push({ windowId, info: { ...info } });
        if (info.state !== undefined) win.state = info.state;
        if (info.width !== undefined) win.width = info.width;
        if (info.height !== undefined) win.height = info.height;
        if (info.left !== undefined) win.left = info.left;
        if (info.top !== undefined) win.top = info.top;
        return structuredClone(win);
      },
      onRemoved: {
        addListener(cb: (windowId: number) => void) {
          listeners.windowRemoved.push(cb);
        },
      },
    },
    tabs: {
      async getZoom(tabId: number) {
        return tabZooms.get(tabId) ?? 1;
      },
      async setZoom(tabId: number, zoom: number) {
        tabZooms.set(tabId, zoom);
      },
      async sendMessage(tabId: number, msg: { type: string; windowWidth?: number; windowHeight?: number }) {
        if (msg.type === 'SHOW_TOOLTIP_HINT') {
          tooltipCalls.push({ tabId, width: msg.windowWidth, height: msg.windowHeight });
          return undefined;
        }
        if (msg.type === 'QUERY_PAGE_METRICS') {
          const win = Array.from(windowsMap.values()).find((w) =>
            w.tabs.some((t) => t.id === tabId)
          );
          const zoom = tabZooms.get(tabId) ?? 1;
          const err = viewportErrorOnce;
          viewportErrorOnce = null;
          const innerWidth = Math.round(((win?.width ?? 1200) - overheadDx) / zoom) - (err?.w ?? 0);
          const innerHeight = Math.round(((win?.height ?? 800) - overheadDy) / zoom) - (err?.h ?? 0);
          const metrics: ViewportMetrics = {
            innerWidth,
            innerHeight,
            outerWidth: win?.width ?? 1200,
            outerHeight: win?.height ?? 800,
            screen: {
              availLeft: 0,
              availTop: 0,
              availWidth: 1920,
              availHeight: 1080,
              systemDpr: 1,
            },
          };
          return metrics;
        }
        return undefined;
      },
      onRemoved: {
        addListener(cb: (tabId: number) => void) {
          listeners.tabRemoved.push(cb);
        },
      },
    },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    commands: {
      onCommand: {
        addListener(cb: (command: string) => void | Promise<void>) {
          listeners.command.push(cb);
        },
      },
    },
  };

  (globalThis as unknown as { chrome: unknown; browser?: unknown }).chrome = chromeMock;
  delete (globalThis as unknown as { browser?: unknown }).browser;

  return {
    sessionStore,
    localStore,
    windowsMap,
    tabZooms,
    windowUpdates,
    tooltipCalls,
    listeners,
    setNextUpdateError(err) {
      nextUpdateError = err;
    },
    setViewportOverhead(dx, dy) {
      overheadDx = dx;
      overheadDy = dy;
    },
    setViewportErrorOnce(errW, errH) {
      viewportErrorOnce = { w: errW, h: errH };
    },
    setStorageLatency(ms) {
      storageLatencyMs = ms;
    },
  };
}

describe('background concurrency and per-key session storage', () => {
  let env: MockChromeEnv;

  beforeEach(() => {
    vi.resetModules();
    env = createMockChromeEnv();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('concurrent popAutoZoomOrigin calls for three tabs leave zero leftover auto-zoom keys', async () => {
    const session = await import('../src/background/session');

    await Promise.all([
      session.saveAutoZoomOrigin(101, 1.0),
      session.saveAutoZoomOrigin(102, 1.25),
      session.saveAutoZoomOrigin(103, 0.9),
    ]);

    expect(env.sessionStore.get('framesize_auto_zoom_tab_101')).toBe(1.0);
    expect(env.sessionStore.get('framesize_auto_zoom_tab_102')).toBe(1.25);
    expect(env.sessionStore.get('framesize_auto_zoom_tab_103')).toBe(0.9);

    const popped = await Promise.all([
      session.popAutoZoomOrigin(101),
      session.popAutoZoomOrigin(102),
      session.popAutoZoomOrigin(103),
    ]);

    expect(popped).toEqual([1.0, 1.25, 0.9]);
    const remainingAutoZoomKeys = Array.from(env.sessionStore.keys()).filter((k) =>
      k.startsWith(session.AUTO_ZOOM_KEY_PREFIX)
    );
    expect(remainingAutoZoomKeys).toEqual([]);
  });

  it('two concurrent UNDO_RESIZE calls restore both snapshots in strict LIFO order and leave an empty stack', async () => {
    const bg = await import('../src/background/index');
    const session = await import('../src/background/session');

    const snapshots: WindowSnapshot[] = [
      { width: 1000, height: 700, left: 40, top: 30, state: 'normal', tabId: 101, zoom: 1.0 },
      { width: 800, height: 600, left: 120, top: 90, state: 'normal', tabId: 101, zoom: 1.0 },
    ];
    env.sessionStore.set(session.getUndoHistoryKey(1), snapshots);

    await Promise.all([
      bg.handleMessage({ type: 'UNDO_RESIZE', windowId: 1 }),
      bg.handleMessage({ type: 'UNDO_RESIZE', windowId: 1 }),
    ]);

    const resizeUpdates = env.windowUpdates.filter(
      (u) => u.info.width !== undefined && u.info.height !== undefined
    );
    expect(resizeUpdates.map((u) => [u.info.width, u.info.height])).toEqual([
      [800, 600],
      [1000, 700],
    ]);

    const win = env.windowsMap.get(1)!;
    expect(win.width).toBe(1000);
    expect(win.height).toBe(700);
    expect(env.sessionStore.has(session.getUndoHistoryKey(1))).toBe(false);
    expect(await session.hasUndoHistory(1)).toBe(false);
  });

  it('undoResize clears saved auto-zoom origin only when restored zoom returns to that origin', async () => {
    const bg = await import('../src/background/index');
    const session = await import('../src/background/session');

    await session.saveAutoZoomOrigin(101, 1.0);
    env.tabZooms.set(101, 0.5);
    env.sessionStore.set(session.getUndoHistoryKey(1), [
      { width: 1200, height: 800, left: 100, top: 80, state: 'normal', tabId: 101, zoom: 1.0 },
      { width: 1600, height: 900, left: 60, top: 40, state: 'normal', tabId: 101, zoom: 0.75 },
    ] satisfies WindowSnapshot[]);

    // First undo restores zoom 0.75 (not back to origin 1.0) -> origin must remain saved
    await bg.handleMessage({ type: 'UNDO_RESIZE', windowId: 1 });
    expect(env.tabZooms.get(101)).toBe(0.75);
    expect(env.sessionStore.get(session.getAutoZoomKey(101))).toBe(1.0);

    // Second undo restores zoom 1.0 (matches origin 1.0) -> origin must be cleared
    await bg.handleMessage({ type: 'UNDO_RESIZE', windowId: 1 });
    expect(env.tabZooms.get(101)).toBe(1.0);
    expect(env.sessionStore.has(session.getAutoZoomKey(101))).toBe(false);
  });

  it('two overlapping APPLY_RESIZE calls abort the older refinement and settle on the newer bounds', async () => {
    const bg = await import('../src/background/index');
    env.setStorageLatency(0);

    const first = bg.handleMessage({
      type: 'APPLY_RESIZE',
      payload: {
        width: 1280,
        height: 720,
        target: 'viewport',
        alignment: 'center',
        windowId: 1,
      },
    });

    // Wait briefly so the first resize completes its initial update and enters its 70ms viewport sleep
    await delay(20);
    // If the first resize's post-sleep refinement were NOT aborted, it would issue a refinement update
    env.setViewportErrorOnce(40, 20);

    const second = bg.handleMessage({
      type: 'APPLY_RESIZE',
      payload: {
        width: 800,
        height: 600,
        target: 'viewport',
        alignment: 'center',
        windowId: 1,
      },
    });

    const [, secondDims] = (await Promise.all([first, second])) as [
      CurrentDimensions,
      CurrentDimensions,
    ];

    const win = env.windowsMap.get(1)!;
    // Target viewport 800x600 + overhead (16, 88) = 816x688
    expect(win.width).toBe(816);
    expect(win.height).toBe(688);
    expect(secondDims.windowWidth).toBe(816);
    expect(secondDims.windowHeight).toBe(688);

    // The first resize (1280+16=1296) must not have emitted a post-sleep refinement update
    const firstResizeUpdates = env.windowUpdates.filter(
      (u) => u.info.width !== undefined && u.info.width >= 1296
    );
    expect(firstResizeUpdates).toHaveLength(1);
    expect(firstResizeUpdates[0].info).toMatchObject({ width: 1296, height: 808 });

    // Only the winning resize should have sent a tooltip notification
    expect(env.tooltipCalls).toHaveLength(1);
    expect(env.tooltipCalls[0]).toMatchObject({ tabId: 101, width: 816, height: 688 });
  });

  it('closing a window with multiple auto-zoomed tabs removes its undo key and all tab keys without re-inserting deleted keys', async () => {
    await import('../src/background/index');
    const session = await import('../src/background/session');

    await Promise.all([
      session.saveAutoZoomOrigin(101, 1.0),
      session.saveAutoZoomOrigin(102, 1.1),
      session.saveAutoZoomOrigin(103, 0.8),
      session.saveAutoZoomOrigin(201, 1.25), // Tab in another window
    ]);
    env.sessionStore.set(session.getUndoHistoryKey(1), [
      { width: 1000, height: 700, left: 0, top: 0, state: 'normal' },
    ]);
    env.sessionStore.set(session.getUndoHistoryKey(2), [
      { width: 900, height: 600, left: 0, top: 0, state: 'normal' },
    ]);

    // Simulate batch tab close + window close firing concurrently
    for (const cb of env.listeners.tabRemoved) {
      cb(101);
      cb(102);
      cb(103);
    }
    for (const cb of env.listeners.windowRemoved) {
      cb(1);
    }

    // Allow async storage removals to settle
    await delay(40);

    expect(env.sessionStore.has(session.getAutoZoomKey(101))).toBe(false);
    expect(env.sessionStore.has(session.getAutoZoomKey(102))).toBe(false);
    expect(env.sessionStore.has(session.getAutoZoomKey(103))).toBe(false);
    expect(env.sessionStore.has(session.getUndoHistoryKey(1))).toBe(false);

    // Sibling window and tab keys remain untouched
    expect(env.sessionStore.get(session.getAutoZoomKey(201))).toBe(1.25);
    expect(env.sessionStore.has(session.getUndoHistoryKey(2))).toBe(true);
  });

  it('releases per-window lock on command failure so subsequent commands do not deadlock', async () => {
    const bg = await import('../src/background/index');
    env.setStorageLatency(0);
    env.setNextUpdateError(new Error('Simulated window update failure'));

    await expect(
      bg.handleMessage({
        type: 'APPLY_RESIZE',
        payload: { width: 1000, height: 700, target: 'window', alignment: 'keep', windowId: 1 },
      })
    ).rejects.toThrow('Simulated window update failure');

    const dims = (await bg.handleMessage({
      type: 'APPLY_RESIZE',
      payload: { width: 900, height: 650, target: 'window', alignment: 'keep', windowId: 1 },
    })) as CurrentDimensions;

    expect(dims.windowWidth).toBe(900);
    expect(dims.windowHeight).toBe(650);
  });

  it('keeps GET_CURRENT_DIMENSIONS non-blocking while a resize is sleeping in flight', async () => {
    const bg = await import('../src/background/index');
    env.setStorageLatency(0);

    const resizeDone = { value: false };
    const resizePromise = bg
      .handleMessage({
        type: 'APPLY_RESIZE',
        payload: { width: 1024, height: 768, target: 'viewport', alignment: 'center', windowId: 1 },
      })
      .then((res) => {
        resizeDone.value = true;
        return res;
      });

    // Give resize a moment to enter its async sleeps
    await delay(15);

    const dims = (await bg.handleMessage({
      type: 'GET_CURRENT_DIMENSIONS',
      windowId: 1,
    })) as CurrentDimensions;

    expect(dims.windowId).toBe(1);
    expect(resizeDone.value).toBe(false);

    await resizePromise;
  });

  it('routes ext.commands.onCommand shortcuts through the per-window coordinator', async () => {
    await import('../src/background/index');
    const session = await import('../src/background/session');
    env.setStorageLatency(0);

    env.sessionStore.set(session.getUndoHistoryKey(1), [
      { width: 960, height: 640, left: 50, top: 50, state: 'normal', tabId: 101, zoom: 1.0 },
      { width: 840, height: 560, left: 80, top: 60, state: 'normal', tabId: 101, zoom: 1.0 },
    ] satisfies WindowSnapshot[]);

    const [onCommand] = env.listeners.command;
    expect(onCommand).toBeDefined();

    await Promise.all([onCommand('undo-resize'), onCommand('undo-resize')]);

    const win = env.windowsMap.get(1)!;
    expect(win.width).toBe(960);
    expect(win.height).toBe(640);
    expect(env.sessionStore.has(session.getUndoHistoryKey(1))).toBe(false);
  });
});
