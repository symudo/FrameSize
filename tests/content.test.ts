import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { StyleSheetLike } from '../src/shared/breakpoints';
import type { RuntimeMessage, ViewportMetrics } from '../src/shared/types';

interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
  className: string;
  style: Record<string, string>;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
  };
  children: FakeElement[];
  append: ReturnType<typeof vi.fn>;
  appendChild: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  attachShadow: ReturnType<typeof vi.fn>;
}

function createFakeElement(tag = 'div'): FakeElement {
  const classes = new Set<string>();
  const children: FakeElement[] = [];
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    className: '',
    style: {},
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      contains: (c: string) => classes.has(c),
    },
    children,
    append: vi.fn((...nodes: FakeElement[]) => {
      children.push(...nodes);
    }),
    appendChild: vi.fn((node: FakeElement) => {
      children.push(node);
      return node;
    }),
    remove: vi.fn(),
    attachShadow: vi.fn(() => ({
      appendChild: vi.fn((node: FakeElement) => {
        children.push(node);
        return node;
      }),
    })),
  };
  return el;
}

interface ContentEnvOptions {
  breakpointPreset?: 'auto' | 'tailwind' | 'bootstrap' | 'off';
  rootFontSize?: string;
  innerWidth?: number;
  innerHeight?: number;
  styleSheets?: StyleSheetLike[];
}

async function mountContentScript(opts: ContentEnvOptions = {}) {
  const sheets: StyleSheetLike[] = [...(opts.styleSheets ?? [])];
  const createdByClass = new Map<string, ReturnType<typeof createFakeElement>>();

  let messageListener:
    | ((msg: RuntimeMessage, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void)
    | null = null;

  const docEl = {
    contains: vi.fn(() => true),
    appendChild: vi.fn(),
  };

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    requestAnimationFrame?: (cb: () => void) => number;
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
            breakpointPreset: opts.breakpointPreset ?? 'tailwind',
            tooltipEnabled: true,
          },
        }),
        set: vi.fn(),
      },
      onChanged: {
        addListener: vi.fn(),
      },
    },
    runtime: {
      sendMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn((fn) => {
          messageListener = fn;
        }),
      },
    },
  };

  const winObj: Record<string, unknown> = {
    innerWidth: opts.innerWidth ?? 900,
    innerHeight: opts.innerHeight ?? 700,
    outerWidth: (opts.innerWidth ?? 900) + 16,
    outerHeight: (opts.innerHeight ?? 700) + 88,
    devicePixelRatio: 1,
    screen: {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      width: 1920,
      height: 1080,
    },
    getComputedStyle: vi.fn(() => ({
      fontSize: opts.rootFontSize ?? '16px',
    })),
    addEventListener: vi.fn(),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
  };
  winObj.top = winObj;
  g.window = winObj;

  g.document = {
    documentElement: docEl,
    styleSheets: sheets,
    getElementById: vi.fn(() => null),
    createElement: vi.fn((tag: string) => {
      const el = createFakeElement(tag);
      const origDesc = Object.getOwnPropertyDescriptor(el, 'className');
      Object.defineProperty(el, 'className', {
        get: () => origDesc?.value ?? '',
        set: (val: string) => {
          if (origDesc) origDesc.value = val;
          createdByClass.set(val, el);
        },
        configurable: true,
      });
      return el;
    }),
  };
  g.requestAnimationFrame = (cb: () => void) => {
    cb();
    return 1;
  };

  vi.resetModules();
  await import('../src/content/index');
  // Flush refreshState() microtasks
  await Promise.resolve();
  await Promise.resolve();

  const sendToContent = <T>(msg: RuntimeMessage): T | undefined => {
    let response: unknown;
    messageListener?.(msg, {}, (res) => {
      response = res;
    });
    return response as T | undefined;
  };

  return { sheets, sendToContent, winObj, createdByClass };
}

describe('content script breakpoint integration', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      requestAnimationFrame?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.requestAnimationFrame;
  });

  it('uses browser initial 16px font size for em/rem media queries even when html { font-size: 10px }', async () => {
    const { sendToContent } = await mountContentScript({
      breakpointPreset: 'auto',
      rootFontSize: '10px', // html { font-size: 62.5% }
      styleSheets: [
        {
          cssRules: [
            { media: { mediaText: '(min-width: 48rem)' } }, // must be 768px, NOT 480px
            { media: { mediaText: '(min-width: 64em)' } }, // must be 1024px, NOT 640px
          ],
        },
      ],
    });

    const metrics = sendToContent<ViewportMetrics>({ type: 'QUERY_PAGE_METRICS' });
    expect(metrics?.breakpoints?.widths).toEqual([768, 1024]);
  });

  it('skips stylesheet scanning in non-auto mode unless includeBreakpoints is true', async () => {
    const cssRulesGetter = vi.fn(() => [
      { media: { mediaText: '(min-width: 600px)' } },
    ]);
    const sheet: StyleSheetLike = {
      get cssRules() {
        return cssRulesGetter();
      },
    };

    const { sendToContent } = await mountContentScript({
      breakpointPreset: 'tailwind',
      styleSheets: [sheet],
    });

    const defaultMetrics = sendToContent<ViewportMetrics>({ type: 'QUERY_PAGE_METRICS' });
    expect(defaultMetrics?.breakpoints).toBeUndefined();
    expect(cssRulesGetter).not.toHaveBeenCalled();

    const explicitFalse = sendToContent<ViewportMetrics>({
      type: 'QUERY_PAGE_METRICS',
      includeBreakpoints: false,
    });
    expect(explicitFalse?.breakpoints).toBeUndefined();
    expect(cssRulesGetter).not.toHaveBeenCalled();

    const explicitTrue = sendToContent<ViewportMetrics>({
      type: 'QUERY_PAGE_METRICS',
      includeBreakpoints: true,
    });
    expect(explicitTrue?.breakpoints?.widths).toEqual([600]);
    expect(cssRulesGetter).toHaveBeenCalledTimes(1);
  });

  it('refreshes tooltip breakpoint badge in auto mode after dynamic stylesheet injection', async () => {
    const { sheets, sendToContent, createdByClass } = await mountContentScript({
      breakpointPreset: 'auto',
      innerWidth: 850,
      styleSheets: [
        {
          cssRules: [{ media: { mediaText: '(min-width: 600px)' } }],
        },
      ],
    });

    sendToContent({ type: 'SHOW_TOOLTIP_HINT', windowWidth: 866, windowHeight: 788 });
    expect(createdByClass.get('fs-bp')?.textContent).toBe('600px');

    // Dynamically inject a new stylesheet with an 800px breakpoint
    sheets.push({
      cssRules: [{ media: { mediaText: '(min-width: 800px)' } }],
    });

    sendToContent({ type: 'SHOW_TOOLTIP_HINT', windowWidth: 866, windowHeight: 788 });
    expect(createdByClass.get('fs-bp')?.textContent).toBe('800px');
  });
});
