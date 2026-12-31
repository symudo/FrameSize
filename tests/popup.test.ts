import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions, Preset } from '../src/shared/types';

type EventHandler = (ev: Record<string, unknown>) => void;

interface FakeDocumentRef {
  activeElement: FakeElement | null;
}

class FakeElement {
  id = '';
  tagName: string;
  title = '';
  value = '';
  placeholder = '';
  disabled = false;
  type = '';
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];

  private _textContent = '';
  private _classes = new Set<string>();
  private _attributes = new Map<string, string>();
  private _listeners = new Map<string, EventHandler[]>();
  private _docRef: FakeDocumentRef | null;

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
  focus: ReturnType<typeof vi.fn>;
  scrollIntoView: ReturnType<typeof vi.fn>;

  constructor(tag = 'div', docRef: FakeDocumentRef | null = null) {
    this.tagName = tag.toUpperCase();
    this._docRef = docRef;

    this.classList = {
      add: (...c: string[]) => {
        for (const x of c) {
          if (x) this._classes.add(x);
        }
      },
      remove: (...c: string[]) => {
        for (const x of c) {
          this._classes.delete(x);
        }
      },
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (this._classes.has(c)) this._classes.delete(c);
          else this._classes.add(c);
        } else if (force) {
          this._classes.add(c);
        } else {
          this._classes.delete(c);
        }
      },
      contains: (c: string) => this._classes.has(c),
    };

    this.addEventListener = vi.fn((type: string, handler: EventHandler) => {
      const list = this._listeners.get(type) ?? [];
      list.push(handler);
      this._listeners.set(type, list);
    });

    this.appendChild = vi.fn((child: FakeElement) => {
      child.parentElement = this;
      this.children.push(child);
      return child;
    });

    this.append = vi.fn((...nodes: FakeElement[]) => {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    });

    this.replaceChildren = vi.fn((...nodes: FakeElement[]) => {
      for (const child of this.children) {
        child.parentElement = null;
      }
      this.children.length = 0;
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    });

    this.querySelector = vi.fn((selector: string) => this.findDescendants(selector)[0] ?? null);
    this.querySelectorAll = vi.fn((selector: string) => this.findDescendants(selector));

    this.setAttribute = vi.fn((name: string, value: string) => {
      this._attributes.set(name, String(value));
    });

    this.getAttribute = vi.fn((name: string) => this._attributes.get(name) ?? null);

    this.focus = vi.fn(() => {
      if (this._docRef) {
        this._docRef.activeElement = this;
      }
    });

    this.scrollIntoView = vi.fn();
  }

  get className(): string {
    return Array.from(this._classes).join(' ');
  }

  set className(value: string) {
    this._classes.clear();
    for (const part of value.split(/\s+/)) {
      if (part) this._classes.add(part);
    }
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(value: string) {
    this._textContent = value;
    if (value === '') {
      for (const child of this.children) {
        child.parentElement = null;
      }
      this.children.length = 0;
    }
  }

  contains(target: unknown): boolean {
    if (!target || !(target instanceof FakeElement)) return false;
    let cur: FakeElement | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matchesSimple(selector: string): boolean {
    if (selector.startsWith('#')) {
      return this.id === selector.slice(1);
    }
    if (selector.startsWith('.')) {
      return this._classes.has(selector.slice(1));
    }
    return this.tagName === selector.toUpperCase();
  }

  matches(selector: string): boolean {
    const parts = selector.trim().split(/\s+/);
    if (parts.length === 1) {
      return this.matchesSimple(parts[0]);
    }
    const last = parts[parts.length - 1];
    if (!this.matchesSimple(last)) return false;
    let cur = this.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !cur.matchesSimple(parts[i])) {
        cur = cur.parentElement;
      }
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  findDescendants(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  dispatchEvent(type: string, ev: Record<string, unknown> = {}): void {
    const handlers = this._listeners.get(type) ?? [];
    for (const handler of handlers) {
      handler(ev);
    }
  }

  click(): void {
    this.dispatchEvent('click', { preventDefault: vi.fn() });
  }
}

class FakeButtonElement extends FakeElement {
  constructor(docRef: FakeDocumentRef | null = null) {
    super('button', docRef);
  }
}

function createFakeElement(tag = 'div', docRef: FakeDocumentRef | null = null): FakeElement {
  if (tag.toLowerCase() === 'button') {
    return new FakeButtonElement(docRef);
  }
  return new FakeElement(tag, docRef);
}

const originalHTMLButtonElement = (
  globalThis as unknown as { HTMLButtonElement?: unknown }
).HTMLButtonElement;

function restorePopupGlobals(): void {
  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    HTMLButtonElement?: unknown;
  };
  delete g.chrome;
  delete g.browser;
  delete g.window;
  delete g.document;
  if (originalHTMLButtonElement === undefined) {
    delete g.HTMLButtonElement;
  } else {
    g.HTMLButtonElement = originalHTMLButtonElement;
  }
}

interface PopupTestEnvOptions {
  presets?: Preset[];
  settings?: typeof DEFAULT_SETTINGS;
  dims?: CurrentDimensions;
  sendMessageImpl?: (msg: Record<string, unknown>) => Promise<unknown>;
}

function createPopupTestEnv(opts: PopupTestEnvOptions = {}) {
  const elements = new Map<string, FakeElement>();
  const docListeners = new Map<string, EventHandler[]>();

  const dims: CurrentDimensions = opts.dims ?? {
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

  const presets: Preset[] = opts.presets ?? [
    {
      id: 'p1',
      title: 'Mobile',
      width: 390,
      height: 844,
      target: 'viewport',
      icon: 'mobile',
      alignment: 'center',
    },
    {
      id: 'p2',
      title: 'Laptop',
      width: 1440,
      height: 900,
      target: 'viewport',
      icon: 'laptop',
      alignment: 'center',
    },
    {
      id: 'p3',
      title: 'Desktop',
      width: 1920,
      height: 1080,
      target: 'window',
      icon: 'desktop',
      alignment: 'center',
    },
  ];

  const settings = { ...DEFAULT_SETTINGS, syncEnabled: false, ...(opts.settings ?? {}) };

  const fakeDocument = {
    documentElement: { lang: '' },
    activeElement: null as FakeElement | null,
    getElementById: vi.fn((_id: string): FakeElement | null => null),
    createElement: vi.fn((tag: string) => createFakeElement(tag, fakeDocument)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag, fakeDocument)),
    addEventListener: vi.fn((type: string, handler: EventHandler) => {
      const list = docListeners.get(type) ?? [];
      list.push(handler);
      docListeners.set(type, list);
    }),
    querySelectorAll: vi.fn((selector: string): FakeElement[] => {
      if (selector === '.seg-btn') {
        return segButtons;
      }
      if (selector === '#preset-list .preset-apply-btn') {
        const list = elements.get('preset-list');
        return list ? list.findDescendants('.preset-apply-btn') : [];
      }
      return [];
    }),
  };

  const getEl = (id: string): FakeElement => {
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
      const el = createFakeElement(tag, fakeDocument);
      el.id = id;
      elements.set(id, el);
    }
    return elements.get(id)!;
  };

  const segViewportBtn = createFakeElement('button', fakeDocument) as FakeButtonElement;
  segViewportBtn.className = 'seg-btn active';
  segViewportBtn.dataset.target = 'viewport';

  const segWindowBtn = createFakeElement('button', fakeDocument) as FakeButtonElement;
  segWindowBtn.className = 'seg-btn';
  segWindowBtn.dataset.target = 'window';

  const segButtons: FakeButtonElement[] = [segViewportBtn, segWindowBtn];

  const localGet = vi.fn().mockResolvedValue({
    [STORAGE_KEYS.SYNC_PREF]: settings.syncEnabled,
    [STORAGE_KEYS.PRESETS]: presets,
    [STORAGE_KEYS.SETTINGS]: settings,
  });

  const sendMessage = vi.fn().mockImplementation(async (msg: Record<string, unknown>) => {
    if (opts.sendMessageImpl) {
      return opts.sendMessageImpl(msg);
    }
    return { ok: true, data: dims };
  });

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    HTMLButtonElement?: unknown;
  };
  delete g.browser;
  g.HTMLButtonElement = FakeButtonElement;
  g.chrome = {
    storage: {
      local: { get: localGet, set: vi.fn() },
    },
    windows: {
      getCurrent: vi.fn().mockResolvedValue({ id: dims.windowId }),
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
  g.document = fakeDocument;

  const wireDocument = () => {
    fakeDocument.getElementById.mockImplementation((id: string) => getEl(id));
  };

  const dispatchKeydown = (key: string, extra: Record<string, unknown> = {}) => {
    const preventDefault = vi.fn();
    const ev = { key, shiftKey: false, preventDefault, ...extra };
    const handlers = docListeners.get('keydown') ?? [];
    for (const handler of handlers) {
      handler(ev);
    }
    return { preventDefault };
  };

  return {
    dims,
    presets,
    fakeDocument,
    getEl,
    segViewportBtn,
    segWindowBtn,
    wireDocument,
    dispatchKeydown,
    spies: {
      localGet,
      sendMessage,
    },
  };
}

describe('popup startup parallelization', () => {
  afterEach(() => {
    vi.resetModules();
    restorePopupGlobals();
  });

  it('dispatches GET_CURRENT_DIMENSIONS without waiting for loadAppData to resolve', async () => {
    const elements = new Map<string, FakeElement>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        const el = createFakeElement();
        el.id = id;
        elements.set(id, el);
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

describe('popup semantic buttons, aria-pressed sync, and keyboard focus', () => {
  afterEach(() => {
    vi.resetModules();
    restorePopupGlobals();
  });

  it('renderPresets creates native preset-apply-btn and popout-btn buttons with aria-label values', async () => {
    const env = createPopupTestEnv();
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();

    await init();

    const list = env.getEl('preset-list');
    const items = list.findDescendants('.preset-item');
    expect(items).toHaveLength(3);

    const applyBtns = env.fakeDocument.querySelectorAll('#preset-list .preset-apply-btn');
    const popoutBtns = list.findDescendants('.popout-btn');
    expect(applyBtns).toHaveLength(3);
    expect(popoutBtns).toHaveLength(3);

    for (let i = 0; i < env.presets.length; i++) {
      const preset = env.presets[i];
      const applyBtn = applyBtns[i];
      const popoutBtn = popoutBtns[i];

      expect(applyBtn).toBeInstanceOf(HTMLButtonElement);
      expect(applyBtn.tagName).toBe('BUTTON');
      expect(applyBtn.type).toBe('button');
      expect(applyBtn.dataset.presetId).toBe(preset.id);
      expect(applyBtn.dataset.action).toBe('apply');

      expect(popoutBtn).toBeInstanceOf(HTMLButtonElement);
      expect(popoutBtn.tagName).toBe('BUTTON');
      expect(popoutBtn.type).toBe('button');
      expect(popoutBtn.dataset.presetId).toBe(preset.id);
      expect(popoutBtn.dataset.action).toBe('popout');
      const ariaLabel = popoutBtn.getAttribute('aria-label') as string | null;
      expect(ariaLabel).toBeTruthy();
      expect(ariaLabel).toContain(preset.title);
      expect(popoutBtn.title).toBe(ariaLabel);
    }
  });

  it('ArrowDown and ArrowUp wrap DOM focus across preset buttons and ignore keystrokes on INPUT focus', async () => {
    const env = createPopupTestEnv();
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();

    await init();

    const applyBtns = env.fakeDocument.querySelectorAll('#preset-list .preset-apply-btn');
    expect(applyBtns).toHaveLength(3);

    // ArrowDown from unfocused moves to first preset button
    let res = env.dispatchKeydown('ArrowDown');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.fakeDocument.activeElement).toBe(applyBtns[0]);
    expect(applyBtns[0].closest('.preset-item')?.scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
    });

    // ArrowDown moves to second, third, then wraps back to first
    env.dispatchKeydown('ArrowDown');
    expect(env.fakeDocument.activeElement).toBe(applyBtns[1]);
    env.dispatchKeydown('ArrowDown');
    expect(env.fakeDocument.activeElement).toBe(applyBtns[2]);
    env.dispatchKeydown('ArrowDown');
    expect(env.fakeDocument.activeElement).toBe(applyBtns[0]);

    // ArrowUp from first wraps to last, then steps backward
    res = env.dispatchKeydown('ArrowUp');
    expect(res.preventDefault).toHaveBeenCalledTimes(1);
    expect(env.fakeDocument.activeElement).toBe(applyBtns[2]);
    env.dispatchKeydown('ArrowUp');
    expect(env.fakeDocument.activeElement).toBe(applyBtns[1]);

    // Focus an INPUT element: ArrowDown / ArrowUp must be ignored
    const widthInput = env.getEl('input-width');
    expect(widthInput.tagName).toBe('INPUT');
    widthInput.focus();
    expect(env.fakeDocument.activeElement).toBe(widthInput);

    const downOnInput = env.dispatchKeydown('ArrowDown');
    expect(downOnInput.preventDefault).not.toHaveBeenCalled();
    expect(env.fakeDocument.activeElement).toBe(widthInput);

    const upOnInput = env.dispatchKeydown('ArrowUp');
    expect(upOnInput.preventDefault).not.toHaveBeenCalled();
    expect(env.fakeDocument.activeElement).toBe(widthInput);
  });

  it('re-rendering presets restores focus to the matching presetId and action button, and clicking .seg-btn updates aria-pressed', async () => {
    const env = createPopupTestEnv({
      settings: { ...DEFAULT_SETTINGS, syncEnabled: false, closePopupOnResize: false },
    });
    vi.resetModules();
    const { init } = await import('../src/popup/index');
    env.wireDocument();

    await init();

    // Initial aria-pressed state synced during applyStaticLabels()
    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segViewportBtn.classList.contains('active')).toBe(true);
    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('false');
    expect(env.segWindowBtn.classList.contains('active')).toBe(false);

    // Focus the second preset's popout button before triggering a re-render via .seg-btn click
    const list = env.getEl('preset-list');
    const initialPopoutBtns = list.findDescendants('.popout-btn');
    initialPopoutBtns[1].focus();
    expect(env.fakeDocument.activeElement).toBe(initialPopoutBtns[1]);

    // Clicking the Window segmented button updates aria-pressed and re-renders presets
    env.segWindowBtn.click();

    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segWindowBtn.classList.contains('active')).toBe(true);
    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('false');
    expect(env.segViewportBtn.classList.contains('active')).toBe(false);

    const rerenderedPopoutBtns = list.findDescendants('.popout-btn');
    expect(rerenderedPopoutBtns[1]).not.toBe(initialPopoutBtns[1]);
    expect(env.fakeDocument.activeElement).toBe(rerenderedPopoutBtns[1]);
    expect(rerenderedPopoutBtns[1].dataset.presetId).toBe('p2');
    expect(rerenderedPopoutBtns[1].dataset.action).toBe('popout');
    expect(rerenderedPopoutBtns[1].focus).toHaveBeenCalledWith({ preventScroll: true });

    // Now focus the third preset's apply button and click Viewport .seg-btn to re-render again
    const applyBtnsBefore = env.fakeDocument.querySelectorAll('#preset-list .preset-apply-btn');
    applyBtnsBefore[2].focus();
    expect(env.fakeDocument.activeElement).toBe(applyBtnsBefore[2]);

    env.segViewportBtn.click();

    expect(env.segViewportBtn.getAttribute('aria-pressed')).toBe('true');
    expect(env.segWindowBtn.getAttribute('aria-pressed')).toBe('false');

    const applyBtnsAfter = env.fakeDocument.querySelectorAll('#preset-list .preset-apply-btn');
    expect(applyBtnsAfter[2]).not.toBe(applyBtnsBefore[2]);
    expect(env.fakeDocument.activeElement).toBe(applyBtnsAfter[2]);
    expect(applyBtnsAfter[2].dataset.presetId).toBe('p3');
    expect(applyBtnsAfter[2].dataset.action).toBe('apply');
    expect(applyBtnsAfter[2].focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
