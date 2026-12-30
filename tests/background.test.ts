import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { RuntimeMessage } from '../src/shared/types';

function createMockChrome() {
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: true,
    [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
    [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS,
  };
  const syncStore: Record<string, unknown> = {
    [STORAGE_KEYS.PRESETS]: DEFAULT_PRESETS,
    [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS,
  };
  const sessionStore: Record<string, unknown> = {};

  let winState = {
    id: 10,
    type: 'normal' as const,
    state: 'normal' as const,
    width: 1296,
    height: 808,
    left: 100,
    top: 100,
    tabs: [{ id: 101, active: true, windowId: 10 }],
  };

  let commandListener: ((command: string) => Promise<void> | void) | null = null;

  const pickKeys = (store: Record<string, unknown>, keys?: string | string[] | null) => {
    if (!keys) return { ...store };
    const list = Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of list) {
      if (k in store) out[k] = store[k];
    }
    return out;
  };

  const localGet = vi.fn(async (keys?: string | string[] | null) => pickKeys(localStore, keys));
  const localSet = vi.fn(async (vals: Record<string, unknown>) => {
    Object.assign(localStore, vals);
  });
  const syncGet = vi.fn(async (keys?: string | string[] | null) => pickKeys(syncStore, keys));
  const syncSet = vi.fn(async (vals: Record<string, unknown>) => {
    Object.assign(syncStore, vals);
  });
  const sessionGet = vi.fn(async (keys?: string | string[] | null) => pickKeys(sessionStore, keys));
  const sessionSet = vi.fn(async (vals: Record<string, unknown>) => {
    Object.assign(sessionStore, vals);
  });

  const windowsGet = vi.fn(async () => ({ ...winState }));
  const windowsGetLastFocused = vi.fn(async () => ({ ...winState }));
  const windowsUpdate = vi.fn(async (_id: number, info: chrome.windows.UpdateInfo) => {
    winState = {
      ...winState,
      ...(info.width !== undefined ? { width: info.width } : {}),
      ...(info.height !== undefined ? { height: info.height } : {}),
      ...(info.left !== undefined ? { left: info.left } : {}),
      ...(info.top !== undefined ? { top: info.top } : {}),
      ...(info.state !== undefined ? { state: info.state as 'normal' } : {}),
    };
    return { ...winState };
  });

  const tabsSendMessage = vi.fn(async (_tabId: number, msg: RuntimeMessage) => {
    if (msg.type === 'QUERY_PAGE_METRICS') {
      return {
        innerWidth: winState.width - 16,
        innerHeight: winState.height - 88,
        outerWidth: winState.width,
        outerHeight: winState.height,
        screen: {
          availLeft: 0,
          availTop: 0,
          availWidth: 1920,
          availHeight: 1080,
          systemDpr: 1,
        },
      };
    }
    return { ok: true };
  });
  const tabsGetZoom = vi.fn(async () => 1);
  const tabsSetZoom = vi.fn(async () => undefined);

  const displayGetInfo = vi.fn(async () => [
    {
      isPrimary: true,
      isEnabled: true,
      bounds: { left: 0, top: 0, width: 1920, height: 1080 },
      workArea: { left: 0, top: 0, width: 1920, height: 1040 },
      displayZoomFactor: 1,
    },
  ]);

  const mockChrome = {
    storage: {
      local: { get: localGet, set: localSet },
      sync: { get: syncGet, set: syncSet },
      session: { get: sessionGet, set: sessionSet },
    },
    windows: {
      get: windowsGet,
      getLastFocused: windowsGetLastFocused,
      update: windowsUpdate,
      onRemoved: { addListener: vi.fn() },
    },
    tabs: {
      sendMessage: tabsSendMessage,
      getZoom: tabsGetZoom,
      setZoom: tabsSetZoom,
      onRemoved: { addListener: vi.fn() },
    },
    system: {
      display: {
        getInfo: displayGetInfo,
      },
    },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    commands: {
      onCommand: {
        addListener: vi.fn((cb: (command: string) => Promise<void> | void) => {
          commandListener = cb;
        }),
      },
    },
  };

  return {
    mockChrome,
    sessionStore,
    spies: {
      localGet,
      syncGet,
      sessionGet,
      sessionSet,
      windowsGet,
      windowsGetLastFocused,
      windowsUpdate,
      tabsSendMessage,
      tabsGetZoom,
      displayGetInfo,
    },
    getCommandListener: () => commandListener,
  };
}

describe('background IPC and storage waterfall elimination', () => {
  const origChrome = (globalThis as Record<string, unknown>).chrome;

  afterEach(() => {
    if (origChrome === undefined) {
      delete (globalThis as Record<string, unknown>).chrome;
    } else {
      (globalThis as Record<string, unknown>).chrome = origChrome;
    }
    vi.resetModules();
  });

  it('global preset shortcut loads app data once without redundant loadAppData calls', async () => {
    const { mockChrome, spies, getCommandListener } = createMockChrome();
    (globalThis as Record<string, unknown>).chrome = mockChrome;

    vi.resetModules();
    await import('../src/background/index');

    const onCommand = getCommandListener();
    expect(onCommand).not.toBeNull();

    await onCommand!('apply-preset-1');

    // Only 1 local.get and 1 sync.get for the entire preset shortcut execution
    expect(spies.localGet).toHaveBeenCalledTimes(1);
    expect(spies.syncGet).toHaveBeenCalledTimes(1);
    // Display info fetched once (reused, not re-fetched at end of applyResize)
    expect(spies.displayGetInfo).toHaveBeenCalledTimes(1);
    // Zoom fetched once (reused at end of applyResize)
    expect(spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    // Window was resized to preset 1 (375x667 viewport + 16x88 overhead = 391x755)
    expect(spies.windowsUpdate).toHaveBeenCalled();
    const firstUpdate = spies.windowsUpdate.mock.calls[0][1];
    expect(firstUpdate.width).toBe(391);
    expect(firstUpdate.height).toBe(755);
  });

  it('APPLY_PRESET loads app data once and avoids redundant end-of-resize queries', async () => {
    const { mockChrome, spies } = createMockChrome();
    (globalThis as Record<string, unknown>).chrome = mockChrome;

    vi.resetModules();
    const { applyPresetById } = await import('../src/background/index');

    const dims = await applyPresetById('mobile-se', undefined, false, 10);

    expect(spies.localGet).toHaveBeenCalledTimes(1);
    expect(spies.syncGet).toHaveBeenCalledTimes(1);
    expect(spies.displayGetInfo).toHaveBeenCalledTimes(1);
    expect(spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    expect(dims.viewportWidth).toBe(375);
    expect(dims.viewportHeight).toBe(667);
    expect(dims.canUndo).toBe(true);
  });

  it('ROTATE_WINDOW reuses fetched window/tab/display/metrics instead of double-fetching in applyResize', async () => {
    const { mockChrome, spies } = createMockChrome();
    // Use 800x600 viewport (816x688 window) so rotated 600x800 fits within 1920x1040 without auto-zoom
    await mockChrome.windows.update(10, { width: 816, height: 688 });
    spies.windowsUpdate.mockClear();
    (globalThis as Record<string, unknown>).chrome = mockChrome;

    vi.resetModules();
    const { rotateCurrentWindow } = await import('../src/background/index');

    const dims = await rotateCurrentWindow(undefined, 10);

    // Settings loaded once without fetching presets
    expect(spies.localGet).toHaveBeenCalledTimes(1);
    expect(spies.localGet).toHaveBeenCalledWith([STORAGE_KEYS.SYNC_PREF, STORAGE_KEYS.SETTINGS]);
    expect(spies.syncGet).toHaveBeenCalledTimes(1);
    expect(spies.syncGet).toHaveBeenCalledWith([STORAGE_KEYS.SETTINGS]);

    // Display and zoom fetched only once across rotate + applyResize
    expect(spies.displayGetInfo).toHaveBeenCalledTimes(1);
    expect(spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    // windows.get called only for initial fetch + verifyAndCorrectPosition (not re-fetched in applyResize or end)
    expect(spies.windowsGet).toHaveBeenCalledTimes(2);

    // Initial viewport was 800x600 -> rotated to 600x800
    const firstUpdate = spies.windowsUpdate.mock.calls[0][1];
    expect(firstUpdate.width).toBe(600 + 16);
    expect(firstUpdate.height).toBe(800 + 88);
    expect(dims.viewportWidth).toBe(600);
    expect(dims.viewportHeight).toBe(800);
    expect(dims.canUndo).toBe(true);
  });

  it('GET_CURRENT_DIMENSIONS batches session reads and writes into single calls', async () => {
    const { mockChrome, spies, sessionStore } = createMockChrome();
    (globalThis as Record<string, unknown>).chrome = mockChrome;

    vi.resetModules();
    const { getCurrentDimensions } = await import('../src/background/index');

    const dims = await getCurrentDimensions(undefined, false, 10);

    expect(spies.sessionGet).toHaveBeenCalledTimes(1);
    expect(spies.sessionSet).toHaveBeenCalledTimes(1);
    expect(sessionStore).toHaveProperty('framesize_screen_cache');
    expect(sessionStore).toHaveProperty('framesize_overhead_cache');
    expect(dims.viewportWidth).toBe(1280);
    expect(dims.viewportHeight).toBe(720);
  });

  it('APPLY_RESIZE parallelizes independent session writes and does not fetch presets', async () => {
    const { mockChrome, spies, sessionStore } = createMockChrome();

    // Track concurrent in-flight session.set calls to confirm parallelization
    let inFlightWrites = 0;
    let maxConcurrentWrites = 0;
    spies.sessionSet.mockImplementation(async (vals: Record<string, unknown>) => {
      inFlightWrites++;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, inFlightWrites);
      await new Promise((r) => setTimeout(r, 10));
      Object.assign(sessionStore, vals);
      inFlightWrites--;
    });

    (globalThis as Record<string, unknown>).chrome = mockChrome;

    vi.resetModules();
    const { applyResize } = await import('../src/background/index');

    const dims = await applyResize({
      width: 1024,
      height: 768,
      target: 'viewport',
      alignment: 'center',
      windowId: 10,
    });

    expect(spies.localGet).toHaveBeenCalledTimes(1);
    expect(spies.localGet).toHaveBeenCalledWith([STORAGE_KEYS.SYNC_PREF, STORAGE_KEYS.SETTINGS]);
    expect(spies.displayGetInfo).toHaveBeenCalledTimes(1);
    expect(spies.tabsGetZoom).toHaveBeenCalledTimes(1);
    // pushUndoSnapshot and preSessionWrites (screen+overhead) run concurrently
    expect(maxConcurrentWrites).toBeGreaterThanOrEqual(2);
    expect(dims.viewportWidth).toBe(1024);
    expect(dims.viewportHeight).toBe(768);
    expect(dims.canUndo).toBe(true);
  });
});
