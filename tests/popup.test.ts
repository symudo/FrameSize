import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions, Preset } from '../src/shared/types';

type EventHandler = (ev: Record<string, unknown>) => void;

interface FakeElement {
  id: string;
  tagName: string;
  textContent: string;
  title: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  type: string;
  className: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  parentElement: FakeElement | null;
  children: FakeElement[];
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, force?: boolean) => void;
    contains: (c: string) => boolean;
  };
  addEventListener: ReturnType<typeof vi.fn>;
  appendChild: ReturnType<typeof vi.fn>;
  append: ReturnType<typeof vi.fn>;
  replaceChildren: ReturnType<typeof vi.fn>;
  querySelector: ReturnType<typeof vi.fn>;
  querySelectorAll: ReturnType<typeof vi.fn>;
  setAttribute: ReturnType<typeof vi.fn>;
  getAttribute: ReturnType<typeof vi.fn>;
  contains: (target: unknown) => boolean;
  closest: (selector: string) => FakeElement | null;
  focus: ReturnType<typeof vi.fn>;
  scrollIntoView: ReturnType<typeof vi.fn>;
  click: () => void;
  submit: () => { preventDefault: ReturnType<typeof vi.fn> };
}

class FakeButtonElement {}

function matchesSimple(el: FakeElement, token: string): boolean {
  if (token.startsWith('#')) return el.id === token.slice(1);
  if (token.startsWith('.')) return el.classList.contains(token.slice(1));
  return el.tagName === token.toUpperCase();
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  const tokens = selector.trim().split(/\s+/);
  if (!matchesSimple(el, tokens[tokens.length - 1])) return false;
  if (tokens.length === 1) return true;
  let cur = el.parentElement;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cur && !matchesSimple(cur, tokens[i])) cur = cur.parentElement;
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function queryTree(root: FakeElement, selector: string): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement) => {
    for (const child of node.children) {
      if (matchesSelector(child, selector)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function createFakeElement(
  tag = 'div',
  docRef: { activeElement: FakeElement | null } | null = null
): FakeElement {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const listeners = new Map<string, EventHandler[]>();
  const children: FakeElement[] = [];
  let text = '';

  const attach = (node: FakeElement) => {
    node.parentElement = el;
    children.push(node);
  };
  const detachAll = () => {
    for (const child of children) child.parentElement = null;
    children.length = 0;
  };

  const el: FakeElement = {
    id: '',
    tagName: tag.toUpperCase(),
    title: '',
    value: '',
    placeholder: '',
    disabled: false,
    type: '',
    style: {},
    dataset: {},
    parentElement: null,
    children,
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(val: string) {
      classes.clear();
      for (const part of val.split(/\s+/)) {
        if (part) classes.add(part);
      }
    },
    get textContent() {
      return text;
    },
    set textContent(val: string) {
      text = val;
      if (val === '') detachAll();
    },
    classList: {
      add: (...c: string[]) => c.forEach((x) => x && classes.add(x)),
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
    addEventListener: vi.fn((type: string, handler: EventHandler) => {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    }),
    appendChild: vi.fn((child: FakeElement) => {
      attach(child);
      return child;
    }),
    append: vi.fn((...nodes: FakeElement[]) => nodes.forEach(attach)),
    replaceChildren: vi.fn((...nodes: FakeElement[]) => {
      detachAll();
      nodes.forEach(attach);
    }),
    querySelector: vi.fn((sel: string) => queryTree(el, sel)[0] ?? null),
    querySelectorAll: vi.fn((sel: string) => queryTree(el, sel)),
    setAttribute: vi.fn((k: string, v: string) => attrs.set(k, String(v))),
    getAttribute: vi.fn((k: string) => attrs.get(k) ?? null),
    contains: (target: unknown) => {
      let cur = target as FakeElement | null;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement ?? null;
      }
      return false;
    },
    closest: (sel: string) => {
      let cur: FakeElement | null = el;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    focus: vi.fn(() => {
      if (docRef) docRef.activeElement = el;
    }),
    scrollIntoView: vi.fn(),
    click: () => {
      for (const h of listeners.get('click') ?? []) h({ preventDefault: vi.fn() });
    },
    submit: () => {
      const preventDefault = vi.fn();
      for (const h of listeners.get('submit') ?? []) h({ preventDefault });
      return { preventDefault };
    },
  };

  if (tag.toLowerCase() === 'button') {
    Object.setPrototypeOf(el, FakeButtonElement.prototype);
  }
  return el;
}

const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

function cleanupPopupGlobals() {
  const g = globalThis as Record<string, unknown>;
  delete g.chrome;
  delete g.browser;
  delete g.window;
  delete g.document;
  if (origHTMLButtonElement === undefined) delete g.HTMLButtonElement;
  else g.HTMLButtonElement = origHTMLButtonElement;
}

const DEFAULT_DIMS: CurrentDimensions = {
  windowId: 7,
  windowWidth: 1456,
  windowHeight: 988,
  viewportWidth: 1440,
  viewportHeight: 900,
  zoom: 1,
  canUndo: true,
  pageStatus: 'ready',
  isRestrictedPage: false,
  screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, systemDpr: 1 },
};

const DEFAULT_PRESETS: Preset[] = [
  { id: 'p1', title: 'Mobile', width: 390, height: 844, target: 'viewport', icon: 'mobile', alignment: 'center' },
  { id: 'p2', title: 'Laptop', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
  { id: 'p3', title: 'Desktop', width: 1920, height: 1080, target: 'window', icon: 'desktop', alignment: 'center' },
];

function createPopupEnv(opts: {
  presets?: Preset[];
  settings?: typeof DEFAULT_SETTINGS;
  localGet?: ReturnType<typeof vi.fn>;
} = {}) {
  const presets = opts.presets ?? DEFAULT_PRESETS;
  const settings = { ...DEFAULT_SETTINGS, syncEnabled: false, ...(opts.settings ?? {}) };
  const elements = new Map<string, FakeElement>();
  const docListeners = new Map<string, EventHandler[]>();

  const doc = {
    documentElement: { lang: '' },
    activeElement: null as FakeElement | null,
    // Return null during module import so auto-init does not fire before explicit init()
    getElementById: vi.fn((_id: string): FakeElement | null => null),
    createElement: vi.fn((tag: string) => createFakeElement(tag, doc)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag, doc)),
    addEventListener: vi.fn((type: string, handler: EventHandler) => {
      const list = docListeners.get(type) ?? [];
      list.push(handler);
      docListeners.set(type, list);
    }),
    querySelectorAll: vi.fn((selector: string) => queryTree(root, selector)),
  };

  const root = createFakeElement('body', doc);

  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const tag =
        id === 'input-width' || id === 'input-height'
          ? 'input'
          : id.startsWith('btn-') || id === 'zoom-pill'
            ? 'button'
            : id === 'preset-list'
              ? 'ul'
              : id === 'custom-form'
                ? 'form'
                : 'div';
      const el = createFakeElement(tag, doc);
      el.id = id;
      root.appendChild(el);
      elements.set(id, el);
    }
    return elements.get(id)!;
  };

  // Attach segmented target buttons inside the DOM tree (under custom-form)
  const segViewportBtn = createFakeElement('button', doc);
  segViewportBtn.className = 'seg-btn active';
  segViewportBtn.dataset.target = 'viewport';

  const segWindowBtn = createFakeElement('button', doc);
  segWindowBtn.className = 'seg-btn';
  segWindowBtn.dataset.target = 'window';

  getEl('custom-form').append(segViewportBtn, segWindowBtn);

  const localGet =
    opts.localGet ??
    vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: settings.syncEnabled,
      [STORAGE_KEYS.PRESETS]: presets,
      [STORAGE_KEYS.SETTINGS]: settings,
    });
  const windowsGetCurrent = vi.fn().mockResolvedValue({ id: DEFAULT_DIMS.windowId });
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, data: DEFAULT_DIMS });
  const windowClose = vi.fn();

  const g = globalThis as Record<string, unknown>;
  delete g.browser;
  g.HTMLButtonElement = FakeButtonElement;
  g.chrome = {
    storage: { local: { get: localGet, set: vi.fn() } },
    windows: { getCurrent: windowsGetCurrent },
    runtime: { sendMessage, openOptionsPage: vi.fn() },
  };
  g.window = {
    screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, width: 1920, height: 1080 },
    devicePixelRatio: 1,
    close: windowClose,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  g.document = doc;

  const wireDocument = () => {
    doc.getElementById.mockImplementation((id: string) => getEl(id));
  };

  const dispatchKeydown = (key: string) => {
    const preventDefault = vi.fn();
    for (const h of docListeners.get('keydown') ?? []) {
      h({ key, shiftKey: false, preventDefault });
    }
    return { preventDefault };
  };

  return {
    doc,
    root,
    presets,
    getEl,
    segViewportBtn,
    segWindowBtn,
    wireDocument,
    dispatchKeydown,
    spies: { localGet, windowsGetCurrent, sendMessage, windowClose },
  };
}

