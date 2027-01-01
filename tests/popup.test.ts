import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const children: unknown[] = [];
  let textContent = '';
  return {
    tagName: tag.toUpperCase(),
    get textContent() {
      return textContent;
    },
    set textContent(val: string) {
      textContent = val;
      if (val === '') {
        children.length = 0;
      }
    },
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
    addEventListener: vi.fn(),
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

  it('renders disabled and conflict .kbd badge states with accessible tooltips', async () => {
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    const findElementsByClass = (
      root: ReturnType<typeof createFakeElement>,
      cls: string
    ): Array<ReturnType<typeof createFakeElement>> => {
      const found: Array<ReturnType<typeof createFakeElement>> = [];
      for (const child of root.children as Array<ReturnType<typeof createFakeElement>>) {
        if (child && typeof child === 'object') {
          if (child.className?.split(/\s+/).includes(cls) || child.classList?.contains(cls)) {
            found.push(child);
          }
          if (Array.isArray(child.children)) {
            found.push(...findElementsByClass(child, cls));
          }
        }
      }
      return found;
    };

    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.browser;
    g.chrome = {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: [
              { id: 'p1', title: 'Mobile', width: 375, height: 667, target: 'viewport', icon: 'mobile', alignment: 'center', shortcut: 'Alt+1' },
              { id: 'p2', title: 'Tablet', width: 768, height: 1024, target: 'viewport', icon: 'tablet', alignment: 'center', shortcut: 'Alt+1' },
              { id: 'p3', title: 'Rotate', width: 1280, height: 720, target: 'viewport', icon: 'laptop', alignment: 'center', shortcut: 'Alt+Shift+R' },
            ],
            [STORAGE_KEYS.SETTINGS]: {
              ...DEFAULT_SETTINGS,
              syncEnabled: false,
              enablePageShortcuts: true,
              language: 'en',
            },
          }),
          set: vi.fn(),
        },
      },
      commands: {
        getAll: vi.fn().mockResolvedValue([
          { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
        ]),
      },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            windowId: 7,
            windowWidth: 1456,
            windowHeight: 988,
            viewportWidth: 1440,
            viewportHeight: 900,
            zoom: 1,
            canUndo: false,
            pageStatus: 'ready',
            isRestrictedPage: false,
          } satisfies CurrentDimensions,
        }),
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

    const kbds = findElementsByClass(getEl('preset-list'), 'kbd');
    const applyBtns = findElementsByClass(getEl('preset-list'), 'preset-apply-btn');
    const srDescs = findElementsByClass(getEl('preset-list'), 'sr-only');
    expect(kbds).toHaveLength(3);
    expect(kbds[0].classList.contains('kbd-conflict')).toBe(false);
    expect(kbds[0].classList.contains('kbd-disabled')).toBe(false);
    expect(kbds[0].setAttribute).not.toHaveBeenCalledWith('aria-label', expect.anything());
    expect(applyBtns[0].setAttribute).not.toHaveBeenCalledWith('aria-describedby', expect.anything());

    expect(kbds[1].classList.contains('kbd-conflict')).toBe(true);
    expect(kbds[1].title).toContain('Mobile');
    expect(kbds[1].setAttribute).not.toHaveBeenCalledWith('aria-label', expect.anything());
    expect(applyBtns[1].setAttribute).toHaveBeenCalledWith('aria-describedby', 'popup-shortcut-desc-1');

    expect(kbds[2].classList.contains('kbd-conflict')).toBe(true);
    expect(kbds[2].title).toContain('Rotate window');
    expect(kbds[2].setAttribute).not.toHaveBeenCalledWith('aria-label', expect.anything());
    expect(applyBtns[2].setAttribute).toHaveBeenCalledWith('aria-describedby', 'popup-shortcut-desc-2');

    expect(srDescs).toHaveLength(2);
    expect(srDescs[0].textContent).toContain('Mobile');
    expect(srDescs[1].textContent).toContain('Rotate window');
  });

  it('renders disabled .kbd badges when enablePageShortcuts is false', async () => {
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    const findElementsByClass = (
      root: ReturnType<typeof createFakeElement>,
      cls: string
    ): Array<ReturnType<typeof createFakeElement>> => {
      const found: Array<ReturnType<typeof createFakeElement>> = [];
      for (const child of root.children as Array<ReturnType<typeof createFakeElement>>) {
        if (child && typeof child === 'object') {
          if (child.className?.split(/\s+/).includes(cls) || child.classList?.contains(cls)) {
            found.push(child);
          }
          if (Array.isArray(child.children)) {
            found.push(...findElementsByClass(child, cls));
          }
        }
      }
      return found;
    };

    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.browser;
    g.chrome = {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: [
              { id: 'p1', title: 'Mobile', width: 375, height: 667, target: 'viewport', icon: 'mobile', alignment: 'center', shortcut: 'Alt+1' },
            ],
            [STORAGE_KEYS.SETTINGS]: {
              ...DEFAULT_SETTINGS,
              syncEnabled: false,
              enablePageShortcuts: false,
              language: 'en',
            },
          }),
          set: vi.fn(),
        },
      },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({
          ok: true,
          data: {
            windowId: 7,
            windowWidth: 1456,
            windowHeight: 988,
            viewportWidth: 1440,
            viewportHeight: 900,
            zoom: 1,
            canUndo: false,
            pageStatus: 'ready',
            isRestrictedPage: false,
          } satisfies CurrentDimensions,
        }),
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

    const kbds = findElementsByClass(getEl('preset-list'), 'kbd');
    const applyBtns = findElementsByClass(getEl('preset-list'), 'preset-apply-btn');
    const srDescs = findElementsByClass(getEl('preset-list'), 'sr-only');
    expect(kbds).toHaveLength(1);
    expect(kbds[0].classList.contains('kbd-disabled')).toBe(true);
    expect(kbds[0].title).toContain('In-page shortcuts are off');
    expect(kbds[0].setAttribute).not.toHaveBeenCalledWith('aria-label', expect.anything());
    expect(applyBtns[0].setAttribute).toHaveBeenCalledWith('aria-describedby', 'popup-shortcut-desc-0');
    expect(srDescs).toHaveLength(1);
    expect(srDescs[0].textContent).toContain('In-page shortcuts are off');
  });
});
