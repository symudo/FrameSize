import { ext, getSessionStorage } from '../shared/ext';
import { isValidWorkArea, resolveDisplayWorkAreaForWindow } from '../shared/geometry';
import type { FrameOverhead, ScreenWorkArea, SystemDisplayLike } from '../shared/types';
import { SESSION_SCREEN_KEY } from './session';

export async function getSystemDisplayWorkArea(
  win: chrome.windows.Window
): Promise<ScreenWorkArea | null> {
  const sysDisplay = (
    ext as unknown as {
      system?: { display?: { getInfo: () => Promise<SystemDisplayLike[]> } };
    }
  ).system?.display;
  if (!sysDisplay?.getInfo) {
    return null;
  }
  try {
    const displays = await sysDisplay.getInfo();
    if (!Array.isArray(displays) || displays.length === 0) return null;
    return resolveDisplayWorkAreaForWindow(displays, win);
  } catch {
    return null;
  }
}

export async function getCachedScreen(): Promise<ScreenWorkArea | undefined> {
  try {
    const store = await getSessionStorage().get(SESSION_SCREEN_KEY);
    const val = store[SESSION_SCREEN_KEY] as ScreenWorkArea | undefined;
    return isValidWorkArea(val) ? val : undefined;
  } catch {
    return undefined;
  }
}

export async function setCachedScreen(screen?: ScreenWorkArea): Promise<void> {
  if (!isValidWorkArea(screen)) return;
  try {
    await getSessionStorage().set({ [SESSION_SCREEN_KEY]: screen });
  } catch {
    // ignore
  }
}

export function areWorkAreasEqual(a?: ScreenWorkArea, b?: ScreenWorkArea): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.availLeft === b.availLeft &&
    a.availTop === b.availTop &&
    a.availWidth === b.availWidth &&
    a.availHeight === b.availHeight &&
    a.systemDpr === b.systemDpr
  );
}

export function areOverheadsEqual(a: FrameOverhead | null, b: FrameOverhead): boolean {
  return a !== null && a.dx === b.dx && a.dy === b.dy;
}

export function mergeWorkArea(
  sysArea: ScreenWorkArea | null,
  cachedScreen: ScreenWorkArea | undefined,
  hintScreen?: ScreenWorkArea,
  metricsScreen?: ScreenWorkArea,
  zoom = 1
): ScreenWorkArea | undefined {
  const pageSysDpr =
    metricsScreen?.systemDpr && zoom > 0
      ? Number((metricsScreen.systemDpr / zoom).toFixed(2))
      : undefined;
  const resolvedDpr =
    hintScreen?.systemDpr ??
    pageSysDpr ??
    cachedScreen?.systemDpr ??
    sysArea?.systemDpr;

  const validSysArea = sysArea && isValidWorkArea(sysArea) ? sysArea : undefined;
  const baseArea =
    validSysArea ??
    (isValidWorkArea(hintScreen) ? hintScreen : undefined) ??
    (isValidWorkArea(metricsScreen) ? metricsScreen : undefined) ??
    cachedScreen;

  if (!baseArea) return undefined;

  return {
    ...baseArea,
    systemDpr: resolvedDpr,
  };
}

/**
 * 权威解析当前浏览器窗口所在显示器的逻辑工作区：
 * 1. Chromium（Chrome/Edge）优先使用 chrome.system.display（免疫网页 window.screen 伪装与多屏偏差）；
 * 2. Firefox 等环境回退到 Popup/页面上报的 window.screen（并做有效性校验）。
 */
export async function resolveWorkArea(
  win: chrome.windows.Window,
  hintScreen?: ScreenWorkArea,
  metricsScreen?: ScreenWorkArea,
  zoom = 1
): Promise<ScreenWorkArea | undefined> {
  const [sysArea, cachedScreen] = await Promise.all([
    getSystemDisplayWorkArea(win),
    getCachedScreen(),
  ]);

  const merged = mergeWorkArea(sysArea, cachedScreen, hintScreen, metricsScreen, zoom);
  if (merged && !areWorkAreasEqual(merged, cachedScreen)) {
    await setCachedScreen(merged);
  }
  return merged;
}