describe('popup startup parallelization', () => {
  afterEach(() => {
    vi.resetModules();
    cleanupPopupGlobals();
  });

  it('dispatches GET_CURRENT_DIMENSIONS without waiting for loadAppData to resolve', async () => {
    let resolveStorage!: (val: Record<string, unknown>) => void;
    const localGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveStorage = resolve;
        })
    );

    const env = createPopupEnv({ localGet });
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();

    const initPromise = init();

    // Flush microtasks so getPopupWindowId().then(sendBg) runs while loadAppData() is still pending
    await Promise.resolve();
    await Promise.resolve();

    expect(env.spies.localGet).toHaveBeenCalledTimes(1);
    expect(env.spies.windowsGetCurrent).toHaveBeenCalledTimes(1);
    expect(env.spies.sendMessage).toHaveBeenCalledTimes(1);
    expect(env.spies.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'GET_CURRENT_DIMENSIONS',
        windowId: 7,
      })
    );

    resolveStorage({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [
        { id: 'p1', title: 'Laptop', width: 1440, height: 900, target: 'viewport', icon: 'laptop', alignment: 'center' },
      ],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
    });

    await initPromise;

    expect(env.getEl('val-viewport').textContent).toBe('1440 × 900');
    expect(env.getEl('val-window').textContent).toBe('1456 × 988');
    expect(env.getEl('btn-undo').disabled).toBe(false);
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

    await triggerClick(getEl('btn-capture'));
    expect(storedPresets).toHaveLength(3);
    expect(storedPresets.map((p) => p.id)).toContain('settings-added');
    expect(getEl('preset-list').children).toHaveLength(3);

    // Now simulate local.set failure on custom save -> reverts list and shows saveFailedNotice
    failLocalSet = true;
    getEl('input-width').value = '800';
    getEl('input-height').value = '600';
    await triggerClick(getEl('btn-save-custom'));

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

  it('shows overflow pill when horizontalOverflowPx > 0 and toggles highlights on click', async () => {
    const elements = new Map<string, ReturnType<typeof createFakeElement>>();
    const listeners = new Map<string, Map<string, () => Promise<void> | void>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        const el = createFakeElement();
        el.addEventListener = vi.fn((event: string, cb: () => Promise<void> | void) => {
          if (!listeners.has(id)) listeners.set(id, new Map());
          listeners.get(id)!.set(event, cb);
        });
        elements.set(id, el);
      }
      return elements.get(id)!;
    };

    const initialDims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 400,
      windowHeight: 800,
      viewportWidth: 384,
      viewportHeight: 712,
      zoom: 1,
      canUndo: false,
      pageStatus: 'ready',
      isRestrictedPage: false,
      horizontalOverflowPx: 48,
      overflowHighlightActive: false,
    };

    const toggledDims: CurrentDimensions = {
      ...initialDims,
      overflowHighlightActive: true,
      overflowMatchCount: 2,
    };

    const sendMessage = vi.fn().mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_CURRENT_DIMENSIONS') {
        return { ok: true, data: initialDims };
      }
      if (msg.type === 'TOGGLE_OVERFLOW_HIGHLIGHT') {
        return { ok: true, data: toggledDims };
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
            [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, language: 'en', syncEnabled: false },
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

    const pill = getEl('overflow-pill');
    expect(pill.classList.contains('hidden')).toBe(false);
    expect(pill.classList.contains('active')).toBe(false);
    expect(pill.children).toHaveLength(2);
    const [iconChild, textChild] = pill.children as Array<{
      tagName: string;
      textContent: string;
      setAttribute: ReturnType<typeof vi.fn>;
    }>;
    expect(iconChild.tagName).toBe('SVG');
    expect(iconChild.setAttribute).toHaveBeenCalledWith('aria-hidden', 'true');
    expect(textChild.textContent).toBe('+48px');
    expect(textChild.textContent).not.toContain('⚠');
    expect(pill.setAttribute).toHaveBeenCalledWith('aria-pressed', 'false');

    const clickHandler = listeners.get('overflow-pill')?.get('click');
    expect(clickHandler).toBeTypeOf('function');
    await clickHandler!();

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
        windowId: 7,
      })
    );
    expect(pill.classList.contains('hidden')).toBe(false);
    expect(pill.classList.contains('active')).toBe(true);
    expect(pill.setAttribute).toHaveBeenCalledWith('aria-pressed', 'true');
  });

  it.each(['en', 'zh'] as const)(
    'displays singular/plural match counts, zero-match, legacy fallback, and no-overflow toasts (%s)',
    async (language) => {
      const t = createTranslator(language);
      const baseDims: CurrentDimensions = {
        ...DEFAULT_DIMS,
        horizontalOverflowPx: 42,
        overflowHighlightActive: false,
        overflowMatchCount: 0,
      };
      const toggleResponses: CurrentDimensions[] = [
        // 1. Zero highlightable elements (inactive)
        { ...baseDims, overflowHighlightActive: false, overflowMatchCount: 0 },
        // 2. Defensive guard: active=true with count=0 stays inactive
        { ...baseDims, overflowHighlightActive: true, overflowMatchCount: 0 },
        // 3. Singular match (1 element)
        { ...baseDims, overflowHighlightActive: true, overflowMatchCount: 1 },
        // 4. Toggle off
        { ...baseDims, overflowHighlightActive: false, overflowMatchCount: 0 },
        // 5. Plural matches (3 elements)
        { ...baseDims, overflowHighlightActive: true, overflowMatchCount: 3 },
        // 6. Toggle off
        { ...baseDims, overflowHighlightActive: false, overflowMatchCount: 0 },
        // 7. Legacy content script (active=true, overflowMatchCount omitted)
        {
          ...DEFAULT_DIMS,
          horizontalOverflowPx: 42,
          overflowHighlightActive: true,
        },
        // 8. Toggle off from legacy active state
        {
          ...DEFAULT_DIMS,
          horizontalOverflowPx: 42,
          overflowHighlightActive: false,
        },
        // 9. Overflow dropped to 0 while popup was open (was inactive)
        {
          ...baseDims,
          horizontalOverflowPx: 0,
          overflowHighlightActive: false,
          overflowMatchCount: 0,
        },
      ];

      let toggleIdx = 0;
      const env = createPopupEnv({
        settings: { ...DEFAULT_SETTINGS, language, syncEnabled: false },
      });
      env.spies.sendMessage.mockImplementation(async (msg: { type: string }) => {
        if (msg.type === 'TOGGLE_OVERFLOW_HIGHLIGHT') {
          return { ok: true, data: toggleResponses[toggleIdx++] };
        }
        return { ok: true, data: baseDims };
      });

      vi.resetModules();
      const { init } = await import('../src/popup/index');
      env.wireDocument();
      await init();

      const pill = env.getEl('overflow-pill');
      const toast = env.getEl('toast');

      const clickPill = async () => {
        pill.click();
        await vi.waitFor(() => {
          expect(env.spies.sendMessage).toHaveBeenCalledTimes(1 + toggleIdx);
        });
        await Promise.resolve();
      };

      // 1 & 2: zero matches -> stays inactive, shows concise empty toast
      await clickPill();
      expect(pill.classList.contains('active')).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');
      expect(toast.textContent).toBe(t('overflowHighlightEmptyToast'));

      await clickPill();
      expect(pill.classList.contains('active')).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');
      expect(toast.textContent).toBe(t('overflowHighlightEmptyToast'));

      // 3: singular (1)
      await clickPill();
      expect(pill.classList.contains('active')).toBe(true);
      expect(pill.getAttribute('aria-pressed')).toBe('true');
      expect(pill.title).toBe(t('overflowHighlightActiveTitleOne').replace('{count}', '1'));
      expect(pill.getAttribute('aria-label')).toContain('+42px');
      expect(toast.textContent).toBe(t('overflowHighlightOnToastOne').replace('{count}', '1'));
      if (language === 'en') {
        expect(toast.textContent).toBe('Highlighted 1 overflowing element');
        expect(pill.title).not.toContain('element(s)');
      }

      // 4: off
      await clickPill();
      expect(pill.classList.contains('active')).toBe(false);
      expect(toast.textContent).toBe(t('overflowHighlightOffToast'));

      // 5: plural (3)
      await clickPill();
      expect(pill.classList.contains('active')).toBe(true);
      expect(pill.title).toBe(t('overflowHighlightActiveTitle').replace('{count}', '3'));
      expect(toast.textContent).toBe(t('overflowHighlightOnToast').replace('{count}', '3'));
      if (language === 'en') {
        expect(toast.textContent).toBe('Highlighted 3 overflowing elements');
      }

      // 6: off
      await clickPill();
      expect(toast.textContent).toBe(t('overflowHighlightOffToast'));

      // 7: legacy content script without overflowMatchCount
      await clickPill();
      expect(pill.classList.contains('active')).toBe(true);
      expect(pill.getAttribute('aria-pressed')).toBe('true');
      expect(pill.title).toBe(t('overflowHighlightActiveTitleGeneric'));
      expect(toast.textContent).toBe(t('overflowHighlightOnToastGeneric'));

      // 8: off from legacy active state
      await clickPill();
      expect(pill.classList.contains('active')).toBe(false);
      expect(toast.textContent).toBe(t('overflowHighlightOffToast'));

      // 9: overflow dropped to 0 before click while inactive -> shows no-overflow toast, not cleared toast
      await clickPill();
      expect(pill.classList.contains('hidden')).toBe(true);
      expect(toast.textContent).toBe(t('overflowNoneToast'));
    }
  );

  it.each(['restricted', 'needs-reload'] as const)(
    'hides overflow pill on %s pages',
    async (pageStatus) => {
      const elements = new Map<string, ReturnType<typeof createFakeElement>>();
      const getEl = (id: string) => {
        if (!elements.has(id)) {
          elements.set(id, createFakeElement());
        }
        return elements.get(id)!;
      };

      const dims: CurrentDimensions = {
        windowId: 7,
        windowWidth: 1000,
        windowHeight: 700,
        viewportWidth: null,
        viewportHeight: null,
        zoom: 1,
        canUndo: false,
        pageStatus,
        isRestrictedPage: pageStatus === 'restricted',
        horizontalOverflowPx: 32,
        overflowHighlightActive: true,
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

      const pill = getEl('overflow-pill');
      expect(pill.classList.contains('hidden')).toBe(true);
      expect(pill.classList.contains('active')).toBe(false);
    }
  );
});

