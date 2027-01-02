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
  const scrollLeft = win.scrollX || docEl?.scrollLeft || 0;
  const getStyle = win.getComputedStyle.bind(win);
  const docStyle = docEl ? getStyle(docEl) : null;
  const isRtl = docStyle?.direction === 'rtl';

  const checkAndRecordOverflow = (
    el: Element,
    style: CSSStyleDeclaration,
    currentShadowRoot: ShadowRoot | null,
    isFixed: boolean,
    isClippedByAncestor: boolean,
    cachedRect?: DOMRect
  ): void => {
    if (
      isClippedByAncestor ||
      style.display === 'contents' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return;
    }

    const rect = cachedRect ?? el.getBoundingClientRect();
    if (!(rect.width > 0 || rect.height > 0)) {
      return;
    }

    const left = isFixed ? rect.left : rect.left + scrollLeft;
    const right = isFixed ? rect.right : rect.right + scrollLeft;
    const overflows = isRtl ? left < -1 : right > clientWidth + 1;
    if (overflows) {
      elements.add(el);
      if (currentShadowRoot) {
        shadowRoots.add(currentShadowRoot);
      }
    }
  };

  const walk = (
    el: Element,
    currentShadowRoot: ShadowRoot | null,
    clippedFlow: boolean,
    clippedAbs: boolean,
    clippedFixed: boolean
  ): void => {
    if (el.id === TOOLTIP_HOST_ID) return;

    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (SKIP_OVERFLOW_TAGS.has(tag)) return;

    const isSvgElement = el.namespaceURI === SVG_NS;
    if (isSvgElement && tag !== 'SVG') return;

    const isSvgRoot = tag === 'SVG';
    let shadow: ShadowRoot | null | undefined;
    let shadowChildren: HTMLCollection | undefined;
    let lightChildren: HTMLCollection | undefined;
    let isLeaf = isSvgRoot;

    if (!isSvgRoot) {
      shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      shadowChildren = shadow?.children;
      lightChildren = el.children;
      const hasShadowChildren = Boolean(shadowChildren && shadowChildren.length > 0);
      const hasLightChildren = Boolean(lightChildren && lightChildren.length > 0);
      isLeaf = !hasShadowChildren && !hasLightChildren;
    }

    // Only short-circuit leaves via rect when not inside a clipping flow container;
    // when clippedFlow is true, checking style first preserves zero rect reads for
    // clipped static/relative/sticky descendants (e.g. off-screen carousel/drawer items).
    let cachedRect: DOMRect | undefined;
    if (isLeaf && !clippedFlow) {
      const rect = el.getBoundingClientRect();
      if (!(rect.width > 0 || rect.height > 0)) {
        return;
      }

      const canOverflow = isRtl
        ? Math.min(rect.left, rect.left + scrollLeft) < -1
        : Math.max(rect.right, rect.right + scrollLeft) > clientWidth + 1;
      if (!canOverflow) {
        return;
      }
      cachedRect = rect;
    }

    const style = getStyle(el);
    if (style.display === 'none' || isZeroOpacity(style.opacity)) {
      return;
    }

    const isFixed = style.position === 'fixed';
    const isAbsolute = style.position === 'absolute';
    const isClippedByAncestor = isFixed
      ? clippedFixed
      : isAbsolute
        ? clippedAbs
        : clippedFlow;

    checkAndRecordOverflow(el, style, currentShadowRoot, isFixed, isClippedByAncestor, cachedRect);

    if (isLeaf) {
      return;
    }

    const overflowX = style.overflowX || style.overflow || 'visible';
    const clipsChildren = CLIPPING_OVERFLOW_VALUES.has(overflowX);

    // If `el` escaped an ancestor clip (e.g. unclipped fixed/absolute), its subtree
    // is no longer subject to the escaped ancestor clip(s).
    const effectiveClippedFlow = isClippedByAncestor ? clippedFlow : false;
    const effectiveClippedAbs = isClippedByAncestor ? clippedAbs : false;
    const effectiveClippedFixed = isClippedByAncestor ? clippedFixed : false;

    const nextClippedFlow = effectiveClippedFlow || clipsChildren;
    let nextClippedAbs = effectiveClippedAbs;
    let nextClippedFixed = effectiveClippedFixed;

    if (nextClippedFlow) {
      if (!nextClippedAbs && isPositioned(style)) {
        nextClippedAbs = true;
      }
      if ((!nextClippedFixed || !nextClippedAbs) && createsFixedContainingBlock(style)) {
        nextClippedFixed = true;
        nextClippedAbs = true;
      }
    }

    if (nextClippedFlow && nextClippedAbs && nextClippedFixed) {
      return;
    }

    if (shadow && shadowChildren) {
      for (let i = 0; i < shadowChildren.length; i += 1) {
        walk(shadowChildren[i], shadow, nextClippedFlow, nextClippedAbs, nextClippedFixed);
      }
    }

    if (lightChildren) {
      for (let i = 0; i < lightChildren.length; i += 1) {
        walk(lightChildren[i], currentShadowRoot, nextClippedFlow, nextClippedAbs, nextClippedFixed);
      }
    }
  };

  const rootChildren = root.children;
  if (rootChildren) {
    for (let i = 0; i < rootChildren.length; i += 1) {
      walk(rootChildren[i], null, false, false, false);
    }
  }

  return { elements, shadowRoots };
}

export interface OverflowHighlighter {
  isActive: () => boolean;
  apply: () => boolean;
  clear: () => void;
  toggle: () => boolean;
  scheduleSync: (overflowPx?: number) => void;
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

  const scheduleSync = (measuredOverflowPx?: number): void => {
    if (!active) return;
    const overflowPx =
      typeof measuredOverflowPx === 'number' && Number.isFinite(measuredOverflowPx)
        ? measuredOverflowPx
        : measureHorizontalOverflowPx(doc);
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
