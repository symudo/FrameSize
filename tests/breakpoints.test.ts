import { describe, expect, it } from 'vitest';
import {
  collectBreakpointsFromStyleSheets,
  getActiveDetectedBreakpoint,
  parseMediaQueryWidths,
  resolveEdgeAnchorBreakpoint,
  type StyleSheetLike,
} from '../src/shared/breakpoints';

describe('parseMediaQueryWidths', () => {
  it('extracts px, em, and rem widths from min-width, max-width, and width features', () => {
    expect(parseMediaQueryWidths('(min-width: 600px)')).toEqual([600]);
    expect(parseMediaQueryWidths('screen and (min-width: 40em) and (max-width: 64rem)')).toEqual([
      640, 1024,
    ]);
    expect(parseMediaQueryWidths('(min-width: 40.5em)', 20)).toEqual([810]);
    expect(parseMediaQueryWidths('(width: 768px)')).toEqual([768]);
  });

  it('extracts Media Queries Level 4 range expressions', () => {
    expect(parseMediaQueryWidths('(width >= 768px)')).toEqual([768]);
    expect(parseMediaQueryWidths('(768px <= width)')).toEqual([768]);
    expect(parseMediaQueryWidths('(640px <= width <= 1024px)')).toEqual([640, 1024]);
    expect(parseMediaQueryWidths('(40em < width < 80rem)', 16)).toEqual([640, 1280]);
    expect(parseMediaQueryWidths('(1200px >= width > 900px)')).toEqual([900, 1200]);
  });

  it('deduplicates, rounds to integers, sorts ascending, and ignores device-width or non-positive values', () => {
    expect(
      parseMediaQueryWidths(
        '(min-width: 900px), (max-width: 600.4px), (min-width: 37.5rem), (min-device-width: 480px), (min-width: 0px)'
      )
    ).toEqual([600, 900]);
  });
  it('ignores non-screen media types such as print and speech while keeping screen queries in lists', () => {
    expect(parseMediaQueryWidths('print and (min-width: 500px)')).toEqual([]);
    expect(parseMediaQueryWidths('only print and (min-width: 600px)')).toEqual([]);
    expect(parseMediaQueryWidths('speech and (min-width: 400px)')).toEqual([]);
    expect(
      parseMediaQueryWidths('print and (min-width: 500px), screen and (min-width: 768px)')
    ).toEqual([768]);
    expect(parseMediaQueryWidths('not print and (min-width: 640px)')).toEqual([640]);
  });
});

