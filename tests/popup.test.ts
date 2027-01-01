import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions, Preset } from '../src/shared/types';
import { createFakeElement } from './helpers/fakeDom';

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

  it('saveNewPreset merges against latest storage and rolls back with localized toast on local.set rejection', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakeElement());
      }
      return elements.get(id)!;
    };

    const initialPresets: Preset[] = [
      { id: 'p1', title: 'Laptop', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
    ];
    let storedPresets: Preset[] = structuredClone(initialPresets);
    let failLocalSet = false;

    const localGet = vi.fn(async () => ({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: structuredClone(storedPresets),
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, language: 'en', syncEnabled: false },
    }));
    const localSet = vi.fn(async (items: Record<string, unknown>) => {
      if (failLocalSet) {
        throw new Error('QUOTA_BYTES exceeded');
      }
      if (Array.isArray(items[STORAGE_KEYS.PRESETS])) {
        storedPresets = structuredClone(items[STORAGE_KEYS.PRESETS] as Preset[]);
      }
    });

    const dims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 1280,
      windowHeight: 800,
      viewportWidth: 1264,
      viewportHeight: 712,
      zoom: 1,
      canUndo: false,
      pageStatus: 'ready',
      isRestrictedPage: false,
      screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, systemDpr: 1 },
    };

    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
    };
    delete g.browser;
    g.chrome = {
      storage: { local: { get: localGet, set: localSet } },
      windows: { getCurrent: vi.fn().mockResolvedValue({ id: 7 }) },
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: true, data: dims }),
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

    expect(getEl('preset-list').children).toHaveLength(1);

    // Simulate another preset added from Settings before user clicks capture in popup
    storedPresets.push({
      id: 'settings-added',
      title: 'Tablet',
      width: 768,
      height: 1024,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    });

    await getEl('btn-capture').dispatchEvent('click');
    expect(storedPresets).toHaveLength(3);
    expect(storedPresets.map((p) => p.id)).toContain('settings-added');
    expect(getEl('preset-list').children).toHaveLength(3);

    // Now simulate local.set failure on custom save -> reverts list and shows saveFailedNotice
    failLocalSet = true;
    getEl('input-width').value = '800';
    getEl('input-height').value = '600';
    await getEl('btn-save-custom').dispatchEvent('click');

    const t = createTranslator('en');
    expect(getEl('preset-list').children).toHaveLength(3);
    expect(getEl('toast').textContent).toBe(t('saveFailedNotice'));
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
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

type FakeElement = ReturnType<typeof createFakeElement>;

async function triggerClick(el: FakeElement): Promise<void> {
  const clickCall = el.addEventListener.mock.calls.find(([event]) => event === 'click');
  expect(clickCall).toBeDefined();
  const handler = clickCall![1] as () => unknown;
  await handler();
}

function makeDims(overrides: Partial<CurrentDimensions> = {}): CurrentDimensions {
  return {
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
    ...overrides,
  };
}

async function setupPopupHarness(
  sendMessageImpl: (msg: unknown) => Promise<unknown>
): Promise<{
  getEl: (id: string) => FakeElement;
  sendMessage: ReturnType<typeof vi.fn>;
  windowsGetCurrent: ReturnType<typeof vi.fn>;
}> {
  const elements = new Map<string, FakeElement>();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      elements.set(id, createFakeElement());
    }
    return elements.get(id)!;
  };

  const localGet = vi.fn().mockResolvedValue({
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.PRESETS]: [],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false, language: 'en' },
  });
  const windowsGetCurrent = vi.fn().mockResolvedValue({ id: 7 });
  const sendMessage = vi.fn().mockImplementation(sendMessageImpl);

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
  return { getEl, sendMessage, windowsGetCurrent };
}