describe('popup semantic buttons, aria-pressed sync, and keyboard focus', () => {
  afterEach(() => {
    vi.resetModules();
    cleanupPopupGlobals();
  });

  it('renderPresets creates native preset-apply-btn and popout-btn buttons with aria-label values', async () => {
    const env = createPopupEnv();
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    const list = env.getEl('preset-list');
    const applyBtns = env.doc.querySelectorAll('#preset-list .preset-apply-btn');
    const popoutBtns = list.querySelectorAll('.popout-btn') as FakeElement[];

    expect(applyBtns).toHaveLength(3);
    expect(popoutBtns).toHaveLength(3);

    for (let i = 0; i < env.presets.length; i++) {
      const preset = env.presets[i];
      expect(applyBtns[i]).toBeInstanceOf(HTMLButtonElement);
      expect(applyBtns[i].tagName).toBe('BUTTON');
      expect(applyBtns[i].type).toBe('button');
      expect(applyBtns[i].dataset.presetId).toBe(preset.id);
      expect(applyBtns[i].dataset.action).toBe('apply');

      expect(popoutBtns[i]).toBeInstanceOf(HTMLButtonElement);
      expect(popoutBtns[i].tagName).toBe('BUTTON');
      expect(popoutBtns[i].type).toBe('button');
      expect(popoutBtns[i].dataset.presetId).toBe(preset.id);
      expect(popoutBtns[i].dataset.action).toBe('popout');
      const ariaLabel = popoutBtns[i].getAttribute('aria-label') as string | null;
      expect(ariaLabel).toBeTruthy();
      expect(ariaLabel).toContain(preset.title);
      expect(popoutBtns[i].title).toBe(ariaLabel);
    }
  });

  it('ArrowDown and ArrowUp wrap focus across preset items (including from .popout-btn) and ignore form controls', async () => {
    const env = createPopupEnv();
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    const applyBtns = env.doc.querySelectorAll('#preset-list .preset-apply-btn');
    const popoutBtns = env.getEl('preset-list').querySelectorAll('.popout-btn') as FakeElement[];

    // ArrowDown from unfocused focuses first preset and scrolls item into view
    let res = env.dispatchKeydown('ArrowDown');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.doc.activeElement).toBe(applyBtns[0]);
    expect(applyBtns[0].closest('.preset-item')?.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    // Wrap forward across all presets
    env.dispatchKeydown('ArrowDown');
    expect(env.doc.activeElement).toBe(applyBtns[1]);
    env.dispatchKeydown('ArrowDown');
    expect(env.doc.activeElement).toBe(applyBtns[2]);
    env.dispatchKeydown('ArrowDown');
    expect(env.doc.activeElement).toBe(applyBtns[0]);

    // Wrap backward
    res = env.dispatchKeydown('ArrowUp');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.doc.activeElement).toBe(applyBtns[2]);

    // Navigating from .popout-btn resolves the enclosing .preset-item and moves to adjacent preset's apply button
    popoutBtns[1].focus();
    res = env.dispatchKeydown('ArrowDown');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.doc.activeElement).toBe(applyBtns[2]);

    popoutBtns[0].focus();
    res = env.dispatchKeydown('ArrowUp');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.doc.activeElement).toBe(applyBtns[2]);

    // Ignore ArrowDown / ArrowUp when INPUT, TEXTAREA, or SELECT is focused
    const formControls = [
      env.getEl('input-width'),
      env.doc.createElement('textarea'),
      env.doc.createElement('select'),
    ];
    for (const control of formControls) {
      control.focus();
      expect(env.dispatchKeydown('ArrowDown').preventDefault).not.toHaveBeenCalled();
      expect(env.doc.activeElement).toBe(control);
      expect(env.dispatchKeydown('ArrowUp').preventDefault).not.toHaveBeenCalled();
      expect(env.doc.activeElement).toBe(control);
    }
  });

  it('handles empty preset list gracefully on render and ArrowDown/ArrowUp keystrokes', async () => {
    const env = createPopupEnv({ presets: [] });
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    const list = env.getEl('preset-list');
    expect(list.querySelectorAll('.empty-state')).toHaveLength(1);
    expect(env.doc.querySelectorAll('#preset-list .preset-apply-btn')).toHaveLength(0);

    expect(env.dispatchKeydown('ArrowDown').preventDefault).not.toHaveBeenCalled();
    expect(env.dispatchKeydown('ArrowUp').preventDefault).not.toHaveBeenCalled();
    expect(env.doc.activeElement).toBeNull();
  });

  it('re-rendering presets restores focus to matching presetId/action and clicking .seg-btn syncs aria-pressed', async () => {
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, syncEnabled: false, closePopupOnResize: false },
    });
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    // Initial aria-pressed synced via DOM tree querySelectorAll('.seg-btn')
    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segViewportBtn.classList.contains('active')).toBe(true);
    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('false');
    expect(env.segWindowBtn.classList.contains('active')).toBe(false);

    // Focus 2nd preset's popout button, then click Window .seg-btn to trigger re-render
    const list = env.getEl('preset-list');
    const popoutBefore = list.querySelectorAll('.popout-btn') as FakeElement[];
    popoutBefore[1].focus();

    env.segWindowBtn.click();

    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segWindowBtn.classList.contains('active')).toBe(true);
    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('false');
    expect(env.segViewportBtn.classList.contains('active')).toBe(false);

    const popoutAfter = list.querySelectorAll('.popout-btn') as FakeElement[];
    expect(popoutAfter[1]).not.toBe(popoutBefore[1]);
    expect(env.doc.activeElement).toBe(popoutAfter[1]);
    expect(popoutAfter[1].dataset).toEqual({ presetId: 'p2', action: 'popout' });
    expect(popoutAfter[1].focus).toHaveBeenCalledWith({ preventScroll: true });

    // Focus 3rd preset's apply button, then click Viewport .seg-btn to trigger re-render
    const applyBefore = env.doc.querySelectorAll('#preset-list .preset-apply-btn');
    applyBefore[2].focus();

    env.segViewportBtn.click();

    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('false');

    const applyAfter = env.doc.querySelectorAll('#preset-list .preset-apply-btn');
    expect(applyAfter[2]).not.toBe(applyBefore[2]);
    expect(env.doc.activeElement).toBe(applyAfter[2]);
    expect(applyAfter[2].dataset).toEqual({ presetId: 'p3', action: 'apply' });
    expect(applyAfter[2].focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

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
  sendMessageImpl: (msg: unknown) => Promise<unknown>,
  opts: {
    language?: 'auto' | 'en' | 'zh';
    presets?: Preset[];
    commands?: chrome.commands.Command[];
    commandsGetAll?: () => Promise<chrome.commands.Command[]>;
  } = {}
): Promise<{
  getEl: (id: string) => FakeElement;
  sendMessage: ReturnType<typeof vi.fn>;
  windowsGetCurrent: ReturnType<typeof vi.fn>;
  docState: { visibilityState: string };
  triggerWindowEvent: (type: string) => Promise<void>;
  triggerDocumentEvent: (type: string) => Promise<void>;
}> {
  const elements = new Map<string, FakeElement>();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      elements.set(id, createFakeElement());
    }
    return elements.get(id)!;
  };
  const windowListeners = new Map<string, Array<() => unknown>>();
  const documentListeners = new Map<string, Array<() => unknown>>();
  const docState = { visibilityState: 'visible' };

  const localGet = vi.fn().mockResolvedValue({
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.PRESETS]: opts.presets ?? [],
    [STORAGE_KEYS.SETTINGS]: {
      ...DEFAULT_SETTINGS,
      syncEnabled: false,
      language: opts.language ?? 'en',
    },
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
    ...(opts.commandsGetAll !== undefined
      ? { commands: { getAll: vi.fn().mockImplementation(opts.commandsGetAll) } }
      : opts.commands !== undefined
        ? { commands: { getAll: vi.fn().mockResolvedValue(opts.commands) } }
        : {}),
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
    addEventListener: vi.fn((type: string, fn: () => unknown) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    }),
  };
  g.document = {
    documentElement: { lang: '' },
    get visibilityState() {
      return docState.visibilityState;
    },
    getElementById: vi.fn(() => null),
    createElement: vi.fn((tag: string) => createFakeElement(tag)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
    addEventListener: vi.fn((type: string, fn: () => unknown) => {
      const list = documentListeners.get(type) ?? [];
      list.push(fn);
      documentListeners.set(type, list);
    }),
    querySelectorAll: vi.fn(() => []),
    activeElement: null,
  };

  vi.resetModules();
  const { init } = await import('../src/popup/index');
  (g.document as { getElementById: ReturnType<typeof vi.fn> }).getElementById.mockImplementation(
    (id: string) => getEl(id)
  );

  await init();
  return {
    getEl,
    sendMessage,
    windowsGetCurrent,
    docState,
    triggerWindowEvent: async (type: string) => {
      for (const fn of windowListeners.get(type) ?? []) {
        await fn();
      }
    },
    triggerDocumentEvent: async (type: string) => {
      for (const fn of documentListeners.get(type) ?? []) {
        await fn();
      }
    },
  };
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

  it('binds live custom and unbound browser command shortcuts in toolbar tooltips (EN and ZH)', async () => {
    const enHarness = await setupPopupHarness(
      async () => ({ ok: true, data: makeDims() }),
      {
        language: 'en',
        commands: [
          { name: 'center-window', shortcut: 'Ctrl+Shift+C' },
          { name: 'rotate-window', shortcut: '' },
          { name: 'undo-resize', shortcut: 'Alt+Z' },
        ],
      }
    );

    expect(enHarness.getEl('btn-center').title).toBe(
      'Center current window on screen (Ctrl+Shift+C)'
    );
    expect(enHarness.getEl('btn-center').getAttribute('aria-label')).toBe(
      'Center current window on screen (Ctrl+Shift+C)'
    );
    expect(enHarness.getEl('btn-rotate').title).toBe('Swap width & height');
    expect(enHarness.getEl('btn-rotate').getAttribute('aria-label')).toBe('Swap width & height');
    expect(enHarness.getEl('btn-undo').title).toBe('Restore previous window size (Alt+Z)');

    const zhHarness = await setupPopupHarness(
      async () => ({ ok: true, data: makeDims() }),
      {
        language: 'zh',
        presets: [
          {
            id: 'p-auto',
            title: 'Responsive',
            width: 390,
            height: null,
            target: 'viewport',
            icon: 'mobile',
            alignment: 'center',
          },
        ],
        commands: [
          { name: 'center-window', shortcut: '' },
          { name: 'rotate-window', shortcut: 'Ctrl+Shift+R' },
        ],
      }
    );

    expect(zhHarness.getEl('btn-center').title).toBe('将当前窗口居中到屏幕');
    expect(zhHarness.getEl('btn-rotate').title).toBe('交换宽高（Ctrl+Shift+R）');
    expect(zhHarness.getEl('btn-undo').title).toBe('恢复上一次窗口尺寸');

    const dimsEl = zhHarness.getEl('preset-list').querySelector('.preset-dims');
    expect(dimsEl?.textContent).toBe('390 × 自动');
  });

  it('omits unverified default shortcuts from toolbar tooltips when commands.getAll is missing or throws', async () => {
    const missingApiHarness = await setupPopupHarness(
      async () => ({ ok: true, data: makeDims() }),
      { language: 'en' }
    );
    expect(missingApiHarness.getEl('btn-center').title).toBe('Center current window on screen');
    expect(missingApiHarness.getEl('btn-rotate').title).toBe('Swap width & height');
    expect(missingApiHarness.getEl('btn-undo').title).toBe('Restore previous window size');

    const failingApiHarness = await setupPopupHarness(
      async () => ({ ok: true, data: makeDims() }),
      {
        language: 'zh',
        commandsGetAll: async () => {
          throw new Error('commands unavailable');
        },
      }
    );
    expect(failingApiHarness.getEl('btn-center').title).toBe('将当前窗口居中到屏幕');
    expect(failingApiHarness.getEl('btn-rotate').title).toBe('交换宽高');
    expect(failingApiHarness.getEl('btn-undo').title).toBe('恢复上一次窗口尺寸');
  });

  it('refreshes toolbar shortcut tooltips on window focus and document visibilitychange', async () => {
    let liveCommands: chrome.commands.Command[] = [
      { name: 'center-window', shortcut: 'Alt+Shift+C' },
      { name: 'rotate-window', shortcut: 'Alt+Shift+R' },
      { name: 'undo-resize', shortcut: '' },
    ];
    const h = await setupPopupHarness(
      async () => ({ ok: true, data: makeDims() }),
      {
        language: 'en',
        commandsGetAll: async () => liveCommands,
      }
    );

    expect(h.getEl('btn-center').title).toBe('Center current window on screen (Alt+Shift+C)');
    expect(h.getEl('btn-rotate').title).toBe('Swap width & height (Alt+Shift+R)');
    expect(h.getEl('btn-undo').title).toBe('Restore previous window size');

    // User changes shortcuts and returns via window focus
    liveCommands = [
      { name: 'center-window', shortcut: '' },
      { name: 'rotate-window', shortcut: 'Ctrl+Shift+R' },
      { name: 'undo-resize', shortcut: 'Ctrl+Shift+Z' },
    ];
    await h.triggerWindowEvent('focus');
    await Promise.resolve();
    await Promise.resolve();

    expect(h.getEl('btn-center').title).toBe('Center current window on screen');
    expect(h.getEl('btn-rotate').title).toBe('Swap width & height (Ctrl+Shift+R)');
    expect(h.getEl('btn-undo').title).toBe('Restore previous window size (Ctrl+Shift+Z)');

    // User changes shortcuts again and switches back via visibilitychange
    liveCommands = [
      { name: 'center-window', shortcut: 'Ctrl+Alt+C' },
      { name: 'rotate-window', shortcut: '' },
      { name: 'undo-resize', shortcut: '' },
    ];
    h.docState.visibilityState = 'visible';
    await h.triggerDocumentEvent('visibilitychange');
    await Promise.resolve();
    await Promise.resolve();

    expect(h.getEl('btn-center').title).toBe('Center current window on screen (Ctrl+Alt+C)');
    expect(h.getEl('btn-rotate').title).toBe('Swap width & height');
    expect(h.getEl('btn-undo').title).toBe('Restore previous window size');
  });
});