describe('collectBreakpointsFromStyleSheets', () => {
  it('ignores @container, @supports width conditions, and @media print sheets/rules', () => {
    const printSheet: StyleSheetLike = {
      media: { mediaText: 'print' },
      cssRules: [{ media: { mediaText: '(min-width: 550px)' } }],
    };

    const mainSheet: StyleSheetLike = {
      cssRules: [
        {
          // @container (min-width: 400px) — exposes conditionText, no media
          conditionText: '(min-width: 400px)',
          cssRules: [],
        },
        {
          // @supports (width: 100px) — exposes conditionText, no media
          conditionText: '(width: 100px)',
          cssRules: [
            {
              // Nested @media inside @supports SHOULD still be collected
              media: { mediaText: '(min-width: 48rem)' }, // 768px at browser initial 16px
              cssRules: [],
            },
          ],
        },
        {
          // @media print { @media (min-width: 500px) {} } — non-screen, skip completely
          media: { mediaText: 'print and (min-width: 500px)' },
          cssRules: [{ media: { mediaText: '(min-width: 520px)' } }],
        },
      ],
    };

    expect(collectBreakpointsFromStyleSheets([printSheet, mainSheet])).toEqual({
      widths: [768],
      skippedCrossOriginSheets: 0,
    });
  });

  it('traverses CSSMediaRule, CSSImportRule, CSSLayerBlockRule, and CSSSupportsRule recursively', () => {
    const importedSheet: StyleSheetLike = {
      cssRules: [
        {
          media: { mediaText: '(min-width: 48rem)' }, // 768px
          cssRules: [],
        },
      ],
    };

    // Circular import guard
    const cyclicSheet: StyleSheetLike = {
      cssRules: [],
    };
    (cyclicSheet as { cssRules: unknown[] }).cssRules.push({
      styleSheet: cyclicSheet,
    });

    const mainSheet: StyleSheetLike = {
      cssRules: [
        {
          media: { mediaText: '(min-width: 1200px)' },
          styleSheet: importedSheet,
        },
        {
          styleSheet: cyclicSheet,
        },
        {
          // CSSLayerBlockRule / CSSSupportsRule nesting
          conditionText: '(display: grid)',
          cssRules: [
            {
              cssRules: [
                {
                  media: { mediaText: '(max-width: 900px)' },
                  cssRules: [
                    {
                      media: { mediaText: '(width >= 600px)' },
                      cssRules: [],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const disabledSheet: StyleSheetLike = {
      disabled: true,
      cssRules: [{ media: { mediaText: '(min-width: 1999px)' } }],
    };

    const result = collectBreakpointsFromStyleSheets([mainSheet, disabledSheet], 16);
    expect(result).toEqual({
      widths: [600, 768, 900, 1200],
      skippedCrossOriginSheets: 0,
    });
  });

  it('catches SecurityError per cross-origin stylesheet without breaking readable sheets', () => {
    const makeSecurityError = () => {
      const err = new Error('Cannot access rules');
      err.name = 'SecurityError';
      return err;
    };

    const crossOriginSheet: StyleSheetLike = {
      get cssRules(): never {
        throw makeSecurityError();
      },
    };

    const crossOriginImportSheet: StyleSheetLike = {
      cssRules: [
        {
          styleSheet: {
            get cssRules(): never {
              throw makeSecurityError();
            },
          },
        },
      ],
    };

    const inlineSheet: StyleSheetLike = {
      cssRules: [
        { media: { mediaText: '(max-width: 900px)' } },
        { media: { mediaText: '(min-width: 600px)' } },
      ],
    };

    const result = collectBreakpointsFromStyleSheets([
      crossOriginSheet,
      inlineSheet,
      crossOriginImportSheet,
    ]);

    expect(result).toEqual({
      widths: [600, 900],
      skippedCrossOriginSheets: 2,
    });
  });

  it('does not count rule.cssRules exceptions as skipped cross-origin stylesheets and enforces scan bounds', () => {
    const makeSecurityError = () => {
      const err = new Error('Cannot access rule.cssRules');
      err.name = 'SecurityError';
      return err;
    };

    const sheetWithThrowingRule: StyleSheetLike = {
      cssRules: [
        {
          media: { mediaText: '(min-width: 640px)' },
          get cssRules(): never {
            throw makeSecurityError();
          },
        },
        { media: { mediaText: '(min-width: 768px)' } },
        { media: { mediaText: '(min-width: 1024px)' } },
      ],
    };

    expect(collectBreakpointsFromStyleSheets([sheetWithThrowingRule])).toEqual({
      widths: [640, 768, 1024],
      skippedCrossOriginSheets: 0,
    });

    // Enforces maxRules bound
    expect(collectBreakpointsFromStyleSheets([sheetWithThrowingRule], { maxRules: 2 })).toEqual({
      widths: [640, 768],
      skippedCrossOriginSheets: 0,
    });
  });
});

describe('active & anchor breakpoint helpers', () => {
  it('resolves active detected breakpoint and edge anchor', () => {
    const widths = [600, 900, 1200];

    expect(getActiveDetectedBreakpoint(500, widths)).toBeNull();
    expect(getActiveDetectedBreakpoint(600, widths)).toBe(600);
    expect(getActiveDetectedBreakpoint(899, widths)).toBe(600);
    expect(getActiveDetectedBreakpoint(900, widths)).toBe(900);
    expect(getActiveDetectedBreakpoint(1440, widths)).toBe(1200);

    expect(resolveEdgeAnchorBreakpoint(500, widths, null)).toBe(600);
    expect(resolveEdgeAnchorBreakpoint(750, widths, null)).toBe(600);
    expect(resolveEdgeAnchorBreakpoint(599, widths, 600)).toBe(600);
    expect(resolveEdgeAnchorBreakpoint(599, widths, 999)).toBe(600);
  });
});
