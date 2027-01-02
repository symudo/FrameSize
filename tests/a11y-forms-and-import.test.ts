import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { CurrentDimensions, Preset, Settings } from '../src/shared/types';
import { createFakeElement, type FakeElement } from './helpers/fakeDom';

const BASE_PRESETS: Preset[] = [
  { id: 'p1', title: 'Desktop', width: 1440, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' },
];

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe('a11y inline form errors and import mode legend', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      HTMLElement?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.HTMLElement;
  });

  it('popup #custom-form displays persistent inline error with aria-invalid and aria-describedby, and clears on edit', async () => {
    vi.useFakeTimers();
    const elements = new Map<string, FakeElement>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        const el = createFakeElement('div', id);
        if (id === 'custom-form-error') el.classList.add('hidden');
        elements.set(id, el);
      }
      return elements.get(id)!;
    };

    const dims: CurrentDimensions = {
      windowId: 7,
      windowWidth: 1456,
      windowHeight: 988,
      viewportWidth: 1440,
      viewportHeight: 900,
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
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: BASE_PRESETS,
            [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, language: 'en', syncEnabled: false },
          }),
          set: vi.fn().mockResolvedValue(undefined),
        },
      },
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
      setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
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

    const wInput = getEl('input-width');
    const hInput = getEl('input-height');
    const errorEl = getEl('custom-form-error');
    const toastEl = getEl('toast');

    // Submit with invalid width (< 200) and valid height
    wInput.value = '100';
    hInput.value = '720';
    await getEl('custom-form').dispatchEvent('submit');
    await flushMicrotasks();

    const tEn = createTranslator('en');
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(errorEl.textContent).toBe(tEn('invalidSize'));
    expect(wInput.getAttribute('aria-invalid')).toBe('true');
    expect(wInput.getAttribute('aria-describedby')).toBe('custom-form-error');
    expect(hInput.getAttribute('aria-invalid')).toBeNull();
    expect(toastEl.classList.contains('show')).toBe(false);

    // Persists beyond toast timeout (1800ms)
    vi.advanceTimersByTime(5000);
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(errorEl.textContent).toBe(tEn('invalidSize'));

    // Clears on user edit
    wInput.value = '1280';
    await wInput.dispatchEvent('input');
    expect(errorEl.classList.contains('hidden')).toBe(true);
    expect(errorEl.textContent).toBe('');
    expect(wInput.getAttribute('aria-invalid')).toBeNull();
    expect(wInput.getAttribute('aria-describedby')).toBeNull();

    // Both blank marks both inputs invalid via Save button too
    wInput.value = '';
    hInput.value = '';
    await getEl('btn-save-custom').dispatchEvent('click');
    await flushMicrotasks();
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(wInput.getAttribute('aria-invalid')).toBe('true');
    expect(hInput.getAttribute('aria-invalid')).toBe('true');

    // Shift+ArrowUp adjusts value and dispatches input event, clearing inline error
    wInput.value = '195';
    await wInput.dispatchEvent('keydown', { key: 'ArrowUp', shiftKey: true });
    expect(wInput.value).toBe('205');
    expect(errorEl.classList.contains('hidden')).toBe(true);
    expect(errorEl.textContent).toBe('');
    expect(wInput.getAttribute('aria-invalid')).toBeNull();
    expect(wInput.getAttribute('aria-describedby')).toBeNull();
  });

  it('options #preset-form displays persistent inline error, clears on edit/close, and localizes import mode legend', async () => {
    const elements = new Map<string, FakeElement>();
    const getEl = (id: string) => {
      if (!elements.has(id)) {
        const el = createFakeElement('div', id);
        if (id === 'preset-modal' || id === 'preset-form-error') el.classList.add('hidden');
        elements.set(id, el);
      }
      return elements.get(id)!;
    };

    const settings: Settings = { ...DEFAULT_SETTINGS, language: 'en', syncEnabled: false };
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      HTMLElement?: unknown;
    };
    delete g.browser;
    g.HTMLElement = class FakeHTMLElement {};
    g.chrome = {
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({
            [STORAGE_KEYS.SYNC_PREF]: false,
            [STORAGE_KEYS.PRESETS]: BASE_PRESETS,
            [STORAGE_KEYS.SETTINGS]: settings,
          }),
          set: vi.fn().mockResolvedValue(undefined),
        },
        onChanged: { addListener: vi.fn() },
      },
      runtime: {
        getManifest: vi.fn(() => ({ version: '2.1.0' })),
      },
      commands: { getAll: vi.fn().mockResolvedValue([]) },
    };
    g.window = {
      location: { hash: '' },
      addEventListener: vi.fn(),
      confirm: vi.fn(() => true),
      setTimeout: (...args: Parameters<typeof globalThis.setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => globalThis.clearTimeout(id),
    };
    g.document = {
      documentElement: { lang: '' },
      getElementById: vi.fn(() => null),
      createElement: vi.fn((tag: string) => createFakeElement(tag)),
      createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
      addEventListener: vi.fn(),
      querySelector: vi.fn(() => null),
      querySelectorAll: vi.fn(() => []),
      activeElement: null,
    };

    vi.resetModules();
    const { init } = await import('../src/options/index');
    (g.document as { getElementById: ReturnType<typeof vi.fn> }).getElementById.mockImplementation(
      (id: string) => getEl(id)
    );
    await init();

    const tEn = createTranslator('en');
    expect(getEl('lbl-import-mode').textContent).toBe(tEn('importModeLabel'));

    // Open modal and submit invalid dimensions
    await getEl('btn-add-preset').dispatchEvent('click');
    const widthInput = getEl('f-width');
    const heightInput = getEl('f-height');
    const errorEl = getEl('preset-form-error');
    const toastEl = getEl('toast');

    widthInput.value = '150';
    heightInput.value = '';
    await getEl('preset-form').dispatchEvent('submit');
    await flushMicrotasks();

    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(errorEl.textContent).toBe(tEn('invalidSize'));
    expect(widthInput.getAttribute('aria-invalid')).toBe('true');
    expect(widthInput.getAttribute('aria-describedby')).toBe('preset-form-error');
    expect(heightInput.getAttribute('aria-invalid')).toBeNull();
    expect(toastEl.classList.contains('show')).toBe(false);

    // Editing clears error
    widthInput.value = '800';
    await widthInput.dispatchEvent('input');
    expect(errorEl.classList.contains('hidden')).toBe(true);
    expect(widthInput.getAttribute('aria-invalid')).toBeNull();
    expect(widthInput.getAttribute('aria-describedby')).toBeNull();

    // Closing modal clears error
    widthInput.value = '';
    heightInput.value = '';
    await getEl('preset-form').dispatchEvent('submit');
    await flushMicrotasks();
    expect(errorEl.classList.contains('hidden')).toBe(false);
    expect(widthInput.getAttribute('aria-invalid')).toBe('true');
    expect(heightInput.getAttribute('aria-invalid')).toBe('true');

    await getEl('btn-cancel-modal').dispatchEvent('click');
    expect(errorEl.classList.contains('hidden')).toBe(true);
    expect(widthInput.getAttribute('aria-invalid')).toBeNull();
    expect(heightInput.getAttribute('aria-invalid')).toBeNull();
  });
});