describe('popup custom form submission and preset button clicks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    cleanupPopupGlobals();
  });

  const expectedScreen = {
    availLeft: 0,
    availTop: 0,
    availWidth: 1920,
    availHeight: 1040,
    systemDpr: 1,
  };

  it('submits #custom-form with valid dimensions, dispatches APPLY_RESIZE, and shows applied feedback', async () => {
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, language: 'en', closePopupOnResize: false },
    });
    const resizedDims: CurrentDimensions = {
      ...DEFAULT_DIMS,
      viewportWidth: 1280,
      viewportHeight: 720,
      windowWidth: 1296,
      windowHeight: 808,
    };
    env.spies.sendMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'APPLY_RESIZE') return { ok: true, data: resizedDims };
      return { ok: true, data: DEFAULT_DIMS };
    });

    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    env.getEl('input-width').value = '1280';
    env.getEl('input-height').value = '720';
    const { preventDefault } = env.getEl('custom-form').submit();

    await vi.waitFor(() => {
      expect(env.spies.sendMessage).toHaveBeenCalledWith({
        type: 'APPLY_RESIZE',
        payload: {
          width: 1280,
          height: 720,
          target: 'viewport',
          alignment: 'center',
          screen: expectedScreen,
          windowId: 7,
        },
      });
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(env.spies.windowClose).not.toHaveBeenCalled();
    expect(env.getEl('val-viewport').textContent).toBe('1280 × 720');
    expect(env.getEl('toast').textContent).toBe(createTranslator('en')('appliedToast'));
    expect(env.getEl('toast').classList.contains('show')).toBe(true);
  });

  it('closes popup on #custom-form submit when closePopupOnResize is enabled', async () => {
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, language: 'en', closePopupOnResize: true },
    });

    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    env.getEl('input-width').value = '1024';
    env.getEl('input-height').value = '768';
    const { preventDefault } = env.getEl('custom-form').submit();

    await vi.waitFor(() => {
      expect(env.spies.windowClose).toHaveBeenCalledTimes(1);
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(env.spies.sendMessage).toHaveBeenLastCalledWith({
      type: 'APPLY_RESIZE',
      payload: {
        width: 1024,
        height: 768,
        target: 'viewport',
        alignment: 'center',
        screen: expectedScreen,
        windowId: 7,
      },
    });
  });

  it('shows persistent inline error and skips APPLY_RESIZE when #custom-form inputs are invalid', async () => {
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
    });

    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    const callsBefore = env.spies.sendMessage.mock.calls.length;
    env.getEl('input-width').value = 'not-a-number';
    env.getEl('input-height').value = '';
    const { preventDefault } = env.getEl('custom-form').submit();

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(env.spies.sendMessage).toHaveBeenCalledTimes(callsBefore);
    expect(env.getEl('custom-form-error').textContent).toBe(createTranslator('en')('invalidSize'));
    expect(env.getEl('custom-form-error').classList.contains('hidden')).toBe(false);
    expect(env.getEl('input-width').getAttribute('aria-invalid')).toBe('true');
    expect(env.getEl('input-height').getAttribute('aria-invalid')).toBeNull();
    expect(env.getEl('toast').textContent).toBe('');
    expect(env.getEl('toast').classList.contains('show')).toBe(false);
  });

  it('shows an error toast when #custom-form APPLY_RESIZE fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, language: 'en' },
    });
    env.spies.sendMessage.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'APPLY_RESIZE') {
        return { ok: false, error: 'Custom resize failed' };
      }
      return { ok: true, data: DEFAULT_DIMS };
    });

    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    env.getEl('input-width').value = '800';
    env.getEl('input-height').value = '600';
    env.getEl('custom-form').submit();

    await vi.waitFor(() => {
      expect(env.getEl('toast').textContent).toBe('Custom resize failed');
    });
    expect(errorSpy).toHaveBeenCalledWith('[FrameSize]', expect.any(Error));
    expect(env.getEl('toast').classList.contains('show')).toBe(true);
    expect(env.spies.windowClose).not.toHaveBeenCalled();
  });

  it('dispatches APPLY_PRESET on .preset-apply-btn and .popout-btn clicks and closes popup on pop-out', async () => {
    const env = createPopupEnv({
      settings: { ...DEFAULT_SETTINGS, language: 'en', closePopupOnResize: false },
    });

    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();
    await init();

    const applyButtons = env.root.querySelectorAll('#preset-list .preset-apply-btn') as FakeElement[];
    const popoutButtons = env.root.querySelectorAll('#preset-list .popout-btn') as FakeElement[];
    expect(applyButtons).toHaveLength(DEFAULT_PRESETS.length);
    expect(popoutButtons).toHaveLength(DEFAULT_PRESETS.length);

    // Clicking .preset-apply-btn dispatches APPLY_PRESET with popOut: false and keeps popup open
    applyButtons[0].click();
    await vi.waitFor(() => {
      expect(env.spies.sendMessage).toHaveBeenCalledWith({
        type: 'APPLY_PRESET',
        presetId: DEFAULT_PRESETS[0].id,
        screen: expectedScreen,
        popOut: false,
        windowId: 7,
      });
    });
    expect(env.spies.windowClose).not.toHaveBeenCalled();
    expect(env.getEl('toast').textContent).toBe(createTranslator('en')('appliedToast'));

    // Clicking .popout-btn dispatches APPLY_PRESET with popOut: true and closes popup
    popoutButtons[1].click();
    await vi.waitFor(() => {
      expect(env.spies.windowClose).toHaveBeenCalledTimes(1);
    });
    expect(env.spies.sendMessage).toHaveBeenLastCalledWith({
      type: 'APPLY_PRESET',
      presetId: DEFAULT_PRESETS[1].id,
      screen: expectedScreen,
      popOut: true,
      windowId: 7,
    });
  });
});
