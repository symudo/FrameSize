import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const children: unknown[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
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
    addEventListener: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
    }),
    dispatchEvent(event: string) {
      for (const handler of listeners.get(event) ?? []) {
        handler();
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

describe('popup status banner ARIA live regions', () => {
  const tEn = createTranslator('en');

  function makeDims(overrides: Partial<CurrentDimensions> = {}): CurrentDimensions {
    return {
      windowId: 7,
      windowWidth: 1456,
      windowHeight: 988,
      viewportWidth: 1440,
      viewportHeight: 900,
      zoom: 1,
      canUndo: false,
      pageStatus: 'ready',
      isRestrictedPage: false,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
      ...overrides,
    };
  }

  async function setupPopupHarness(options: {
    sendMessage: ReturnType<typeof vi.fn>;
    omitLiveRegions?: boolean;
  }) {
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (
        options.omitLiveRegions &&
        (id === 'banner-status-live' || id === 'banner-alert-live')
      ) {
        return null;
      }
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    const rafQueue = new Map<number, () => void>();
    let nextRafId = 1;
    const requestAnimationFrame = vi.fn((cb: () => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue.delete(id);
    });
    const flushAnimationFrames = () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb();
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
            [STORAGE_KEYS.PRESETS]: [],
            [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, language: 'en', syncEnabled: false },
          }),
          set: vi.fn(),
        },
      },
      windows: {
        getCurrent: vi.fn().mockResolvedValue({ id: 7 }),
      },
      runtime: {
        sendMessage: options.sendMessage,
        openOptionsPage: vi.fn(),
      },
    };
    g.window = {
      screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, width: 1920, height: 1080 },
      devicePixelRatio: 1,
      close: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame,
      cancelAnimationFrame,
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

    return { init, getEl, requestAnimationFrame, cancelAnimationFrame, flushAnimationFrames };
  }

  afterEach(() => {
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

  it('populates #banner-alert-live on error, re-announces repeated retry failures on next animation frame, and clears on ready', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Background unavailable' })
      .mockResolvedValueOnce({ ok: false, error: 'Still unavailable' })
      .mockResolvedValueOnce({ ok: true, data: makeDims({ pageStatus: 'ready' }) });

    const { init, getEl, requestAnimationFrame, flushAnimationFrames } = await setupPopupHarness({
      sendMessage,
    });

    await init();

    const banner = getEl('restricted-banner')!;
    const statusLive = getEl('banner-status-live')!;
    const alertLive = getEl('banner-alert-live')!;

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('error')).toBe(true);
    expect(alertLive.textContent).toBe(tEn('loadDimensionsError'));
    expect(statusLive.textContent).toBe('');

    // Click Retry -> fails again with the same message
    const retryBtn = banner.children[1] as ReturnType<typeof createFakeElement>;
    retryBtn.dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(alertLive.textContent).toBe('');
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);

    flushAnimationFrames();
    expect(alertLive.textContent).toBe(tEn('loadDimensionsError'));
    expect(statusLive.textContent).toBe('');

    // Click Retry again -> succeeds with ready status, clearing both regions
    const retryBtn2 = banner.children[1] as ReturnType<typeof createFakeElement>;
    retryBtn2.dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(banner.classList.contains('hidden')).toBe(true);
    expect(alertLive.textContent).toBe('');
    expect(statusLive.textContent).toBe('');
  });

  it('cancels pending error re-announcement if banner transitions to hidden before animation frame fires', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Failed 1' })
      .mockResolvedValueOnce({ ok: false, error: 'Failed 2' })
      .mockResolvedValueOnce({ ok: true, data: makeDims({ pageStatus: 'ready' }) });

    const { init, getEl, cancelAnimationFrame, flushAnimationFrames } = await setupPopupHarness({
      sendMessage,
    });

    await init();

    const banner = getEl('restricted-banner')!;
    const alertLive = getEl('banner-alert-live')!;

    // Trigger repeated error (schedules rAF)
    (banner.children[1] as ReturnType<typeof createFakeElement>).dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(alertLive.textContent).toBe('');

    // Trigger successful Retry before rAF fires
    (banner.children[1] as ReturnType<typeof createFakeElement>).dispatchEvent('click');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(cancelAnimationFrame).toHaveBeenCalledTimes(1);
    flushAnimationFrames();
    expect(alertLive.textContent).toBe('');
  });

  it('populates #banner-status-live on needs-reload, announces reloadingTab during reload, and clears on ready', async () => {
    let resolveReload!: (val: { ok: boolean; data: CurrentDimensions }) => void;
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: makeDims({
          pageStatus: 'needs-reload',
          viewportWidth: null,
          viewportHeight: null,
        }),
      })
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean; data: CurrentDimensions }>((resolve) => {
            resolveReload = resolve;
          })
      );

    const { init, getEl } = await setupPopupHarness({ sendMessage });
    await init();

    const banner = getEl('restricted-banner')!;
    const statusLive = getEl('banner-status-live')!;
    const alertLive = getEl('banner-alert-live')!;

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('needs-reload')).toBe(true);
    expect(statusLive.textContent).toBe(tEn('needsReloadHint'));
    expect(alertLive.textContent).toBe('');

    // Click Reload -> announces reloadingTab while in flight
    const reloadBtn = banner.children[1] as ReturnType<typeof createFakeElement>;
    reloadBtn.dispatchEvent('click');

    expect(statusLive.textContent).toBe(tEn('reloadingTab'));
    expect(alertLive.textContent).toBe('');
    const reloadingBtn = banner.children[1] as ReturnType<typeof createFakeElement>;
    expect(reloadingBtn.disabled).toBe(true);
    expect(reloadingBtn.textContent).toBe(tEn('reloadingTab'));

    // Flush microtask so getPopupWindowId() resolves and RELOAD_ACTIVE_TAB is dispatched
    await Promise.resolve();

    // Reload finishes -> ready clears both live regions
    resolveReload({ ok: true, data: makeDims({ pageStatus: 'ready' }) });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(banner.classList.contains('hidden')).toBe(true);
    expect(statusLive.textContent).toBe('');
    expect(alertLive.textContent).toBe('');
  });

  it('populates #banner-status-live on restricted pages and leaves #banner-alert-live empty', async () => {
    const sendMessage = vi.fn().mockResolvedValueOnce({
      ok: true,
      data: makeDims({
        pageStatus: 'restricted',
        isRestrictedPage: true,
        viewportWidth: null,
        viewportHeight: null,
      }),
    });

    const { init, getEl } = await setupPopupHarness({ sendMessage });
    await init();

    const banner = getEl('restricted-banner')!;
    const statusLive = getEl('banner-status-live')!;
    const alertLive = getEl('banner-alert-live')!;

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(statusLive.textContent).toBe(tEn('restrictedHint'));
    expect(alertLive.textContent).toBe('');
  });

  it('clears both live regions when pageStatus is ready', async () => {
    const sendMessage = vi.fn().mockResolvedValueOnce({
      ok: true,
      data: makeDims({ pageStatus: 'ready' }),
    });

    const { init, getEl } = await setupPopupHarness({ sendMessage });
    getEl('banner-status-live')!.textContent = 'stale status';
    getEl('banner-alert-live')!.textContent = 'stale alert';

    await init();

    expect(getEl('restricted-banner')!.classList.contains('hidden')).toBe(true);
    expect(getEl('banner-status-live')!.textContent).toBe('');
    expect(getEl('banner-alert-live')!.textContent).toBe('');
  });

  it('does not throw when live-region elements are absent from the DOM', async () => {
    const sendMessage = vi.fn().mockResolvedValueOnce({
      ok: false,
      error: 'No live region nodes',
    });

    const { init, getEl } = await setupPopupHarness({
      sendMessage,
      omitLiveRegions: true,
    });

    await expect(init()).resolves.toBeUndefined();
    expect(getEl('restricted-banner')!.classList.contains('error')).toBe(true);
  });
});
