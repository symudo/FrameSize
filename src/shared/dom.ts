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

export interface DimensionFormErrorController {
  clear: () => void;
  show: (message: string) => void;
}

export function createDimensionFormErrorController(options: {
  errorId: string;
  widthInputId: string;
  heightInputId: string;
  minSize: number;
}): DimensionFormErrorController {
  const clearInputError = (input: HTMLElement | null): void => {
    input?.removeAttribute?.('aria-invalid');
    input?.removeAttribute?.('aria-describedby');
  };

  const setInputError = (input: HTMLElement | null, invalid: boolean): void => {
    if (!input) return;
    if (invalid) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', options.errorId);
    } else {
      clearInputError(input);
    }
  };

  const clear = (): void => {
    const errorEl = document.getElementById(options.errorId);
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
    clearInputError(document.getElementById(options.widthInputId));
    clearInputError(document.getElementById(options.heightInputId));
  };

  const show = (message: string): void => {
    const errorEl = document.getElementById(options.errorId);
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.classList.remove('hidden');
    }
    const widthInput = document.getElementById(options.widthInputId) as HTMLInputElement | null;
    const heightInput = document.getElementById(options.heightInputId) as HTMLInputElement | null;
    const wTrimmed = widthInput?.value.trim() ?? '';
    const hTrimmed = heightInput?.value.trim() ?? '';
    const wNum = wTrimmed ? Number(wTrimmed) : null;
    const hNum = hTrimmed ? Number(hTrimmed) : null;
    const bothEmpty = wNum === null && hNum === null;
    const wInvalid =
      bothEmpty || (wNum !== null && (!Number.isFinite(wNum) || wNum < options.minSize));
    const hInvalid =
      bothEmpty || (hNum !== null && (!Number.isFinite(hNum) || hNum < options.minSize));

    setInputError(widthInput, wInvalid);
    setInputError(heightInput, hInvalid);

    const firstInvalid = wInvalid ? widthInput : heightInput;
    if (firstInvalid && typeof firstInvalid.focus === 'function') {
      firstInvalid.focus();
    }
  };

  return { clear, show };
}
