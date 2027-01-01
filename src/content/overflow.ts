export const TOOLTIP_HOST_ID = 'framesize-tooltip-host';
export const OVERFLOW_STYLE_ID = 'framesize-overflow-highlight-style';
export const OVERFLOW_ATTR = 'data-framesize-overflow';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SKIP_OVERFLOW_TAGS = new Set([
  'HTML',
  'HEAD',
  'BODY',
  'SCRIPT',
  'STYLE',
  'LINK',
  'META',
  'TITLE',
  'NOSCRIPT',
  'TEMPLATE',
]);

const CLIPPING_OVERFLOW_VALUES = new Set(['hidden', 'clip', 'scroll', 'auto']);

const HIGHLIGHT_STYLE_CSS = `
  [${OVERFLOW_ATTR}="true"] {
    outline: 2px solid #ef4444 !important;
    outline-offset: -2px !important;
    box-shadow: inset 0 0 0 2px rgba(239, 68, 68, 0.35) !important;
  }
`;

export function measureHorizontalOverflowPx(doc: Document = document): number {
  const docEl = doc.documentElement;
  if (!docEl) return 0;
  const delta = Math.max(0, Math.round(docEl.scrollWidth - docEl.clientWidth));
  return delta <= 1 ? 0 : delta;
}

export interface OverflowScanResult {
  elements: Set<Element>;
  shadowRoots: Set<ShadowRoot>;
}

function isZeroOpacity(opacity: string | undefined): boolean {
  if (!opacity) return false;
  const parsed = Number.parseFloat(opacity);
  return !Number.isNaN(parsed) && parsed <= 0;
}

export function collectOverflowingElements(
  doc: Document = document,
  win: Window = window
): OverflowScanResult {
  const elements = new Set<Element>();
  const shadowRoots = new Set<ShadowRoot>();

  const docEl = doc.documentElement;
  const root = doc.body ?? docEl;
  if (!root) {
    return { elements, shadowRoots };
  }

  const clientWidth = docEl?.clientWidth ?? win.innerWidth;
  const scrollLeft = win.scrollX || docEl?.scrollLeft || 0;
  const getStyle = win.getComputedStyle.bind(win);

  const walk = (el: Element, currentShadowRoot: ShadowRoot | null): void => {
    if (el.id === TOOLTIP_HOST_ID) return;

    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (SKIP_OVERFLOW_TAGS.has(tag)) return;

    const isSvgElement = el.namespaceURI === SVG_NS;
    if (isSvgElement && tag !== 'SVG') return;

    const style = getStyle(el);
    if (style.display === 'none' || isZeroOpacity(style.opacity)) {
      return;
    }

    const overflowX = style.overflowX || style.overflow || 'visible';
    const clipsChildren = CLIPPING_OVERFLOW_VALUES.has(overflowX);
    const isSelfHidden = style.visibility === 'hidden' || style.visibility === 'collapse';

    if (!isSelfHidden && style.display !== 'contents') {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        const isFixed = style.position === 'fixed';
        const left = isFixed ? rect.left : rect.left + scrollLeft;
        const right = isFixed ? rect.right : rect.right + scrollLeft;
        if (right > clientWidth + 1 || left < -1) {
          elements.add(el);
          if (currentShadowRoot) {
            shadowRoots.add(currentShadowRoot);
          }
        }
      }
    }

    if (tag === 'SVG' || clipsChildren) {
      return;
    }

    const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (shadow && shadow.children) {
      for (const child of Array.from(shadow.children)) {
        walk(child, shadow);
      }
    }

    if (el.children) {
      for (const child of Array.from(el.children)) {
        walk(child, currentShadowRoot);
      }
    }
  };

  if (root.children) {
    for (const child of Array.from(root.children)) {
      walk(child, null);
    }
  }

  return { elements, shadowRoots };
}

export interface OverflowHighlighter {
  isActive: () => boolean;
  apply: () => boolean;
  clear: () => void;
  toggle: () => boolean;
  scheduleSync: () => void;
}

export interface OverflowHighlighterOptions {
  doc?: Document;
  win?: Window;
  debounceMs?: number;
}

