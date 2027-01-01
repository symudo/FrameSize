import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions } from '../src/shared/types';

function createFakeElement(tag = 'div') {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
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
    setAttribute: vi.fn((name: string, value: string) => {
      attributes.set(name, value);
    }),
    getAttribute: vi.fn((name: string) => attributes.get(name) ?? null),
    removeAttribute: vi.fn((name: string) => {
      attributes.delete(name);
    }),
    contains: vi.fn(() => false),
    scrollIntoView: vi.fn(),
    children,
  };
}

describe('popup status banner ARIA live regions and focus preservation', () => {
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

    return { init, getEl };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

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

  it('hides visual .banner-text from AXTree, re-announces repeated retry failures after 100ms, and preserves button node', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Background unavailable' })
      .mockResolvedValueOnce({ ok: false, error: 'Still unavailable' })
      .mockResolvedValueOnce({ ok: true, data: makeDims({ pageStatus: 'ready' }) });

    const { init, getEl } = await setupPopupHarness({ sendMessage });

    await init();

    const banner = getEl('restricted-banner')!;
    const statusLive = getEl('banner-status-live')!;
    const alertLive = getEl('banner-alert-live')!;

    expect(banner.classList.contains('hidden')).toBe(false);
    expect(banner.classList.contains('error')).toBe(true);

    const textSpan = banner.children[0] as ReturnType<typeof createFakeElement>;
    const retryBtn = banner.children[1] as ReturnType<typeof createFakeElement>;
    expect(textSpan.getAttribute('aria-hidden')).toBe('true');
    expect(textSpan.textContent).toBe(tEn('loadDimensionsError'));
    expect(alertLive.textContent).toBe(tEn('loadDimensionsError'));
    expect(statusLive.textContent).toBe('');

    const replaceCallsBeforeRetry = banner.replaceChildren.mock.calls.length;

    // Click Retry -> fails again with the same message
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);

    // Button node is reused in place (no replaceChildren), preserving focus
    expect(banner.children[1]).toBe(retryBtn);
    expect(banner.replaceChildren).toHaveBeenCalledTimes(replaceCallsBeforeRetry);

    // Cleared immediately and stays empty before the 100ms AXTree re-announce window
    expect(alertLive.textContent).toBe('');
    await vi.advanceTimersByTimeAsync(50);
    expect(alertLive.textContent).toBe('');

    // Re-announced after 100ms
    await vi.advanceTimersByTimeAsync(50);
    expect(alertLive.textContent).toBe(tEn('loadDimensionsError'));
    expect(statusLive.textContent).toBe('');

    // Click Retry again -> succeeds with ready status, clearing both regions
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);

    expect(banner.classList.contains('hidden')).toBe(true);
    expect(alertLive.textContent).toBe('');
    expect(statusLive.textContent).toBe('');
  });

  it('cancels pending error re-announcement if banner transitions to hidden before 100ms elapses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Failed 1' })
      .mockResolvedValueOnce({ ok: false, error: 'Failed 2' })
      .mockResolvedValueOnce({ ok: true, data: makeDims({ pageStatus: 'ready' }) });

    const { init, getEl } = await setupPopupHarness({ sendMessage });

    await init();

    const banner = getEl('restricted-banner')!;
    const alertLive = getEl('banner-alert-live')!;
    const retryBtn = banner.children[1] as ReturnType<typeof createFakeElement>;

    // Trigger repeated error (schedules 100ms timer)
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(alertLive.textContent).toBe('');

    // Trigger successful Retry before 100ms elapses
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);

    // Advance past 100ms -> stale error must not reappear
    await vi.advanceTimersByTimeAsync(150);
    expect(alertLive.textContent).toBe('');
  });

  it('keeps the full 100ms throttle window when identical errors fail rapidly before timer fires', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Failed 1' })
      .mockResolvedValueOnce({ ok: false, error: 'Failed 2' })
      .mockResolvedValueOnce({ ok: false, error: 'Failed 3' });

    const { init, getEl } = await setupPopupHarness({ sendMessage });
    await init();

    const banner = getEl('restricted-banner')!;
    const alertLive = getEl('banner-alert-live')!;
    const retryBtn = banner.children[1] as ReturnType<typeof createFakeElement>;

    // First retry fails -> clears alertLive and starts 100ms window
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(alertLive.textContent).toBe('');

    // Second retry fails 40ms later while alertLive is still empty -> must NOT write back synchronously
    await vi.advanceTimersByTimeAsync(40);
    retryBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(alertLive.textContent).toBe('');

    // 60ms after second failure (100ms since first) -> old timer was canceled, still empty
    await vi.advanceTimersByTimeAsync(60);
    expect(alertLive.textContent).toBe('');

    // 100ms after second failure -> re-announced
    await vi.advanceTimersByTimeAsync(40);
    expect(alertLive.textContent).toBe(tEn('loadDimensionsError'));
  });

  it('reuses reload button with aria-disabled during reload, preserves needsReloadHint without duplicating Reloading…, and clears on ready', async () => {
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

    const reloadBtn = banner.children[1] as ReturnType<typeof createFakeElement>;
    const replaceCallsBeforeReload = banner.replaceChildren.mock.calls.length;

    // Click Reload -> reuses button with aria-disabled="true" (keeps focus) and preserves needsReloadHint
    reloadBtn.dispatchEvent('click');

    expect(banner.children[1]).toBe(reloadBtn);
    expect(banner.replaceChildren).toHaveBeenCalledTimes(replaceCallsBeforeReload);
    expect(reloadBtn.disabled).toBe(false);
    expect(reloadBtn.getAttribute('aria-disabled')).toBe('true');
    expect(reloadBtn.textContent).toBe(tEn('reloadingTab'));
    expect(statusLive.textContent).toBe(tEn('needsReloadHint'));
    expect(alertLive.textContent).toBe('');

    // Second click while aria-disabled is ignored
    reloadBtn.dispatchEvent('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).toHaveBeenCalledTimes(2);

    // Reload finishes -> ready clears both live regions
    resolveReload({ ok: true, data: makeDims({ pageStatus: 'ready' }) });
    await vi.advanceTimersByTimeAsync(0);

    expect(banner.classList.contains('hidden')).toBe(true);
    expect(statusLive.textContent).toBe('');
    expect(alertLive.textContent).toBe('');
  });

  it('re-enables the same reload button node if reload fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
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
      .mockResolvedValueOnce({ ok: false, error: 'Reload failed' });

    const { init, getEl } = await setupPopupHarness({ sendMessage });
    await init();

    const banner = getEl('restricted-banner')!;
    const reloadBtn = banner.children[1] as ReturnType<typeof createFakeElement>;

    reloadBtn.dispatchEvent('click');
    expect(reloadBtn.getAttribute('aria-disabled')).toBe('true');

    await vi.advanceTimersByTimeAsync(0);

    expect(banner.children[1]).toBe(reloadBtn);
    expect(reloadBtn.getAttribute('aria-disabled')).toBeNull();
    expect(reloadBtn.textContent).toBe(tEn('reloadTab'));
    expect(getEl('banner-status-live')!.textContent).toBe(tEn('needsReloadHint'));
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
    expect((banner.children[0] as ReturnType<typeof createFakeElement>).getAttribute('aria-hidden')).toBe(
      'true'
    );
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
    vi.spyOn(console, 'error').mockImplementation(() => {});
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
