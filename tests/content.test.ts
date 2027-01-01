import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { RuntimeMessage, Settings } from '../src/shared/types';

interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
  style: Record<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  shadowRoot: FakeElement | null;
  className: string;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };
  attachShadow: (init: { mode: string }) => FakeElement;
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  contains: (node: FakeElement | null) => boolean;
  remove: () => void;
}

function createFakeElement(tag = 'div'): FakeElement {
  const classes = new Set<string>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    style: {},
    children: [],
    parent: null,
    shadowRoot: null,
    get className() {
      return [...classes].join(' ');
    },
    set className(value: string) {
      classes.clear();
      for (const token of value.split(/\s+/).filter(Boolean)) {
        classes.add(token);
      }
    },
    classList: {
      add: (...tokens: string[]) => {
        for (const t of tokens) classes.add(t);
      },
      remove: (...tokens: string[]) => {
        for (const t of tokens) classes.delete(t);
      },
      contains: (token: string) => classes.has(token),
    },
    attachShadow: () => {
      const root = createFakeElement('#shadow-root');
      el.shadowRoot = root;
      return root;
    },
    appendChild: (child: FakeElement) => {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    append: (...nodes: FakeElement[]) => {
      for (const node of nodes) {
        node.parent = el;
        el.children.push(node);
      }
    },
    contains: (node: FakeElement | null) => {
      if (!node) return false;
      if (node === el) return true;
      return el.children.some((c) => c.contains(node));
    },
    remove: () => {
      if (!el.parent) return;
      const idx = el.parent.children.indexOf(el);
      if (idx >= 0) el.parent.children.splice(idx, 1);
      el.parent = null;
    },
  };
  return el;
}

interface ContentEnvOptions {
  hidden?: boolean;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  settings?: Partial<Settings>;
}

async function setupContentEnv(opts: ContentEnvOptions = {}) {
  vi.resetModules();
  vi.useFakeTimers();

  const settings: Settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.SETTINGS]: settings,
    [STORAGE_KEYS.PRESETS]: [],
  };

  const windowListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentElement = createFakeElement('html');

  const doc = {
    hidden: opts.hidden ?? false,
    documentElement,
    createElement: (tag: string) => createFakeElement(tag),
    getElementById: (id: string) => documentElement.children.find((c) => c.id === id) ?? null,
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = documentListeners.get(type) ?? [];
      list.push(handler);
      documentListeners.set(type, list);
    }),
  };

  const win: Record<string, unknown> = {
    innerWidth: opts.innerWidth ?? 1280,
    innerHeight: opts.innerHeight ?? 800,
    outerWidth: opts.outerWidth ?? 1296,
    outerHeight: opts.outerHeight ?? 888,
    devicePixelRatio: 1,
    screen: {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
    },
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(handler);
      windowListeners.set(type, list);
    }),
    setTimeout: vi.fn((fn: () => void, delay?: number) => globalThis.setTimeout(fn, delay) as unknown as number),
    clearTimeout: vi.fn((id: number) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>)),
  };
  win.top = win;

  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const requestAnimationFrameMock = vi.fn((cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  const cancelAnimationFrameMock = vi.fn((id: number) => {
    rafQueue.delete(id);
  });

  type MessageListener = (
    message: RuntimeMessage,
    sender: unknown,
    sendResponse: (response?: unknown) => void
  ) => boolean | void;
  let messageListener: MessageListener | null = null;

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    requestAnimationFrame?: unknown;
    cancelAnimationFrame?: unknown;
  };
  delete g.browser;
  g.window = win;
  g.document = doc;
  g.requestAnimationFrame = requestAnimationFrameMock;
  g.cancelAnimationFrame = cancelAnimationFrameMock;
  g.chrome = {
    storage: {
      local: {
        get: vi.fn().mockImplementation(async (keys?: string | string[]) => {
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          }
          if (typeof keys === 'string') return { [keys]: localStore[keys] };
          return { ...localStore };
        }),
        set: vi.fn(),
      },
      onChanged: {
        addListener: vi.fn(),
      },
    },
    runtime: {
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListener = fn;
        }),
      },
      sendMessage: vi.fn(),
    },
  };

  await import('../src/content/index');
  // Allow initial refreshState() promise to resolve so isReady becomes true
  await Promise.resolve();
  await Promise.resolve();

  const getTooltipEl = (): FakeElement | null => {
    const host = doc.getElementById('framesize-tooltip-host');
    if (!host?.shadowRoot) return null;
    return host.shadowRoot.children.find((c) => c.tagName === 'DIV') ?? null;
  };

  const dispatchResize = (w: number, h: number) => {
    win.innerWidth = w;
    win.innerHeight = h;
    for (const fn of windowListeners.get('resize') ?? []) fn();
  };

  const setHidden = (hidden: boolean, fireVisibilityChange = true) => {
    doc.hidden = hidden;
    if (fireVisibilityChange) {
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    }
  };

  const flushAnimationFrames = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(performance.now());
    }
  };

  const sendRuntimeMessage = (message: RuntimeMessage) => {
    const sendResponse = vi.fn();
    messageListener?.(message, {}, sendResponse);
    return sendResponse;
  };

  return {
    win,
    doc,
    rafQueue,
    requestAnimationFrameMock,
    cancelAnimationFrameMock,
    getTooltipEl,
    dispatchResize,
    setHidden,
    flushAnimationFrames,
    sendRuntimeMessage,
  };
}

