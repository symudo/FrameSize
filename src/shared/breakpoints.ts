import type { PageBreakpoints } from './types';

export interface MediaListLike {
  mediaText?: string;
}

export interface StyleRuleLike {
  readonly cssText?: string;
  readonly media?: MediaListLike | null;
  readonly conditionText?: string;
  readonly styleSheet?: StyleSheetLike | null;
  readonly cssRules?: ArrayLike<StyleRuleLike> | null;
}

export interface StyleSheetLike {
  readonly disabled?: boolean;
  readonly media?: MediaListLike | null;
  readonly cssRules?: ArrayLike<StyleRuleLike> | null;
}

export const INITIAL_MEDIA_FONT_SIZE = 16;
export const DEFAULT_MAX_STYLESHEETS = 100;
export const DEFAULT_MAX_RULES = 10000;
export const DEFAULT_MAX_DEPTH = 16;

export interface CollectBreakpointsOptions {
  initialFontSize?: number;
  maxSheets?: number;
  maxRules?: number;
  maxDepth?: number;
}

const CLASSIC_WIDTH_RE =
  /(?<![a-zA-Z0-9-])(?:min-|max-)?width\s*:\s*(-?\d*\.?\d+)\s*(px|em|rem)\b/gi;

const RANGE_WIDTH_RIGHT_RE =
  /(?<![a-zA-Z0-9-])width(?![a-zA-Z0-9-])\s*(?:<=|>=|<|>|=)\s*(-?\d*\.?\d+)\s*(px|em|rem)\b/gi;

const RANGE_WIDTH_LEFT_RE =
  /(-?\d*\.?\d+)\s*(px|em|rem)\s*(?:<=|>=|<|>|=)\s*width(?![a-zA-Z0-9-])/gi;

const MEDIA_TYPE_PREFIX_RE = /^\s*(?:only\s+)?([a-z-]+)(?=\s|$)/i;

function isScreenMediaQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('(')) return true;

  const match = MEDIA_TYPE_PREFIX_RE.exec(trimmed);
  if (!match) return true;

  const keyword = match[1].toLowerCase();
  if (keyword === 'not') {
    return true;
  }
  return keyword === 'all' || keyword === 'screen';
}

function hasAnyScreenMedia(mediaText: string): boolean {
  const queries = mediaText.split(',');
  return queries.some((q) => isScreenMediaQuery(q));
}

function toPixelInt(rawValue: string, rawUnit: string, initialFontSize: number): number | null {
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num <= 0) return null;

  const unit = rawUnit.toLowerCase();
  const safeBase =
    Number.isFinite(initialFontSize) && initialFontSize > 0
      ? initialFontSize
      : INITIAL_MEDIA_FONT_SIZE;
  const px = unit === 'px' ? num : num * safeBase;
  const rounded = Math.round(px);
  return Number.isFinite(rounded) && rounded > 0 ? rounded : null;
}

/**
 * Extract unique positive integer CSS pixel width thresholds from a media query string.
 * Supports `min-width`, `max-width`, `width`, and Media Queries Level 4 range expressions
 * (e.g. `width >= 768px`, `40em <= width <= 80em`) in `px`, `em`, and `rem`.
 *
 * Per the CSS Media Queries specification, `em` and `rem` are evaluated against the browser's
 * initial font size (16px by default), NOT `html { font-size }`. Non-screen media queries
 * such as `print` or `speech` are ignored.
 */
export function parseMediaQueryWidths(
  mediaText: string,
  initialFontSize = INITIAL_MEDIA_FONT_SIZE
): number[] {
  if (!mediaText || typeof mediaText !== 'string') return [];

  const widths = new Set<number>();
  const patterns = [CLASSIC_WIDTH_RE, RANGE_WIDTH_RIGHT_RE, RANGE_WIDTH_LEFT_RE];

  for (const query of mediaText.split(',')) {
    if (!isScreenMediaQuery(query)) continue;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(query)) !== null) {
        const px = toPixelInt(match[1], match[2], initialFontSize);
        if (px !== null) {
          widths.add(px);
        }
      }
    }
  }

  return Array.from(widths).sort((a, b) => a - b);
}

function isSecurityError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'SecurityError';
}

function collectWidthsFromMediaText(
  mediaText: string | undefined,
  initialFontSize: number,
  target: Set<number>
): void {
  if (!mediaText) return;
  for (const w of parseMediaQueryWidths(mediaText, initialFontSize)) {
    target.add(w);
  }
}

/**
 * Synchronously scan `document.styleSheets` (or a mock array-like list) for CSS viewport width
 * breakpoints with bounded traversal limits. Recursively traverses `CSSMediaRule`,
 * `CSSImportRule`, `CSSLayerBlockRule`, `CSSSupportsRule`, and other grouping rules exposing
 * `cssRules`, while ignoring `@container`/`@supports` conditions and non-screen media types
 * (`print`, `speech`, etc.), and catching cross-origin `SecurityError` per stylesheet.
 */
