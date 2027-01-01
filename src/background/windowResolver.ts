import { ext } from '../shared/ext';

export const TARGET_WINDOW_TYPES: readonly chrome.windows.windowTypeEnum[] = ['normal', 'popup'];

export interface ActiveWindowContext {
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
}

function extractActiveTab(win: chrome.windows.Window): chrome.tabs.Tab | null {
  return win.tabs?.find((t) => t.active) ?? null;
}

/**
 * 统一解析当前目标窗口与活动标签页：
 * 1. 若传入合法非负整数 windowId，优先通过 ext.windows.get 精确查找（窗口已关闭时平滑回退）；
 * 2. 否则按 windowTypes: ['normal', 'popup'] 查询最近聚焦窗口（兼容普通窗口与 Pop-out 弹窗，避开 devtools/panel/app）；
 * 3. 极端环境下若无 normal/popup 窗口，最后再不限 windowTypes 兜底查询。
 */
export async function resolveActiveWindowAndTab(
  windowId?: number
): Promise<ActiveWindowContext> {
  if (typeof windowId === 'number' && Number.isInteger(windowId) && windowId >= 0) {
    try {
      const win = await ext.windows.get(windowId, { populate: true });
      if (win?.id !== undefined) {
        return { win, tab: extractActiveTab(win) };
      }
    } catch {
      // 指定窗口已关闭时回退到最近聚焦窗口
    }
  }

  try {
    const win = await ext.windows.getLastFocused({
      populate: true,
      windowTypes: [...TARGET_WINDOW_TYPES],
    });
    if (win?.id !== undefined) {
      return { win, tab: extractActiveTab(win) };
    }
  } catch {
    // 某些环境若无 normal/popup 窗口则不限 windowTypes 兜底
  }

  const win = await ext.windows.getLastFocused({ populate: true });
  return { win, tab: extractActiveTab(win) };
}