describe('content HUD visibility and animation frame lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      requestAnimationFrame?: unknown;
      cancelAnimationFrame?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.requestAnimationFrame;
    delete g.cancelAnimationFrame;
  });

  it('suppresses resize HUD in hidden tabs and updates cached dimensions to avoid spurious flash later', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // Returning to the tab with no further size change should not flash the HUD
    env.setHidden(false);
    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // A genuine resize while visible shows the HUD normally
    env.dispatchResize(1440, 900);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });

  it('cancels pending showRafId when hideTimer fires before the animation frame runs', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    const scheduledRafId = env.requestAnimationFrameMock.mock.results[0].value as number;
    expect(env.rafQueue.has(scheduledRafId)).toBe(true);

    // Simulate hideTimer expiring before rAF executes (e.g. background tab throttling)
    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(scheduledRafId);
    expect(env.rafQueue.size).toBe(0);

    // Flushing rAF afterwards must not leave .visible stuck on the tooltip
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels prior showRafId on rapid consecutive resizes on a visible tab', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1100, 800);
    const firstRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.dispatchResize(1000, 750);
    const secondRafId = env.requestAnimationFrameMock.mock.results[1].value as number;

    env.dispatchResize(900, 700);
    const thirdRafId = env.requestAnimationFrameMock.mock.results[2].value as number;

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledTimes(2);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(1, firstRafId);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(2, secondRafId);
    expect([...env.rafQueue.keys()]).toEqual([thirdRafId]);

    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels pending frame, clears hideTimer, and removes .visible when tab hides mid-transition or mid-display', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    // Case 1: tab hides while rAF is still queued (mid-transition)
    env.dispatchResize(1024, 768);
    const pendingRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.setHidden(true);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
    expect(env.win.clearTimeout).toHaveBeenCalled();

    // Case 2: tab becomes visible, displays HUD, then hides mid-display
    env.setHidden(false);
    env.dispatchResize(1366, 768);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    env.setHidden(true);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('skips adding .visible if document.hidden becomes true before queued rAF callback executes', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    // Flip document.hidden without firing visibilitychange to test the rAF guard directly
    env.setHidden(true, false);
    env.flushAnimationFrames();

    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('gates SHOW_TOOLTIP_HINT on document.hidden while preserving visible-tab hints and QUERY_PAGE_METRICS', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    const hiddenHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1296,
      windowHeight: 888,
    });
    expect(hiddenHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    const metricsResp = env.sendRuntimeMessage({ type: 'QUERY_PAGE_METRICS' });
    expect(metricsResp).toHaveBeenCalledWith({
      innerWidth: 1280,
      innerHeight: 800,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
    });

    env.setHidden(false);
    const visibleHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1440,
      windowHeight: 900,
    });
    expect(visibleHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });
});
