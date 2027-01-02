import type { ThemeSetting } from './types';

export type EffectiveTheme = 'light' | 'dark';

export const THEME_CACHE_KEY = 'framesize_theme';

export function isThemeSetting(val: unknown): val is ThemeSetting {
  return val === 'system' || val === 'light' || val === 'dark';
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

export function resolveEffectiveTheme(
  setting: ThemeSetting,
  prefersDark: boolean = getSystemPrefersDark()
): EffectiveTheme {
  if (setting === 'light' || setting === 'dark') {
    return setting;
  }
  return prefersDark ? 'dark' : 'light';
}

export function readCachedTheme(): ThemeSetting {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(THEME_CACHE_KEY);
      if (isThemeSetting(raw)) return raw;
    }
  } catch {
    // ignore storage access errors in restricted contexts
  }
  return 'system';
}

export function writeCachedTheme(setting: ThemeSetting): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_CACHE_KEY, setting);
    }
  } catch {
    // ignore storage access errors
  }
}

interface DocumentElementLike {
  setAttribute?: (name: string, value: string) => void;
  style?: { colorScheme?: string };
}

export function applyTheme(
  setting: ThemeSetting,
  doc: { documentElement?: DocumentElementLike } | undefined = typeof document !== 'undefined'
    ? document
    : undefined,
  prefersDark?: boolean
): EffectiveTheme {
  const effective = resolveEffectiveTheme(setting, prefersDark);
  const root = doc?.documentElement;
  if (root && typeof root.setAttribute === 'function') {
    root.setAttribute('data-theme', effective);
  }
  if (root?.style) {
    root.style.colorScheme = effective;
  }
  writeCachedTheme(setting);
  return effective;
}

export function toggleThemeSetting(currentEffective: EffectiveTheme): 'light' | 'dark' {
  return currentEffective === 'dark' ? 'light' : 'dark';
}

export function watchSystemTheme(
  getThemeSetting: () => ThemeSetting,
  onChange: (effective: EffectiveTheme) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  let mql: MediaQueryList;
  try {
    mql = window.matchMedia('(prefers-color-scheme: dark)');
  } catch {
    return () => {};
  }

  const handler = (ev: MediaQueryListEvent): void => {
    if (getThemeSetting() !== 'system') return;
    const effective = applyTheme('system', undefined, ev.matches);
    onChange(effective);
  };

  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }
  return () => {};
}