describe('popup toolbar actions and retry banner', () => {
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

  const expectedScreen = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };

  it('dispatches toolbar actions with expected payloads, UI updates, and toast behavior', async () => {
    const initialDims = makeDims({ viewportWidth: 1280, viewportHeight: 720, zoom: 0.75 });
    const responses: Record<string, CurrentDimensions> = {
      GET_CURRENT_DIMENSIONS: initialDims,
      CENTER_WINDOW: makeDims({ viewportWidth: 1280, viewportHeight: 720 }),
      RESET_ZOOM: makeDims({ viewportWidth: 1280, viewportHeight: 720, zoom: 1 }),
      ROTATE_WINDOW: makeDims({
        viewportWidth: 720,
        viewportHeight: 1280,
        windowWidth: 736,
        windowHeight: 1368,
      }),
      UNDO_RESIZE: makeDims({
        viewportWidth: 1024,
        viewportHeight: 768,
        windowWidth: 1040,
        windowHeight: 856,
        canUndo: false,
      }),
      MAXIMIZE_WINDOW: makeDims({
        viewportWidth: 1904,
        viewportHeight: 960,
        windowWidth: 1920,
        windowHeight: 1040,
      }),
    };

    const { getEl, sendMessage } = await setupPopupHarness(async (msg) => {
      const { type } = msg as { type: string };
      return { ok: true, data: responses[type] };
    });

    const toast = getEl('toast');

    // btn-center: includes screen and shows centeredToast
    await triggerClick(getEl('btn-center'));
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'CENTER_WINDOW',
      screen: expectedScreen,
      windowId: 7,
    });
    expect(toast.textContent).toBe('Window centered');
    expect(toast.classList.contains('show')).toBe(true);

    // zoom-pill: includes screen and shows zoomResetToast
    await triggerClick(getEl('zoom-pill'));
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'RESET_ZOOM',
      screen: expectedScreen,
      windowId: 7,
    });
    expect(toast.textContent).toBe('Page zoom reset to 100%');
    expect(getEl('zoom-pill').classList.contains('hidden')).toBe(true);

    // btn-rotate: includes screen, updates dimensions, and shows rotatedToast
    await triggerClick(getEl('btn-rotate'));
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'ROTATE_WINDOW',
      screen: expectedScreen,
      windowId: 7,
    });
    expect(getEl('val-viewport').textContent).toBe('720 × 1280');
    expect(toast.textContent).toBe('Window rotated');

    // btn-undo: omits screen, updates undo button state, and shows undoneToast
    await triggerClick(getEl('btn-undo'));
    const undoMsg = sendMessage.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(undoMsg).toEqual({ type: 'UNDO_RESIZE', windowId: 7 });
    expect('screen' in undoMsg).toBe(false);
    expect(getEl('val-viewport').textContent).toBe('1024 × 768');
    expect(getEl('btn-undo').disabled).toBe(true);
    expect(toast.textContent).toBe('Restored previous size');

    // btn-maximize: omits screen, updates metrics, and does NOT show a toast
    toast.textContent = '';
    toast.classList.remove('show');
    await triggerClick(getEl('btn-maximize'));
    const maxMsg = sendMessage.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(maxMsg).toEqual({ type: 'MAXIMIZE_WINDOW', windowId: 7 });
    expect('screen' in maxMsg).toBe(false);
    expect(getEl('val-window').textContent).toBe('1920 × 1040');
    expect(toast.textContent).toBe('');
    expect(toast.classList.contains('show')).toBe(false);
  });

  it('shows an error toast and logs when a toolbar action fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getEl } = await setupPopupHarness(async (msg) => {
      const { type } = msg as { type: string };
      if (type === 'GET_CURRENT_DIMENSIONS') {
        return { ok: true, data: makeDims() };
      }
      return { ok: false, error: 'Cannot rotate maximized window' };
    });

    await triggerClick(getEl('btn-rotate'));

    expect(errorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
    const toast = getEl('toast');
    expect(toast.textContent).toBe('Cannot rotate maximized window');
    expect(toast.classList.contains('show')).toBe(true);
  });

  it('renders retry banner on dimension load error and retries via loadCurrentDimensions', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let attempt = 0;
    const recoveredDims = makeDims({ viewportWidth: 1600, viewportHeight: 900 });

    const { getEl, sendMessage } = await setupPopupHarness(async () => {
      attempt += 1;
      if (attempt <= 2) {
        return { ok: false, error: `Load failed #${attempt}` };
      }
      return { ok: true, data: recoveredDims };
    });

    const banner = getEl('restricted-banner');
    expect(banner.classList.contains('error')).toBe(true);
    expect(banner.classList.contains('hidden')).toBe(false);
    expect((banner.children[0] as FakeElement).textContent).toBe(
      'Could not read current window dimensions'
    );
    const firstRetryBtn = banner.children[1] as FakeElement;
    expect(firstRetryBtn.textContent).toBe('Retry');

    // First retry fails: loadCurrentDimensions logs console.error and re-renders retry banner
    await triggerClick(firstRetryBtn);
    await vi.waitFor(() => {
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });
    expect(errorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
    expect(banner.classList.contains('error')).toBe(true);
    expect(banner.classList.contains('hidden')).toBe(false);

    // Second retry succeeds: metrics update and error banner hides
    const secondRetryBtn = banner.children[1] as FakeElement;
    await triggerClick(secondRetryBtn);
    await vi.waitFor(() => {
      expect(getEl('val-viewport').textContent).toBe('1600 × 900');
    });
    expect(banner.classList.contains('hidden')).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'GET_CURRENT_DIMENSIONS',
      screen: expectedScreen,
      windowId: 7,
    });
  });
});
