import { describe, expect, it } from 'vitest';
import {
  computeAutoZoomForViewport,
  computeFrameOverhead,
  computeTargetWindowSize,
  computeWindowPosition,
  getBreakpointBadge,
  isValidWorkArea,
  normalizeShortcutFromEvent,
  resolveDisplayWorkAreaForWindow,
} from '../src/shared/geometry';

describe('geometry', () => {
  it('computes frame overhead accurately at 100% and zoomed levels', () => {
    expect(computeFrameOverhead(1296, 808, 1280, 720, 1)).toEqual({ dx: 16, dy: 88 });
    expect(computeFrameOverhead(1296, 808, 1024, 576, 1.25)).toEqual({ dx: 16, dy: 88 });
    expect(computeFrameOverhead(800, 600, 900, 700, 1)).toEqual({ dx: 0, dy: 0 });
  });

  it('computes target window size for viewport vs window targets and auto sides', () => {
    const cur = { width: 1200, height: 800 };
    const overhead = { dx: 16, dy: 88 };

    expect(computeTargetWindowSize(1024, 768, 'viewport', cur, overhead)).toEqual({
      width: 1040,
      height: 856,
    });
    expect(computeTargetWindowSize(1024, 768, 'window', cur, overhead)).toEqual({
      width: 1024,
      height: 768,
    });
    expect(computeTargetWindowSize(390, null, 'viewport', cur, overhead)).toEqual({
      width: 406,
      height: 800,
    });
    expect(computeTargetWindowSize(100, 120, 'window', cur, overhead)).toEqual({
      width: 200,
      height: 200,
    });
    expect(computeTargetWindowSize(800, 600, 'viewport', cur, overhead, 1.25)).toEqual({
      width: 1016,
      height: 838,
    });
    expect(computeTargetWindowSize(800, 600, 'window', cur, overhead, 1.25)).toEqual({
      width: 800,
      height: 600,
    });
  });

  it('computes window alignment including multi-monitor negative offsets', () => {
    const leftMonitor = { availLeft: -1920, availTop: 0, availWidth: 1920, availHeight: 1040 };

    expect(computeWindowPosition('keep', 1000, 700, leftMonitor)).toBeNull();
    expect(computeWindowPosition('center', 1000, 700, leftMonitor)).toEqual({
      left: -1460,
      top: 170,
    });
    expect(computeWindowPosition('top-right', 1000, 700, leftMonitor)).toEqual({
      left: -1000,
      top: 0,
    });
    expect(computeWindowPosition('bottom-left', 1000, 700, leftMonitor)).toEqual({
      left: -1920,
      top: 340,
    });
    expect(computeWindowPosition('custom', 1000, 700, leftMonitor, { left: 120, top: 80 })).toEqual({
      left: 120,
      top: 80,
    });
    // 无效或过小的工作区（如伪装/未初始化的 0×0）返回 null 而非错误归零到 (0,0)
    expect(
      computeWindowPosition('center', 1000, 700, { availLeft: 0, availTop: 0, availWidth: 0, availHeight: 0 })
    ).toBeNull();
  });

  it('resolves exact monitor workArea from chrome.system.display info across multiple screens', () => {
    const displays = [
      {
        isPrimary: true,
        isEnabled: true,
        bounds: { left: 0, top: 0, width: 1707, height: 1067 },
        workArea: { left: 0, top: 0, width: 1707, height: 1020 },
        displayZoomFactor: 1.5,
      },
      {
        isPrimary: false,
        isEnabled: true,
        bounds: { left: 1707, top: 0, width: 2560, height: 1440 },
        workArea: { left: 1707, top: 0, width: 2560, height: 1392 },
        displayZoomFactor: 1,
      },
    ];

    // 窗口在副屏上
    const onSecond = resolveDisplayWorkAreaForWindow(displays, {
      left: 2000,
      top: 100,
      width: 1200,
      height: 800,
    });
    expect(onSecond).toEqual({
      availLeft: 1707,
      availTop: 0,
      availWidth: 2560,
      availHeight: 1392,
      systemDpr: 1,
    });

    // 窗口跨屏但大部分在主屏
    const mostlyPrimary = resolveDisplayWorkAreaForWindow(displays, {
      left: 1000,
      top: 50,
      width: 900,
      height: 700,
    });
    expect(mostlyPrimary?.availWidth).toBe(1707);
    expect(isValidWorkArea(mostlyPrimary ?? undefined)).toBe(true);
  });

  it('normalizes keyboard shortcuts safely and ignores bare typing keys', () => {
    expect(
      normalizeShortcutFromEvent({
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        key: 'a',
        code: 'KeyA',
      })
    ).toBeNull();

    expect(
      normalizeShortcutFromEvent({
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        key: 'A',
        code: 'KeyA',
      })
    ).toBeNull();

    expect(
      normalizeShortcutFromEvent({
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: false,
        key: '¡',
        code: 'Digit1',
      })
    ).toBe('Alt+1');

    expect(
      normalizeShortcutFromEvent({
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        key: 'K',
        code: 'KeyK',
      })
    ).toBe('Ctrl+Shift+K');
  });

  it('computes auto-zoom fit for oversized viewports on high-DPI screens', () => {
    const laptop150 = { availLeft: 0, availTop: 0, availWidth: 1707, availHeight: 1020 };
    const overhead = { dx: 16, dy: 88 };

    const fitZoom = computeAutoZoomForViewport(1920, 1080, laptop150, overhead);
    expect(fitZoom).toBe(0.86);

    const targetWin = computeTargetWindowSize(
      1920,
      1080,
      'viewport',
      { width: 1200, height: 800 },
      overhead,
      fitZoom!
    );
    expect(targetWin.width).toBeLessThanOrEqual(laptop150.availWidth);
    expect(targetWin.height).toBeLessThanOrEqual(laptop150.availHeight);

    expect(computeAutoZoomForViewport(1280, 720, laptop150, overhead)).toBeNull();
  });

  it('resolves Tailwind and Bootstrap responsive breakpoints accurately', () => {
    expect(getBreakpointBadge(375, 'tailwind')).toBe('xs');
    expect(getBreakpointBadge(640, 'tailwind')).toBe('sm');
    expect(getBreakpointBadge(768, 'tailwind')).toBe('md');
    expect(getBreakpointBadge(1024, 'tailwind')).toBe('lg');
    expect(getBreakpointBadge(1280, 'tailwind')).toBe('xl');
    expect(getBreakpointBadge(1536, 'tailwind')).toBe('2xl');

    expect(getBreakpointBadge(575, 'bootstrap')).toBe('xs');
    expect(getBreakpointBadge(576, 'bootstrap')).toBe('sm');
    expect(getBreakpointBadge(992, 'bootstrap')).toBe('lg');
    expect(getBreakpointBadge(1400, 'bootstrap')).toBe('xxl');

    expect(getBreakpointBadge(1280, 'off')).toBeNull();
    expect(getBreakpointBadge(null, 'tailwind')).toBeNull();
  });

  it('resolves auto breakpoint mode from detected page widths and falls back cleanly when none exist', () => {
    expect(getBreakpointBadge(768, 'auto', [600, 768, 1024])).toBe('768px');
    expect(getBreakpointBadge(900, 'auto', [600, 768, 1024])).toBe('768px');
    expect(getBreakpointBadge(500, 'auto', [600, 768, 1024])).toBe('<600px');

    // Fallback to static Tailwind badge when no page breakpoints are detected
    expect(getBreakpointBadge(1024, 'auto', [])).toBe('lg');
    expect(getBreakpointBadge(1024, 'auto')).toBe('lg');
  });
});
