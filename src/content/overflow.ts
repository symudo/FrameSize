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
const FIXED_CB_CONTAIN_RE = /\b(paint|layout|strict|content)\b/i;
const FIXED_CB_WILL_CHANGE_RE = /\b(transform|filter|perspective|backdrop-filter)\b/i;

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
  anyInViewport?: boolean;
  firstScrollableMatch?: Element | null;
}

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function isRectIntersecting(rect: DOMRect, bounds: RectBounds | null): boolean {
  if (!bounds) {
    return true;
  }
  if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) {
    return false;
  }
  return (
    rect.bottom > bounds.top &&
    rect.top < bounds.bottom &&
    rect.right > bounds.left &&
    rect.left < bounds.right
  );
}

function intersectBounds(
  bounds: RectBounds | null,
  rect: DOMRect,
  clipX: boolean,
  clipY: boolean
): RectBounds | null {
  if (!bounds || (!clipX && !clipY)) {
    return bounds;
  }
  return {
    left: clipX ? Math.max(bounds.left, rect.left) : bounds.left,
    right: clipX ? Math.min(bounds.right, rect.right) : bounds.right,
    top: clipY ? Math.max(bounds.top, rect.top) : bounds.top,
    bottom: clipY ? Math.min(bounds.bottom, rect.bottom) : bounds.bottom,
  };
}

function scrollElementIntoView(el: Element, prefersReducedMotion: boolean): void {
  if (typeof el.scrollIntoView !== 'function') return;
  if (!prefersReducedMotion) {
    el.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    return;
  }
  try {
    el.scrollIntoView({
      behavior: 'instant' as ScrollBehavior,
      block: 'center',
      inline: 'nearest',
    });
  } catch {
    el.scrollIntoView({
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    });
  }
}

function isZeroOpacity(opacity: string | undefined): boolean {
  if (!opacity) return false;
  const parsed = Number.parseFloat(opacity);
  return !Number.isNaN(parsed) && parsed <= 0;
}

function isActiveCssValue(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && normalized !== 'none';
}

function createsFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  const extended = style as CSSStyleDeclaration & {
    backdropFilter?: string;
    webkitBackdropFilter?: string;
  };
  if (
    isActiveCssValue(style.transform) ||
    isActiveCssValue(style.filter) ||
    isActiveCssValue(style.perspective) ||
    isActiveCssValue(extended.backdropFilter) ||
    isActiveCssValue(extended.webkitBackdropFilter)
  ) {
    return true;
  }
  if (style.contain && FIXED_CB_CONTAIN_RE.test(style.contain)) {
    return true;
  }
  if (style.willChange && FIXED_CB_WILL_CHANGE_RE.test(style.willChange)) {
    return true;
  }
  return false;
}

