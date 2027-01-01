import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOverflowHighlighter,
  OVERFLOW_ATTR,
  OVERFLOW_STYLE_ID,
} from '../src/content/overflow';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions, LanguageSetting } from '../src/shared/types';

interface TestRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface TestStyle {
  display?: string;
  visibility?: string;
  opacity?: string;
  position?: string;
  overflow?: string;
  overflowX?: string;
  direction?: 'ltr' | 'rtl';
}

class MockNode {
  tagName: string;
  id: string;
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  rect: TestRect;
  computedStyle: TestStyle;
  children: MockNode[];
  attributes = new Map<string, string>();
  textContent = '';
  removed = false;
  scrollIntoView = vi.fn();

  constructor(opts: {
    tagName?: string;
    id?: string;
    rect?: Partial<TestRect>;
    style?: TestStyle;
    children?: MockNode[];
  } = {}) {
    this.tagName = (opts.tagName ?? 'DIV').toUpperCase();
    this.id = opts.id ?? '';
    const left = opts.rect?.left ?? 0;
    const width = opts.rect?.width ?? 100;
    const top = opts.rect?.top ?? 0;
    const height = opts.rect?.height ?? 40;
    this.rect = {
      left,
      right: opts.rect?.right ?? left + width,
      top,
      bottom: opts.rect?.bottom ?? top + height,
      width,
      height,
    };
    this.computedStyle = opts.style ?? {};
    this.children = opts.children ?? [];
  }

  getBoundingClientRect(): DOMRect {
    return {
      ...this.rect,
      x: this.rect.left,
      y: this.rect.top,
      toJSON: () => ({}),
    } as DOMRect;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: MockNode): MockNode {
    this.children.push(child);
    return child;
  }

  remove(): void {
    this.removed = true;
  }
}