export function createOverflowHighlighter(
  options: OverflowHighlighterOptions = {}
): OverflowHighlighter {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const debounceMs = options.debounceMs ?? 120;

  let active = false;
  let highlightedElements = new Set<Element>();
  let styledShadowRoots = new Set<ShadowRoot>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let rafId: number | null = null;

  const cancelScheduledSync = (): void => {
    if (debounceTimer !== null) {
      win.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (rafId !== null && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const ensureStyleInRoot = (target: Document | ShadowRoot): void => {
    if (target === doc) {
      if (doc.getElementById(OVERFLOW_STYLE_ID)) return;
      const style = doc.createElement('style');
      style.id = OVERFLOW_STYLE_ID;
      style.textContent = HIGHLIGHT_STYLE_CSS;
      (doc.head ?? doc.documentElement)?.appendChild(style);
      return;
    }
    const sr = target as ShadowRoot;
    if (sr.getElementById?.(OVERFLOW_STYLE_ID) || sr.querySelector?.(`#${OVERFLOW_STYLE_ID}`)) {
      return;
    }
    const style = doc.createElement('style');
    style.id = OVERFLOW_STYLE_ID;
    style.textContent = HIGHLIGHT_STYLE_CSS;
    sr.appendChild(style);
  };

  const removeStyleFromRoot = (target: Document | ShadowRoot): void => {
    if (target === doc) {
      doc.getElementById(OVERFLOW_STYLE_ID)?.remove();
      return;
    }
    const sr = target as ShadowRoot;
    const existing =
      sr.getElementById?.(OVERFLOW_STYLE_ID) ?? sr.querySelector?.(`#${OVERFLOW_STYLE_ID}`);
    existing?.remove();
  };

  const clear = (): void => {
    cancelScheduledSync();
    for (const el of highlightedElements) {
      el.removeAttribute(OVERFLOW_ATTR);
    }
    highlightedElements.clear();

    removeStyleFromRoot(doc);
    for (const sr of styledShadowRoots) {
      removeStyleFromRoot(sr);
    }
    styledShadowRoots.clear();

    active = false;
  };

  const apply = (): boolean => {
    cancelScheduledSync();

    // Read phase: measure and collect all overflowing elements without mutating DOM
    const overflowPx = measureHorizontalOverflowPx(doc);
    if (overflowPx <= 0) {
      clear();
      return false;
    }

    const { elements: nextElements, shadowRoots: nextShadowRoots } =
      collectOverflowingElements(doc, win);

    // Write phase: batch all DOM mutations after reads complete
    ensureStyleInRoot(doc);
    for (const sr of nextShadowRoots) {
      ensureStyleInRoot(sr);
    }
    for (const sr of styledShadowRoots) {
      if (!nextShadowRoots.has(sr)) {
        removeStyleFromRoot(sr);
      }
    }
    styledShadowRoots = nextShadowRoots;

    for (const prevEl of highlightedElements) {
      if (!nextElements.has(prevEl)) {
        prevEl.removeAttribute(OVERFLOW_ATTR);
      }
    }
    for (const nextEl of nextElements) {
      if (!highlightedElements.has(nextEl)) {
        nextEl.setAttribute(OVERFLOW_ATTR, 'true');
      }
    }
    highlightedElements = nextElements;

    active = true;
    return true;
  };

  const toggle = (): boolean => {
    if (active) {
      clear();
      return false;
    }
    return apply();
  };

  const scheduleSync = (): void => {
    if (!active) return;
    const overflowPx = measureHorizontalOverflowPx(doc);
    if (overflowPx <= 0) {
      clear();
      return;
    }
    cancelScheduledSync();
    debounceTimer = win.setTimeout(() => {
      debounceTimer = null;
      const runApply = () => {
        rafId = null;
        if (!active) return;
        apply();
      };
      if (typeof win.requestAnimationFrame === 'function') {
        rafId = win.requestAnimationFrame(runApply);
      } else {
        runApply();
      }
    }, debounceMs);
  };

  return {
    isActive: () => active,
    apply,
    clear,
    toggle,
    scheduleSync,
  };
}
