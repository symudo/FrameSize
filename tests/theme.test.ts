import { afterEach, describe, expect, it, vi } from 'vitest';
import { sanitizeSettings } from '../src/shared/storage';
import {
  applyTheme,
  readCachedTheme,
  resolveEffectiveTheme,
  THEME_CACHE_KEY,
  toggleThemeSetting,
  watchSystemTheme,
} from '../src/shared/theme';
import type { ThemeSetting } from '../src/shared/types';

describe('theme utilities', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    const g = globalThis as Record<string, unknown>;
    delete g.window;
    delete g.localStorage;
  });

  it('resolves explicit light/dark and system preference correctly', () => {
    expect(resolveEffectiveTheme('light', true)).toBe('light');
    expect(resolveEffectiveTheme('dark', false)).toBe('dark');
    expect(resolveEffectiveTheme('system', false)).toBe('light');
    expect(resolveEffectiveTheme('system', true)).toBe('dark');
  });

  it('toggles between light and dark based on current effective theme', () => {
    expect(toggleThemeSetting('light')).toBe('dark');
    expect(toggleThemeSetting('dark')).toBe('light');
  });

  it('applies data-theme attribute, colorScheme, and caches setting in localStorage', () => {
    const store = new Map<string, string>();
    const g = globalThis as Record<string, unknown>;
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const attrs = new Map<string, string>();
    const fakeDoc = {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        style: { colorScheme: '' },
      },
    };

    expect(applyTheme('dark', fakeDoc, false)).toBe('dark');
    expect(attrs.get('data-theme')).toBe('dark');
    expect(fakeDoc.documentElement.style.colorScheme).toBe('dark');
    expect(store.get(THEME_CACHE_KEY)).toBe('dark');
    expect(readCachedTheme()).toBe('dark');

    expect(applyTheme('system', fakeDoc, false)).toBe('light');
    expect(attrs.get('data-theme')).toBe('light');
    expect(store.get(THEME_CACHE_KEY)).toBe('system');
    expect(readCachedTheme()).toBe('system');
  });

  it('reacts dynamically to prefers-color-scheme changes only when in system mode', () => {
    let listener: ((ev: MediaQueryListEvent) => void) | null = null;
    const g = globalThis as Record<string, unknown>;
    g.window = {
      matchMedia: vi.fn(() => ({
        matches: false,
        addEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
          listener = fn;
        },
        removeEventListener: vi.fn(),
      })),
    };

    let mode: ThemeSetting = 'system';
    const onChange = vi.fn();
    const stop = watchSystemTheme(() => mode, onChange);

    expect(listener).not.toBeNull();
    listener!({ matches: true } as MediaQueryListEvent);
    expect(onChange).toHaveBeenCalledWith('dark');

    onChange.mockClear();
    mode = 'light';
    listener!({ matches: false } as MediaQueryListEvent);
    expect(onChange).not.toHaveBeenCalled();

    stop();
  });

  it('sanitizes theme setting with fallback to system', () => {
    expect(sanitizeSettings({ theme: 'dark' }).theme).toBe('dark');
    expect(sanitizeSettings({ theme: 'light' }).theme).toBe('light');
    expect(sanitizeSettings({ theme: 'system' }).theme).toBe('system');
    expect(sanitizeSettings({ theme: 'invalid' }).theme).toBe('system');
    expect(sanitizeSettings({}).theme).toBe('system');
  });
});