function isPositioned(style: CSSStyleDeclaration): boolean {
  const pos = style.position;
  return Boolean(pos && pos !== 'static');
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
  const viewportWidth =
    typeof win.innerWidth === 'number' && win.innerWidth > 0
      ? win.innerWidth
      : (docEl?.clientWidth ?? 0);
  const viewportHeight =
    typeof win.innerHeight === 'number' && win.innerHeight > 0
      ? win.innerHeight
      : (docEl?.clientHeight ?? 0);
  const initialVisibleBounds: RectBounds | null =
    viewportWidth > 0 && viewportHeight > 0
      ? { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight }
      : null;
  const scrollLeft = win.scrollX || docEl?.scrollLeft || 0;
  const getStyle = win.getComputedStyle.bind(win);
  const docStyle = docEl ? getStyle(docEl) : null;
  const isRtl = docStyle?.direction === 'rtl';
  let anyInViewport = false;
  let firstScrollableMatch: Element | null = null;

  const walk = (
    el: Element,
    currentShadowRoot: ShadowRoot | null,
    clippedFlow: boolean,
    clippedAbs: boolean,
    clippedFixed: boolean,
    visibleFlow: RectBounds | null,
    visibleAbs: RectBounds | null,
    visibleFixed: RectBounds | null,
    inFixedContainingBlock: boolean,
    insideViewportFixed: boolean
  ): void => {
    if (el.id === TOOLTIP_HOST_ID) return;

    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (SKIP_OVERFLOW_TAGS.has(tag)) return;

    const isSvgElement = el.namespaceURI === SVG_NS;
    if (isSvgElement && tag !== 'SVG') return;

    const style = getStyle(el);
    if (style.display === 'none' || isZeroOpacity(style.opacity)) {
      return;
    }

    const isFixed = style.position === 'fixed';
    const isAbsolute = style.position === 'absolute';
    const isViewportFixed =
      insideViewportFixed || (isFixed && !inFixedContainingBlock && style.display !== 'contents');
    const isClippedByAncestor = isFixed
      ? clippedFixed
      : isAbsolute
        ? clippedAbs
        : clippedFlow;
    const currentVisibleBounds = isFixed
      ? visibleFixed
      : isAbsolute
        ? visibleAbs
        : visibleFlow;

    const overflowX = style.overflowX || style.overflow || 'visible';
    const overflowY = style.overflowY || style.overflow || 'visible';
    const clipsX = CLIPPING_OVERFLOW_VALUES.has(overflowX);
    const clipsY = CLIPPING_OVERFLOW_VALUES.has(overflowY);
    const isSelfHidden = style.visibility === 'hidden' || style.visibility === 'collapse';

    let measuredRect: DOMRect | null = null;
    if (!isClippedByAncestor && !isSelfHidden && style.display !== 'contents') {
      measuredRect = el.getBoundingClientRect();
      if (measuredRect.width > 0 || measuredRect.height > 0) {
        const left = isFixed ? measuredRect.left : measuredRect.left + scrollLeft;
        const right = isFixed ? measuredRect.right : measuredRect.right + scrollLeft;
        const overflows = isRtl ? left < -1 : right > clientWidth + 1;
        if (overflows) {
          elements.add(el);
          if (!anyInViewport && isRectIntersecting(measuredRect, currentVisibleBounds)) {
            anyInViewport = true;
          }
          if (!isViewportFixed && firstScrollableMatch === null) {
            firstScrollableMatch = el;
          }
          if (currentShadowRoot) {
            shadowRoots.add(currentShadowRoot);
          }
        }
      }
    }

    if (tag === 'SVG') {
      return;
    }

    // If `el` escaped an ancestor clip (e.g. unclipped fixed/absolute), its subtree
    // is no longer subject to the escaped ancestor clip(s).
    const effectiveClippedFlow = isClippedByAncestor ? clippedFlow : false;
    const effectiveClippedAbs = isClippedByAncestor ? clippedAbs : false;
    const effectiveClippedFixed = isClippedByAncestor ? clippedFixed : false;

    const nextClippedFlow = effectiveClippedFlow || clipsX;
    const fixedCB = createsFixedContainingBlock(style);
    const absCB = isPositioned(style) || fixedCB;
    const nextClippedAbs = effectiveClippedAbs || (nextClippedFlow && absCB);
    const nextClippedFixed = effectiveClippedFixed || (nextClippedFlow && fixedCB);

    if (nextClippedFlow && nextClippedAbs && nextClippedFixed) {
      return;
    }

    let nextVisibleFlow = currentVisibleBounds;
    if ((clipsX || clipsY) && style.display !== 'contents' && currentVisibleBounds) {
      const clipRect = measuredRect ?? el.getBoundingClientRect();
      nextVisibleFlow = intersectBounds(currentVisibleBounds, clipRect, clipsX, clipsY);
    }
    const nextVisibleAbs = absCB ? nextVisibleFlow : visibleAbs;
    const nextVisibleFixed = fixedCB ? nextVisibleFlow : visibleFixed;
    const nextInFixedContainingBlock = inFixedContainingBlock || fixedCB;

    const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    if (shadow && shadow.children) {
      for (const child of Array.from(shadow.children)) {
        walk(
          child,
          shadow,
          nextClippedFlow,
          nextClippedAbs,
          nextClippedFixed,
          nextVisibleFlow,
          nextVisibleAbs,
          nextVisibleFixed,
          nextInFixedContainingBlock,
          isViewportFixed
        );
      }
    }

    if (el.children) {
      for (const child of Array.from(el.children)) {
        walk(
          child,
          currentShadowRoot,
          nextClippedFlow,
          nextClippedAbs,
          nextClippedFixed,
          nextVisibleFlow,
          nextVisibleAbs,
          nextVisibleFixed,
          nextInFixedContainingBlock,
          isViewportFixed
        );
      }
    }
  };

  if (root.children) {
    for (const child of Array.from(root.children)) {
      walk(
        child,
        null,
        false,
        false,
        false,
        initialVisibleBounds,
        initialVisibleBounds,
        initialVisibleBounds,
        false,
        false
      );
    }
  }

  return { elements, shadowRoots, anyInViewport, firstScrollableMatch };
}

