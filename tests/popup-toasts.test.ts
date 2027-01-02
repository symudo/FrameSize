import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const children: unknown[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();

  const dispatch = (event: string, ...args: unknown[]): void => {
    const list = listeners.get(event) ?? [];
    for (const listener of list) {
      listener(...args);
    }
  };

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
    dispatchEvent: dispatch,
    click: () => dispatch('click'),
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

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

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

  async function initPopupForToastTest(
    sendMessageImpl: (message: { type: string }) => Promise<unknown>,
    language: 'auto' | 'en' | 'zh' = 'en'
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
      zoom: 1.25,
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
        {
          id: 'p1',
          title: 'Laptop',
          width: 1440,
          height: 900,
          target: 'viewport',
          icon: 'laptop',
          alignment: 'center',
        },
      ],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false, language },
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
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        width: 1920,
        height: 1080,
      },
      devicePixelRatio: 1,
      close: vi.fn(),
      setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) =>
        globalThis.setTimeout(...args),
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

  it('shows error toast for btn-center on { ok: false, error } and auto-hides after 1800ms', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToastTest(async (message) => {
      if (message.type === 'CENTER_WINDOW') {
        return { ok: false, error: 'Center failed' };
      }
      return { ok: true };
    });

    getEl('btn-center').click();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CENTER_WINDOW', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Center failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));

    vi.advanceTimersByTime(1799);
    expect(getEl('toast').classList.contains('show')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(getEl('toast').classList.contains('show')).toBe(false);
  });

  it('falls back to "Background error" for btn-maximize when response is { ok: false } without error text', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToastTest(async (message) => {
      if (message.type === 'MAXIMIZE_WINDOW') {
        return { ok: false };
      }
      return { ok: true };
    });

    getEl('btn-maximize').click();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MAXIMIZE_WINDOW', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Background error');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));

    vi.advanceTimersByTime(1800);
    expect(getEl('toast').classList.contains('show')).toBe(false);
  });

  it('falls back to "Operation failed" for btn-rotate when sendMessage rejects with an empty Error', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToastTest(async (message) => {
      if (message.type === 'ROTATE_WINDOW') {
        throw new Error('');
      }
      return { ok: true };
    });

    getEl('btn-rotate').click();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ROTATE_WINDOW', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Operation failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));

    vi.advanceTimersByTime(1800);
    expect(getEl('toast').classList.contains('show')).toBe(false);
  });

  it('formats non-Error rejections with String(err) for zoom-pill', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToastTest(async (message) => {
      if (message.type === 'RESET_ZOOM') {
        throw 'Zoom locked';
      }
      return { ok: true };
    });

    getEl('zoom-pill').click();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'RESET_ZOOM', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Zoom locked');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', 'Zoom locked');

    vi.advanceTimersByTime(1800);
    expect(getEl('toast').classList.contains('show')).toBe(false);
  });

  it('falls back to "Operation failed" for btn-undo when sendMessage rejects with an empty non-Error value', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl, sendMessage } = await initPopupForToastTest(async (message) => {
      if (message.type === 'UNDO_RESIZE') {
        throw '';
      }
      return { ok: true };
    });

    getEl('btn-undo').click();
    await flushMicrotasks();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'UNDO_RESIZE', windowId: 7 })
    );
    expect(getEl('toast').textContent).toBe('Operation failed');
    expect(getEl('toast').classList.contains('show')).toBe(true);
    expect(consoleErrorSpy).toHaveBeenCalledWith('[FrameSize]', '');

    vi.advanceTimersByTime(1800);
    expect(getEl('toast').classList.contains('show')).toBe(false);
  });

  it('localizes known error codes in Chinese, passes through unknown errors, and localizes empty error fallback', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl } = await initPopupForToastTest(async (message) => {
      if (message.type === 'CENTER_WINDOW') {
        return { ok: false, errorCode: 'NO_ACTIVE_WINDOW', error: 'No active browser window' };
      }
      if (message.type === 'ROTATE_WINDOW') {
        return { ok: false, errorCode: 'PRESET_NOT_FOUND', error: 'Preset not found: p1' };
      }
      if (message.type === 'MAXIMIZE_WINDOW') {
        return { ok: false };
      }
      if (message.type === 'UNDO_RESIZE') {
        return { ok: false, error: 'Raw browser runtime failure' };
      }
      if (message.type === 'RESET_ZOOM') {
        throw new Error('');
      }
      return { ok: true };
    }, 'zh');

    getEl('btn-center').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('未找到活动浏览器窗口');

    getEl('btn-rotate').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('未找到对应的尺寸预设');

    getEl('btn-maximize').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('后台服务发生错误');

    getEl('btn-undo').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('Raw browser runtime failure');

    getEl('zoom-pill').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('操作失败');
    expect(consoleErrorSpy).toHaveBeenCalledTimes(5);
  });

  it('localizes structured background error codes in English', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl } = await initPopupForToastTest(async (message) => {
      if (message.type === 'CENTER_WINDOW') {
        return { ok: false, errorCode: 'NO_ACTIVE_WINDOW', error: 'No active browser window' };
      }
      if (message.type === 'ROTATE_WINDOW') {
        return { ok: false, errorCode: 'PRESET_NOT_FOUND', error: 'Preset not found: p1' };
      }
      return { ok: true };
    }, 'en');

    getEl('btn-center').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('No active browser window');

    getEl('btn-rotate').click();
    await flushMicrotasks();
    expect(getEl('toast').textContent).toBe('Preset not found');
  });
});
