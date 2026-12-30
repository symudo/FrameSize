import type { ScreenWorkArea } from './types';

export function $<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function getWindowScreenWorkArea(
  fallbackWidth: number,
  fallbackHeight: number
): ScreenWorkArea {
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
  return {
    availLeft: typeof scr.availLeft === 'number' ? scr.availLeft : 0,
    availTop: typeof scr.availTop === 'number' ? scr.availTop : 0,
    availWidth: scr.availWidth || fallbackWidth,
    availHeight: scr.availHeight || fallbackHeight,
    systemDpr: window.devicePixelRatio || 1,
  };
}

export function createToastController(
  elementId: string,
  durationMs: number
): (text: string) => void {
  let toastTimer: number | null = null;
  return (text: string): void => {
    const el = $<HTMLDivElement>(elementId);
    el.textContent = text;
    el.classList.add('show');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.classList.remove('show');
      toastTimer = null;
    }, durationMs);
  };
}
