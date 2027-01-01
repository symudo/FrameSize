import { afterEach, describe, expect, it, vi } from 'vitest';

function makeWindow(
  id: number,
  type: chrome.windows.windowTypeEnum,
  focused: boolean,
  activeTabId: number
): chrome.windows.Window {
  return {
    id,
    type,
    focused,
    alwaysOnTop: false,
    incognito: false,
    state: 'normal',
    width: type === 'popup' ? 600 : 1280,
    height: type === 'popup' ? 800 : 800,
    left: 100,
    top: 100,
    tabs: [
      { id: activeTabId - 1, active: false, windowId: id } as chrome.tabs.Tab,
      { id: activeTabId, active: true, windowId: id } as chrome.tabs.Tab,
    ],
  };
}

function setupWindowsMock(windows: chrome.windows.Window[]) {
  const byId = new Map<number, chrome.windows.Window>();
  for (const w of windows) {
    if (w.id !== undefined) {
      byId.set(w.id, w);
    }
  }

  const get = vi.fn().mockImplementation(async (windowId: number) => {
    const found = byId.get(windowId);
    if (!found) {
      throw new Error(`No window with id: ${windowId}`);
    }
    return found;
  });

  const getLastFocused = vi
    .fn()
    .mockImplementation(async (queryInfo?: chrome.windows.QueryOptions) => {
      const allowed = queryInfo?.windowTypes;
      const candidates = allowed
        ? windows.filter((w) => w.type !== undefined && allowed.includes(w.type))
        : windows;
      const focused = candidates.find((w) => w.focused) ?? candidates[0];
      if (!focused) {
        throw new Error('No matching window');
      }
      return focused;
    });

  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = {
    windows: {
      get,
      getLastFocused,
    },
  };

  return { get, getLastFocused };
}

describe('resolveActiveWindowAndTab', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('resolves an explicit non-negative integer windowId first (including 0)', async () => {
    const win0 = makeWindow(0, 'popup', false, 200);
    const win1 = makeWindow(1, 'normal', true, 100);
    const { get, getLastFocused } = setupWindowsMock([win1, win0]);

    const { resolveActiveWindowAndTab } = await import('../src/background/windowResolver');
    const result = await resolveActiveWindowAndTab(0);

    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(0, { populate: true });
    expect(getLastFocused).not.toHaveBeenCalled();
    expect(result.win.id).toBe(0);
    expect(result.tab?.id).toBe(200);
  });

  it('queries getLastFocused with normal and popup types when windowId is omitted or invalid', async () => {
    const normalWin = makeWindow(1, 'normal', false, 101);
    const popupWin = makeWindow(2, 'popup', true, 202);
    const { get, getLastFocused } = setupWindowsMock([normalWin, popupWin]);

    const { resolveActiveWindowAndTab } = await import('../src/background/windowResolver');

    for (const invalidId of [undefined, -1, Number.NaN, 1.5]) {
      const result = await resolveActiveWindowAndTab(invalidId);
      expect(result.win.id).toBe(2);
      expect(result.tab?.id).toBe(202);
    }

    expect(get).not.toHaveBeenCalled();
    expect(getLastFocused).toHaveBeenCalledTimes(4);
    for (const call of getLastFocused.mock.calls) {
      expect(call[0]).toEqual({ populate: true, windowTypes: ['normal', 'popup'] });
    }
  });

  it('falls back to last-focused normal/popup window when explicit windowId is stale and avoids devtools', async () => {
    const devtoolsWin = makeWindow(3, 'devtools', true, 303);
    const popupWin = makeWindow(2, 'popup', false, 202);
    const normalWin = makeWindow(1, 'normal', false, 101);
    const { get, getLastFocused } = setupWindowsMock([devtoolsWin, popupWin, normalWin]);

    const { resolveActiveWindowAndTab } = await import('../src/background/windowResolver');
    const result = await resolveActiveWindowAndTab(999);

    expect(get).toHaveBeenCalledWith(999, { populate: true });
    expect(getLastFocused).toHaveBeenCalledTimes(1);
    expect(getLastFocused).toHaveBeenCalledWith({
      populate: true,
      windowTypes: ['normal', 'popup'],
    });
    expect(result.win.id).toBe(2);
    expect(result.win.type).toBe('popup');
  });

  it('falls back to unrestricted getLastFocused when no normal or popup window exists', async () => {
    const appWin = makeWindow(5, 'app', true, 505);
    const { getLastFocused } = setupWindowsMock([appWin]);

    const { resolveActiveWindowAndTab } = await import('../src/background/windowResolver');
    const result = await resolveActiveWindowAndTab();

    expect(getLastFocused).toHaveBeenCalledTimes(2);
    expect(getLastFocused).toHaveBeenNthCalledWith(1, {
      populate: true,
      windowTypes: ['normal', 'popup'],
    });
    expect(getLastFocused).toHaveBeenNthCalledWith(2, { populate: true });
    expect(result.win.id).toBe(5);
    expect(result.tab?.id).toBe(505);
  });
});