function createOverflowEnv(params: {
  clientWidth?: number;
  clientHeight?: number;
  scrollWidth?: number;
  bodyChildren?: MockNode[];
  prefersReducedMotion?: boolean;
}) {
  const head = new MockNode({ tagName: 'HEAD' });
  const body = new MockNode({ tagName: 'BODY', children: params.bodyChildren ?? [] });
  const clientWidth = params.clientWidth ?? 1000;
  const clientHeight = params.clientHeight ?? 800;
  const docEl = {
    clientWidth,
    clientHeight,
    scrollWidth: params.scrollWidth ?? 1200,
    scrollLeft: 0,
    computedStyle: { direction: 'ltr' as const },
    appendChild: (node: MockNode) => head.appendChild(node),
  };

  const doc = {
    documentElement: docEl,
    head,
    body,
    getElementById(id: string): MockNode | null {
      return head.children.find((c) => !c.removed && c.id === id) ?? null;
    },
    createElement(tag: string): MockNode {
      return new MockNode({ tagName: tag });
    },
  } as unknown as Document;

  const timers: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  const rafs: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  let nextId = 1;

  const matchMedia = vi.fn((query: string) => ({
    matches:
      query === '(prefers-reduced-motion: reduce)' && Boolean(params.prefersReducedMotion),
  }));

  const win = {
    innerWidth: clientWidth,
    innerHeight: clientHeight,
    scrollX: 0,
    matchMedia,
    getComputedStyle(el: MockNode): CSSStyleDeclaration {
      const s = el.computedStyle ?? {};
      return {
        display: s.display ?? 'block',
        visibility: s.visibility ?? 'visible',
        opacity: s.opacity ?? '1',
        position: s.position ?? 'static',
        overflow: s.overflow ?? 'visible',
        overflowX: s.overflowX ?? s.overflow ?? 'visible',
        direction: s.direction ?? 'ltr',
        transform: 'none',
        filter: 'none',
        backdropFilter: 'none',
        perspective: 'none',
        contain: 'none',
        willChange: 'auto',
      } as CSSStyleDeclaration;
    },
    setTimeout(cb: () => void): number {
      const id = nextId++;
      timers.push({ id, cb, cleared: false });
      return id;
    },
    clearTimeout(id: number): void {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    requestAnimationFrame(cb: () => void): number {
      const id = nextId++;
      rafs.push({ id, cb, cleared: false });
      return id;
    },
    cancelAnimationFrame(id: number): void {
      const r = rafs.find((x) => x.id === id);
      if (r) r.cleared = true;
    },
  } as unknown as Window;

  const flushTimers = () => {
    for (const t of timers.splice(0)) {
      if (!t.cleared) t.cb();
    }
  };
  const flushRafs = () => {
    for (const r of rafs.splice(0)) {
      if (!r.cleared) r.cb();
    }
  };

  return { doc, win, docEl, head, body, matchMedia, flushTimers, flushRafs };
}

describe('overflow highlighter match counts and off-screen scroll', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns false, leaves isActive() false, injects no style, and reports count 0 when overflow is positive but zero elements match', () => {
    const hiddenWide = new MockNode({
      rect: { left: 0, right: 1400, top: 20, bottom: 60, width: 1400, height: 40 },
      style: { visibility: 'hidden' },
    });
    const zeroOpacityWide = new MockNode({
      rect: { left: 0, right: 1300, top: 80, bottom: 120, width: 1300, height: 40 },
      style: { opacity: '0' },
    });
    const contentsWide = new MockNode({
      rect: { left: 0, right: 1250, top: 140, bottom: 180, width: 1250, height: 40 },
      style: { display: 'contents' },
    });

    const env = createOverflowEnv({
      clientWidth: 1000,
      clientHeight: 800,
      scrollWidth: 1400,
      bodyChildren: [hiddenWide, zeroOpacityWide, contentsWide],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.apply()).toBe(false);
    expect(highlighter.isActive()).toBe(false);
    expect(highlighter.getMatchCount()).toBe(0);
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
    expect(env.head.children).toHaveLength(0);
    expect(hiddenWide.scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls the first off-screen match in document order with smooth behavior when no match is visible', () => {
    const firstOffscreen = new MockNode({
      rect: { left: 0, right: 1250, top: 1200, bottom: 1260, width: 1250, height: 60 },
    });
    const secondOffscreen = new MockNode({
      rect: { left: 0, right: 1350, top: 1800, bottom: 1860, width: 1350, height: 60 },
    });

    const env = createOverflowEnv({
      clientWidth: 1000,
      clientHeight: 800,
      scrollWidth: 1350,
      bodyChildren: [firstOffscreen, secondOffscreen],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.toggle()).toBe(true);
    expect(highlighter.isActive()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(2);
    expect(firstOffscreen.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(secondOffscreen.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    expect(secondOffscreen.scrollIntoView).not.toHaveBeenCalled();

    // Calling apply() again while already active must not scroll a second time
    expect(highlighter.apply()).toBe(true);
    expect(firstOffscreen.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('uses auto scroll behavior when prefers-reduced-motion: reduce is enabled', () => {
    const offscreen = new MockNode({
      rect: { left: 0, right: 1250, top: 1400, bottom: 1460, width: 1250, height: 60 },
    });

    const env = createOverflowEnv({
      clientWidth: 1000,
      clientHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [offscreen],
      prefersReducedMotion: true,
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.toggle()).toBe(true);
    expect(offscreen.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    });
  });

  it('does not scroll when at least one matched element is already visible in the viewport', () => {
    const offscreenFirst = new MockNode({
      rect: { left: 0, right: 1250, top: -300, bottom: -240, width: 1250, height: 60 },
    });
    const visibleSecond = new MockNode({
      rect: { left: 0, right: 1200, top: 200, bottom: 260, width: 1200, height: 60 },
    });

    const env = createOverflowEnv({
      clientWidth: 1000,
      clientHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [offscreenFirst, visibleSecond],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.toggle()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(2);
    expect(offscreenFirst.scrollIntoView).not.toHaveBeenCalled();
    expect(visibleSecond.scrollIntoView).not.toHaveBeenCalled();
  });

  it('updates match count during scheduleSync and clears highlight mode if matches drop to zero without scrolling', () => {
    const visibleEl = new MockNode({
      rect: { left: 0, right: 1200, top: 100, bottom: 140, width: 1200, height: 40 },
    });
    const offscreenEl = new MockNode({
      rect: { left: 0, right: 1250, top: 1500, bottom: 1540, width: 1250, height: 40 },
    });

    const env = createOverflowEnv({
      clientWidth: 1000,
      clientHeight: 800,
      scrollWidth: 1250,
      bodyChildren: [visibleEl, offscreenEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win, debounceMs: 50 });

    expect(highlighter.toggle()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(2);
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();

    // First element stops overflowing; only off-screen element remains
    visibleEl.rect = { left: 0, right: 900, top: 100, bottom: 140, width: 900, height: 40 };
    highlighter.scheduleSync();
    env.flushTimers();
    env.flushRafs();

    expect(highlighter.isActive()).toBe(true);
    expect(highlighter.getMatchCount()).toBe(1);
    expect(visibleEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(offscreenEl.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();

    // Remaining element becomes hidden while document scrollWidth stays > clientWidth
    offscreenEl.computedStyle = { visibility: 'hidden' };
    highlighter.scheduleSync();
    env.flushTimers();
    env.flushRafs();

    expect(highlighter.isActive()).toBe(false);
    expect(highlighter.getMatchCount()).toBe(0);
    expect(offscreenEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
    expect(offscreenEl.scrollIntoView).not.toHaveBeenCalled();
  });
});

function createFakePopupElement(tag = 'div') {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const children: unknown[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();

  const dispatch = async (event: string, ...args: unknown[]): Promise<void> => {
    for (const listener of listeners.get(event) ?? []) {
      await listener(...args);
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
    setAttribute: vi.fn((k: string, v: string) => attrs.set(k, String(v))),
    getAttribute: vi.fn((k: string) => attrs.get(k) ?? null),
    contains: vi.fn(() => false),
    scrollIntoView: vi.fn(),
    children,
  };
}

describe('popup overflow pill states and localized toasts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
  });

  async function initPopup(options: {
    language: LanguageSetting;
    initialDims: CurrentDimensions;
    toggleResponses: CurrentDimensions[];
  }) {
    const elements = new Map<string, ReturnType<typeof createFakePopupElement>>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        elements.set(id, createFakePopupElement());
      }
      return elements.get(id)!;
    };

    let toggleIndex = 0;
    const sendMessage = vi.fn().mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_CURRENT_DIMENSIONS') {
        return { ok: true, data: options.initialDims };
      }
      if (msg.type === 'TOGGLE_OVERFLOW_HIGHLIGHT') {
        const next = options.toggleResponses[toggleIndex] ?? options.initialDims;
        toggleIndex += 1;
        return { ok: true, data: next };
      }
      return { ok: true, data: options.initialDims };
    });

    const g = globalThis as Record<string, unknown>;
    delete g.browser;
    g.chrome = {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: [],
            [STORAGE_KEYS.SETTINGS]: {
              ...DEFAULT_SETTINGS,
              language: options.language,
              syncEnabled: false,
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
      createElement: vi.fn((tag: string) => createFakePopupElement(tag)),
      createElementNS: vi.fn((_ns: string, tag: string) => createFakePopupElement(tag)),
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

  const BASE_DIMS: CurrentDimensions = {
    windowId: 7,
    windowWidth: 400,
    windowHeight: 800,
    viewportWidth: 384,
    viewportHeight: 712,
    zoom: 1,
    canUndo: false,
    pageStatus: 'ready',
    isRestrictedPage: false,
    horizontalOverflowPx: 42,
    overflowHighlightActive: false,
    overflowMatchCount: 0,
  };

  it.each(['en', 'zh'] as const)(
    'keeps #overflow-pill unpressed and displays zero-match toast in %s when zero elements match',
    async (language) => {
      const t = createTranslator(language);
      const { getEl } = await initPopup({
        language,
        initialDims: BASE_DIMS,
        toggleResponses: [
          {
            ...BASE_DIMS,
            overflowHighlightActive: false,
            overflowMatchCount: 0,
          },
          {
            // Defensive guard: even if overflowHighlightActive is true, matchCount 0 stays inactive
            ...BASE_DIMS,
            overflowHighlightActive: true,
            overflowMatchCount: 0,
          },
        ],
      });

      const pill = getEl('overflow-pill');
      await pill.click();

      expect(pill.classList.contains('active')).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');
      expect(getEl('toast').textContent).toBe(t('overflowHighlightEmptyToast'));

      await pill.click();
      expect(pill.classList.contains('active')).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');
      expect(getEl('toast').textContent).toBe(t('overflowHighlightEmptyToast'));
    }
  );

  it.each(['en', 'zh'] as const)(
    'displays matched count in pill tooltip, aria-label, and toast when active, and cleared toast on toggle off (%s)',
    async (language) => {
      const t = createTranslator(language);
      const { getEl } = await initPopup({
        language,
        initialDims: BASE_DIMS,
        toggleResponses: [
          {
            ...BASE_DIMS,
            overflowHighlightActive: true,
            overflowMatchCount: 3,
          },
          {
            ...BASE_DIMS,
            overflowHighlightActive: false,
            overflowMatchCount: 0,
          },
        ],
      });

      const pill = getEl('overflow-pill');
      await pill.click();

      expect(pill.classList.contains('active')).toBe(true);
      expect(pill.getAttribute('aria-pressed')).toBe('true');
      expect(pill.title).toContain('3');
      expect(pill.getAttribute('aria-label')).toContain('3');
      expect(pill.getAttribute('aria-label')).toContain('+42px');
      expect(getEl('toast').textContent).toBe(
        t('overflowHighlightOnToast').replace('{count}', '3')
      );

      await pill.click();

      expect(pill.classList.contains('active')).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');
      expect(getEl('toast').textContent).toBe(t('overflowHighlightOffToast'));
    }
  );
});

describe('background overflowMatchCount propagation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    delete g.chrome;
    delete g.browser;
  });

  it('forwards overflowMatchCount across getCurrentDimensions, applyResize, and TOGGLE_OVERFLOW_HIGHLIGHT', async () => {
    let highlightActive = false;
    let matchCount = 0;

    const tabsSendMessage = vi.fn().mockImplementation(async (_tabId: number, msg: { type: string }) => {
      if (msg.type === 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT') {
        highlightActive = !highlightActive;
        matchCount = highlightActive ? 4 : 0;
      }
      return {
        innerWidth: 1000,
        innerHeight: 700,
        screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, systemDpr: 1 },
        horizontalOverflowPx: 55,
        overflowHighlightActive: highlightActive,
        overflowMatchCount: matchCount,
      };
    });

    const activeTab = { id: 101, windowId: 1, active: true, url: 'https://example.com' };
    const mockWin = {
      id: 1,
      type: 'normal',
      state: 'normal',
      width: 1016,
      height: 788,
      left: 100,
      top: 100,
      focused: true,
      tabs: [activeTab],
    };

    const g = globalThis as Record<string, unknown>;
    delete g.browser;
    g.chrome = {
      windows: {
        get: vi.fn().mockResolvedValue(mockWin),
        getLastFocused: vi.fn().mockResolvedValue(mockWin),
        update: vi.fn().mockResolvedValue(mockWin),
        onRemoved: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn().mockResolvedValue([activeTab]),
        sendMessage: tabsSendMessage,
        getZoom: vi.fn().mockResolvedValue(1),
        setZoom: vi.fn().mockResolvedValue(undefined),
        onRemoved: { addListener: vi.fn() },
      },
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false },
            [STORAGE_KEYS.PRESETS]: [],
          }),
          set: vi.fn().mockResolvedValue(undefined),
        },
        session: {
          get: vi.fn().mockResolvedValue({}),
          set: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined),
        },
      },
      runtime: {
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() },
      },
    };

    vi.resetModules();
    const { getCurrentDimensions, applyResize, handleMessage } = await import(
      '../src/background/index'
    );

    const initial = await getCurrentDimensions(undefined, false, 1);
    expect(initial.overflowHighlightActive).toBe(false);
    expect(initial.overflowMatchCount).toBe(0);

    const toggledOn = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as CurrentDimensions;
    expect(toggledOn.overflowHighlightActive).toBe(true);
    expect(toggledOn.overflowMatchCount).toBe(4);

    const resized = await applyResize({
      width: 1000,
      height: 700,
      target: 'viewport',
      alignment: 'keep',
      windowId: 1,
    });
    expect(resized.overflowHighlightActive).toBe(true);
    expect(resized.overflowMatchCount).toBe(4);

    const toggledOff = (await handleMessage({
      type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
      windowId: 1,
    })) as CurrentDimensions;
    expect(toggledOff.overflowHighlightActive).toBe(false);
    expect(toggledOff.overflowMatchCount).toBe(0);
  });
});
