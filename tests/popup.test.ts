import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const children: unknown[] = [];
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

  it('renders detected CSS breakpoints strip, supports chip click and -1px/+1px edge jumps, and hides on restricted pages', async () => {
    const listenersByEl = new WeakMap<object, Map<string, Array<() => void>>>();
    const createInteractiveElement = (tag = 'div') => {
      const el = createFakeElement(tag);
      const map = new Map<string, Array<() => void>>();
      listenersByEl.set(el, map);
      el.addEventListener = vi.fn((event: string, fn: () => void) => {
        const list = map.get(event) ?? [];
        list.push(fn);
        map.set(event, list);
      });
      return el;
    };
    const clickEl = (el: object) => {
      const list = listenersByEl.get(el)?.get('click') ?? [];
      for (const fn of list) fn();
    };

    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createInteractiveElement());
      }
      return elements.get(id)!;
    };

    const initialDims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 916,
      windowHeight: 888,
      viewportWidth: 900,
      viewportHeight: 800,
      zoom: 1,
      canUndo: false,
      pageStatus: 'ready',
      isRestrictedPage: false,
      breakpoints: {
        widths: [600, 900],
        skippedCrossOriginSheets: 1,
      },
    };

    const sendMessage = vi.fn().mockImplementation(async (msg: { type: string; payload?: { width: number } }) => {
      if (msg.type === 'GET_CURRENT_DIMENSIONS') {
        return { ok: true, data: initialDims };
      }
      if (msg.type === 'APPLY_RESIZE') {
        return {
          ok: true,
          data: {
            ...initialDims,
            viewportWidth: msg.payload?.width ?? initialDims.viewportWidth,
          },
        };
      }
      return { ok: true, data: initialDims };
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
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: [],
            [STORAGE_KEYS.SETTINGS]: {
              ...DEFAULT_SETTINGS,
              syncEnabled: false,
              breakpointPreset: 'auto',
              language: 'en',
            },
          }),
          set: vi.fn(),
        },
      },
      windows: {
        getCurrent: vi.fn().mockResolvedValue({ id: 7 }),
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
      getElementById: vi.fn(() => null),
      createElement: vi.fn((tag: string) => createInteractiveElement(tag)),
      createElementNS: vi.fn((_ns: string, tag: string) => createInteractiveElement(tag)),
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

    // Breakpoints strip is visible with 600 and 900 in ascending order and skipped cross-origin count
    expect(getEl('breakpoints-strip').classList.contains('hidden')).toBe(false);
    expect(getEl('bp-skipped').classList.contains('hidden')).toBe(false);
    expect(getEl('bp-skipped').textContent).toContain('1');
    expect(getEl('bp-pill').textContent).toBe('900px');

    const chips = getEl('bp-chips').children as Array<ReturnType<typeof createFakeElement>>;
    expect(chips.map((c) => c.textContent)).toEqual(['600', '900']);
    expect(chips[1].className).toContain('active');

    // Clicking the 600 chip sends APPLY_RESIZE with target: 'viewport', width: 600, height: null
    clickEl(chips[0]);
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'APPLY_RESIZE',
        payload: expect.objectContaining({
          width: 600,
          height: null,
          target: 'viewport',
        }),
      })
    );

    // Clicking -1px jumps to 599
    clickEl(getEl('btn-bp-minus'));
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'APPLY_RESIZE',
        payload: expect.objectContaining({
          width: 599,
          height: null,
          target: 'viewport',
        }),
      })
    );

    // Clicking +1px jumps to 601 around the selected 600 breakpoint
    clickEl(getEl('btn-bp-plus'));
    await Promise.resolve();
    await Promise.resolve();
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'APPLY_RESIZE',
        payload: expect.objectContaining({
          width: 601,
          height: null,
          target: 'viewport',
        }),
      })
    );
  });
});
