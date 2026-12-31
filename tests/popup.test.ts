import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const children: unknown[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  return {
    tagName: tag.toUpperCase(),
    textContent: '',
    title: '',
    value: '',
    placeholder: '',
    disabled: false,
    className: '',
    style: {},
    dataset: {},
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c: string) => classes.has(c),
    },
    addEventListener: vi.fn((event: string, listener: (...args: unknown[]) => unknown) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    }),
    trigger: async (event: string, ...args: unknown[]) => {
      const list = listeners.get(event) ?? [];
      for (const listener of list) {
        await listener(...args);
      }
    },
    appendChild: vi.fn((child: unknown) => {
      children.push(child);
      return child;
    }),
    append: vi.fn((...nodes: unknown[]) => {
      children.push(...nodes);
    }),
    replaceChildren: vi.fn((...nodes: unknown[]) => {
      children.length = 0;
      children.push(...nodes);
    }),
    querySelector: vi.fn(() => null),
    querySelectorAll: vi.fn(() => []),
    setAttribute: vi.fn(),
    getAttribute: vi.fn(() => null),
    contains: vi.fn(() => false),
    scrollIntoView: vi.fn(),
    children,
  };
}

describe('popup startup parallelization', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
  });

  it('dispatches GET_CURRENT_DIMENSIONS without waiting for loadAppData to resolve', async () => {
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    let resolveStorage!: (val: Record<string, unknown>) => void;
    const localGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveStorage = resolve;
        })
    );

    const dims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 1456,
      windowHeight: 988,
      viewportWidth: 1440,
      viewportHeight: 900,
      zoom: 1,
      canUndo: true,
      pageStatus: 'ready',
      isRestrictedPage: false,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
    };

    const windowsGetCurrent = vi.fn().mockResolvedValue({ id: 7 });
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, data: dims });

    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.browser;
    g.chrome = {
      storage: {
        local: { get: localGet, set: vi.fn() },
      },
      windows: {
        getCurrent: windowsGetCurrent,
      },
      runtime: {
        sendMessage,
        openOptionsPage: vi.fn(),
      },
    };
    g.window = {
      screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, width: 1920, height: 1080 },
      devicePixelRatio: 1,
      close: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    g.document = {
      documentElement: { lang: '' },
      // Return null during module import so auto-init does not fire before we call init() explicitly
      getElementById: vi.fn(() => null),
      createElement: vi.fn((tag: string) => createFakeElement(tag)),
      createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
      addEventListener: vi.fn(),
      querySelectorAll: vi.fn(() => []),
      activeElement: null,
    };

    vi.resetModules();
    const { init } = await import('../src/popup/index');

    // Now wire up getElementById for the explicit init() invocation
    (g.document as { getElementById: ReturnType<typeof vi.fn> }).getElementById.mockImplementation(
      (id: string) => getEl(id)
    );

    const initPromise = init();

    // Flush microtasks so getPopupWindowId().then(sendBg) runs while loadAppData() is still pending
    await Promise.resolve();
    await Promise.resolve();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(windowsGetCurrent).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'GET_CURRENT_DIMENSIONS',
        windowId: 7,
      })
    );

    // Now resolve storage and await init completion
    resolveStorage({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [
        { id: 'p1', title: 'Laptop', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
      ],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
    });

    await initPromise;

    expect(getEl('val-viewport').textContent).toBe('1440 × 900');
    expect(getEl('val-window').textContent).toBe('1456 × 988');
    expect(getEl('btn-undo').disabled).toBe(false);
  });
});

describe('popup toolbar error toasts', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
  });

  async function initPopupForToolbarTest(
    sendMessageImpl: (message: { type: string }) => Promise<unknown>
  ) {
    vi.useFakeTimers();
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    const dims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 1456,
      windowHeight: 988,
      viewportWidth: 1440,
      viewportHeight: 900,
      zoom: 1,
      canUndo: true,
      pageStatus: 'ready',
      isRestrictedPage: false,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
    };

    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [
        { id: 'p1', title: 'Laptop', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
      ],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
    });
    const windowsGetCurrent = vi.fn().mockResolvedValue({ id: 7 });
    const sendMessage = vi.fn().mockImplementation((message: { type: string }) => {
      if (message.type === 'GET_CURRENT_DIMENSIONS') {
        return Promise.resolve({ ok: true, data: dims });
      }
      return sendMessageImpl(message);
    });

    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.browser;
    g.chrome = {
      storage: {
        local: { get: localGet, set: vi.fn() },
      },
      windows: {
        getCurrent: windowsGetCurrent,
      },
      runtime: {
        sendMessage,
        openOptionsPage: vi.fn(),
      },
    };
    g.window = {
      screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, width: 1920, height: 1080 },
      devicePixelRatio: 1,
      close: vi.fn(),
      setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
    };
    g.document = {
      documentElement: { lang: '' },
      getElementById: vi.fn(() => null),
      createElement: vi.fn((tag: string) => createFakeElement(tag)),
      createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
      addEventListener: vi.fn(),
      querySelectorAll: vi.fn(() => []),
      activeElement: null,
    };

    vi.resetModules();
    const { init } = await import('../src/popup/index');

    (g.document as { getElementById: ReturnType<typeof vi.fn> }).getElementById.mockImplementation(
      (id: string) => getEl(id)
    );

    await init();
    return { getEl, sendMessage };
  }

  it('shows error toast when btn-center receives { ok: false, error: "Center failed" }', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToolbarTest(async (message) => {
      if (message.type === 'CENTER_WINDOW') {
        return { ok: false, error: 'Center failed' };
      }
      return { ok: true };
    });

    await getEl('btn-center').trigger('click');

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CENTER_WINDOW', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Center failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
  });

  it('shows "Operation failed" fallback toast when btn-rotate rejects with an empty error message', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToolbarTest(async (message) => {
      if (message.type === 'ROTATE_WINDOW') {
        throw new Error('');
      }
      return { ok: true };
    });

    await getEl('btn-rotate').trigger('click');

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ROTATE_WINDOW', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Operation failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
  });

  it('shows "Operation failed" fallback toast when btn-undo rejects with an empty error message', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToolbarTest(async (message) => {
      if (message.type === 'UNDO_RESIZE') {
        throw new Error('');
      }
      return { ok: true };
    });

    await getEl('btn-undo').trigger('click');

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'UNDO_RESIZE', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Operation failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
  });
});