export function collectBreakpointsFromStyleSheets(
  styleSheets: ArrayLike<StyleSheetLike> | null | undefined,
  optionsOrFontSize: number | CollectBreakpointsOptions = INITIAL_MEDIA_FONT_SIZE
): PageBreakpoints {
  if (!styleSheets || styleSheets.length === 0) {
    return { widths: [], skippedCrossOriginSheets: 0 };
  }

  const opts: CollectBreakpointsOptions =
    typeof optionsOrFontSize === 'number'
      ? { initialFontSize: optionsOrFontSize }
      : optionsOrFontSize;
  const initialFontSize = opts.initialFontSize ?? INITIAL_MEDIA_FONT_SIZE;
  const maxSheets = opts.maxSheets ?? DEFAULT_MAX_STYLESHEETS;
  const maxRules = opts.maxRules ?? DEFAULT_MAX_RULES;
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;

  const widths = new Set<number>();
  const visitedSheets = new Set<StyleSheetLike>();
  let skippedCrossOriginSheets = 0;
  let visitedRules = 0;

  const visitRules = (rules: ArrayLike<StyleRuleLike> | null | undefined, depth: number): void => {
    if (!rules || depth > maxDepth || visitedRules >= maxRules) return;
    for (let i = 0; i < rules.length; i++) {
      if (visitedRules >= maxRules) return;
      visitedRules += 1;

      const rule = rules[i];
      if (!rule) continue;

      let mediaText: string | undefined;
      try {
        mediaText = rule.media?.mediaText;
      } catch {
        mediaText = undefined;
      }

      if (mediaText) {
        if (!hasAnyScreenMedia(mediaText)) {
          continue;
        }
        collectWidthsFromMediaText(mediaText, initialFontSize, widths);
      }

      if (rule.styleSheet) {
        visitSheet(rule.styleSheet, depth + 1);
      }

      let nestedRules: ArrayLike<StyleRuleLike> | null | undefined;
      try {
        nestedRules = rule.cssRules;
      } catch {
        // Accessing rule.cssRules is not a cross-origin stylesheet failure; skip safely
        continue;
      }

      if (nestedRules && nestedRules.length > 0) {
        visitRules(nestedRules, depth + 1);
      }
    }
  };

  const visitSheet = (sheet: StyleSheetLike | null | undefined, depth: number): void => {
    if (
      !sheet ||
      visitedSheets.has(sheet) ||
      visitedSheets.size >= maxSheets ||
      visitedRules >= maxRules ||
      depth > maxDepth ||
      sheet.disabled
    ) {
      return;
    }
    visitedSheets.add(sheet);

    try {
      const sheetMediaText = sheet.media?.mediaText;
      if (sheetMediaText) {
        if (!hasAnyScreenMedia(sheetMediaText)) {
          return;
        }
        collectWidthsFromMediaText(sheetMediaText, initialFontSize, widths);
      }
    } catch {
      // Ignore unreadable mediaText
    }

    let rules: ArrayLike<StyleRuleLike> | null | undefined;
    try {
      rules = sheet.cssRules;
    } catch (err) {
      if (isSecurityError(err)) {
        skippedCrossOriginSheets += 1;
      }
      return;
    }

    visitRules(rules, depth);
  };

  for (let i = 0; i < styleSheets.length; i++) {
    if (visitedSheets.size >= maxSheets || visitedRules >= maxRules) break;
    visitSheet(styleSheets[i], 0);
  }

  return {
    widths: Array.from(widths).sort((a, b) => a - b),
    skippedCrossOriginSheets,
  };
}

/**
 * Returns the largest detected breakpoint width <= viewportWidth (mobile-first active range),
 * or null if viewportWidth is smaller than all detected widths or no widths exist.
 */
export function getActiveDetectedBreakpoint(
  viewportWidth: number | null,
  widths: readonly number[] | undefined
): number | null {
  if (
    viewportWidth === null ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0 ||
    !widths ||
    widths.length === 0
  ) {
    return null;
  }

  let active: number | null = null;
  for (const w of widths) {
    if (w <= viewportWidth) {
      active = w;
    } else {
      break;
    }
  }
  return active;
}

/**
 * Resolves the breakpoint anchor width used by the popup's `-1px` and `+1px` edge buttons.
 */
export function resolveEdgeAnchorBreakpoint(
  viewportWidth: number | null,
  widths: readonly number[] | undefined,
  selectedWidth: number | null
): number | null {
  if (!widths || widths.length === 0) return null;
  if (selectedWidth !== null && widths.includes(selectedWidth)) {
    return selectedWidth;
  }
  return getActiveDetectedBreakpoint(viewportWidth, widths) ?? widths[0];
}