export interface OverflowHighlighter {
  isActive: () => boolean;
  getMatchCount: () => number;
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

function derefLive<T extends object>(refs: Set<WeakRef<T>>): Set<T> {
  const live = new Set<T>();
  for (const ref of refs) {
    const target = ref.deref();
    if (target !== undefined) {
      live.add(target);
    }
  }
  return live;
}

function toWeakRefs<T extends object>(items: Set<T>): Set<WeakRef<T>> {
  const refs = new Set<WeakRef<T>>();
  for (const item of items) {
    refs.add(new WeakRef(item));
  }
  return refs;
}

export function createOverflowHighlighter(
  options: OverflowHighlighterOptions = {}
): OverflowHighlighter {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const debounceMs = options.debounceMs ?? 120;

  let active = false;
  let matchCount = 0;
  let highlightedElementRefs = new Set<WeakRef<Element>>();
  let styledShadowRootRefs = new Set<WeakRef<ShadowRoot>>();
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
    for (const el of derefLive(highlightedElementRefs)) {
      el.removeAttribute(OVERFLOW_ATTR);
    }
    highlightedElementRefs.clear();

    removeStyleFromRoot(doc);
    for (const sr of derefLive(styledShadowRootRefs)) {
      removeStyleFromRoot(sr);
    }
    styledShadowRootRefs.clear();

    matchCount = 0;
    active = false;
  };

  const applyInternal = (allowScroll: boolean): boolean => {
    cancelScheduledSync();
    const wasActive = active;

    // Read phase: measure and collect all overflowing elements without mutating DOM
    const overflowPx = measureHorizontalOverflowPx(doc);
    if (overflowPx <= 0) {
      clear();
      return false;
    }

    const {
      elements: nextElements,
      shadowRoots: nextShadowRoots,
      anyInViewport,
      firstScrollableMatch,
    } = collectOverflowingElements(doc, win);
    if (nextElements.size === 0) {
      clear();
      return false;
    }

    const prevShadowRoots = derefLive(styledShadowRootRefs);
    const prevElements = derefLive(highlightedElementRefs);

    // Write phase: batch all DOM mutations after reads complete
    ensureStyleInRoot(doc);
    for (const sr of nextShadowRoots) {
      ensureStyleInRoot(sr);
    }
    for (const sr of prevShadowRoots) {
      if (!nextShadowRoots.has(sr)) {
        removeStyleFromRoot(sr);
      }
    }
    styledShadowRootRefs = toWeakRefs(nextShadowRoots);

    for (const prevEl of prevElements) {
      if (!nextElements.has(prevEl)) {
        prevEl.removeAttribute(OVERFLOW_ATTR);
      }
    }
    for (const nextEl of nextElements) {
      if (!prevElements.has(nextEl)) {
        nextEl.setAttribute(OVERFLOW_ATTR, 'true');
      }
    }
    highlightedElementRefs = toWeakRefs(nextElements);

    matchCount = nextElements.size;
    active = true;

    if (allowScroll && !wasActive && !anyInViewport && firstScrollableMatch) {
      const prefersReducedMotion =
        typeof win.matchMedia === 'function' &&
        Boolean(win.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
      scrollElementIntoView(firstScrollableMatch, prefersReducedMotion);
    }

    return true;
  };

  const apply = (): boolean => applyInternal(true);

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
        applyInternal(false);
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
    getMatchCount: () => matchCount,
    apply,
    clear,
    toggle,
    scheduleSync,
  };
}
