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

const CLASSIC_WIDTH_RE =
  /(?<![a-zA-Z0-9-])(?:min-|max-)?width\s*:\s*(-?\d*\.?\d+)\s*(px|em|rem)\b/gi;

const RANGE_WIDTH_RIGHT_RE =
  /(?<![a-zA-Z0-9-])width(?![a-zA-Z0-9-])\s*(?:<=|>=|<|>|=)\s*(-?\d*\.?\d+)\s*(px|em|rem)\b/gi;

const RANGE_WIDTH_LEFT_RE =
  /(-?\d*\.?\d+)\s*(px|em|rem)\s*(?:<=|>=|<|>|=)\s*width(?![a-zA-Z0-9-])/gi;

function toPixelInt(rawValue: string, rawUnit: string, rootFontSize: number): number | null {
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num <= 0) return null;

  const unit = rawUnit.toLowerCase();
  const safeRoot = Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : 16;
  const px = unit === 'px' ? num : num * safeRoot;
  const rounded = Math.round(px);
  return Number.isFinite(rounded) && rounded > 0 ? rounded : null;
}

/**
 * Extract unique positive integer CSS pixel width thresholds from a media query string.
 * Supports `min-width`, `max-width`, `width`, and Media Queries Level 4 range expressions
 * (e.g. `width >= 768px`, `40em <= width <= 80em`) in `px`, `em`, and `rem`.
 */
export function parseMediaQueryWidths(mediaText: string, rootFontSize = 16): number[] {
  if (!mediaText || typeof mediaText !== 'string') return [];

  const widths = new Set<number>();
  const patterns = [CLASSIC_WIDTH_RE, RANGE_WIDTH_RIGHT_RE, RANGE_WIDTH_LEFT_RE];

  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(mediaText)) !== null) {
      const px = toPixelInt(match[1], match[2], rootFontSize);
      if (px !== null) {
        widths.add(px);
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
  rootFontSize: number,
  target: Set<number>
): void {
  if (!mediaText) return;
  for (const w of parseMediaQueryWidths(mediaText, rootFontSize)) {
    target.add(w);
  }
}

/**
 * Synchronously scan `document.styleSheets` (or a mock array-like list) for CSS width breakpoints.
 * Recursively traverses `CSSMediaRule`, `CSSImportRule`, `CSSLayerBlockRule`, `CSSSupportsRule`,
 * and any other grouping rules exposing `cssRules`, while catching cross-origin `SecurityError`
 * per stylesheet without failing readable sheets.
 */
export function collectBreakpointsFromStyleSheets(
  styleSheets: ArrayLike<StyleSheetLike> | null | undefined,
  rootFontSize = 16
): PageBreakpoints {
  if (!styleSheets || styleSheets.length === 0) {
    return { widths: [], skippedCrossOriginSheets: 0 };
  }

  const widths = new Set<number>();
  const visitedSheets = new Set<StyleSheetLike>();
  let skippedCrossOriginSheets = 0;

  const visitRules = (rules: ArrayLike<StyleRuleLike> | null | undefined): void => {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (!rule) continue;

      if (rule.media?.mediaText) {
        collectWidthsFromMediaText(rule.media.mediaText, rootFontSize, widths);
      } else if (typeof rule.conditionText === 'string' && /width/i.test(rule.conditionText)) {
        collectWidthsFromMediaText(rule.conditionText, rootFontSize, widths);
      }

      if (rule.styleSheet) {
        visitSheet(rule.styleSheet);
      }

      let nestedRules: ArrayLike<StyleRuleLike> | null | undefined;
      try {
        nestedRules = rule.cssRules;
      } catch (err) {
        if (isSecurityError(err)) {
          skippedCrossOriginSheets += 1;
        }
        continue;
      }

      if (nestedRules && nestedRules.length > 0) {
        visitRules(nestedRules);
      }
    }
  };

  const visitSheet = (sheet: StyleSheetLike | null | undefined): void => {
    if (!sheet || visitedSheets.has(sheet) || sheet.disabled) return;
    visitedSheets.add(sheet);

    try {
      if (sheet.media?.mediaText) {
        collectWidthsFromMediaText(sheet.media.mediaText, rootFontSize, widths);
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

    visitRules(rules);
  };

  for (let i = 0; i < styleSheets.length; i++) {
    visitSheet(styleSheets[i]);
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
