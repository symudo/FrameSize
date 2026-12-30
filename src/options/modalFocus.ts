export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface FocusableElementLike {
  hidden?: boolean;
  classList?: { contains(token: string): boolean };
  parentElement?: FocusableElementLike | null;
}

export function isElementVisible(el: FocusableElementLike): boolean {
  let current: FocusableElementLike | null | undefined = el;
  while (current) {
    if (current.hidden || current.classList?.contains('hidden')) {
      return false;
    }
    if (typeof window !== 'undefined' && typeof Element !== 'undefined' && current instanceof Element) {
      const style = window.getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    }
    current = current.parentElement;
  }
  return true;
}

export function getFocusableElements<T extends FocusableElementLike>(container: {
  querySelectorAll(selector: string): Iterable<T>;
}): T[] {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
}

/**
 * Computes the element to focus manually when handling Tab / Shift+Tab inside a modal.
 * Returns null when native browser tab navigation should proceed untouched.
 */
export function getTabTrapTarget<T>(
  focusables: readonly T[],
  activeElement: unknown,
  shiftKey: boolean
): T | null {
  if (focusables.length === 0) return null;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const currentIndex = focusables.indexOf(activeElement as T);

  if (currentIndex === -1) {
    return shiftKey ? last : first;
  }
  if (shiftKey && currentIndex === 0) {
    return last;
  }
  if (!shiftKey && currentIndex === focusables.length - 1) {
    return first;
  }
  return null;
}

export interface RestoreFocusOptions<T extends { isConnected: boolean }> {
  trigger: T | null;
  editedPresetId: string | null;
  findRowEditButton: (presetId: string) => T | null;
  fallback: T | null;
}

export function resolveRestoreFocusTarget<T extends { isConnected: boolean }>({
  trigger,
  editedPresetId,
  findRowEditButton,
  fallback,
}: RestoreFocusOptions<T>): T | null {
  if (trigger && trigger.isConnected) {
    return trigger;
  }
  if (editedPresetId) {
    const rowEditBtn = findRowEditButton(editedPresetId);
    if (rowEditBtn && rowEditBtn.isConnected) {
      return rowEditBtn;
    }
  }
  return fallback && fallback.isConnected ? fallback : null;
}
