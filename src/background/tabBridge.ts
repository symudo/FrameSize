import { ext } from '../shared/ext';
import type { RuntimeMessage, ViewportMetrics } from '../shared/types';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendTabMetricsMessage(
  tabId: number | undefined,
  type: 'QUERY_PAGE_METRICS' | 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT'
): Promise<ViewportMetrics | null> {
  if (!tabId) return null;
  try {
    const res = await ext.tabs.sendMessage(tabId, {
      type,
    } satisfies RuntimeMessage);
    if (res && typeof res.innerWidth === 'number' && typeof res.innerHeight === 'number') {
      return res as ViewportMetrics;
    }
  } catch {
    // chrome://, edge://, about:, 扩展商店或尚未注入内容脚本的页面会报错，静默降级
  }
  return null;
}

export async function queryTabMetrics(tabId?: number): Promise<ViewportMetrics | null> {
  return sendTabMetricsMessage(tabId, 'QUERY_PAGE_METRICS');
}

export async function toggleTabOverflowHighlight(tabId?: number): Promise<ViewportMetrics | null> {
  return sendTabMetricsMessage(tabId, 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT');
}

export async function getTabZoom(tabId?: number): Promise<number> {
  if (!tabId) return 1;
  try {
    const z = await ext.tabs.getZoom(tabId);
    return Number.isFinite(z) && z > 0 ? z : 1;
  } catch {
    return 1;
  }
}

export async function setTabZoomSafe(tabId: number | undefined, zoom: number): Promise<boolean> {
  if (!tabId || !ext.tabs?.setZoom) return false;
  try {
    await ext.tabs.setZoom(tabId, zoom);
    return true;
  } catch {
    return false;
  }
}

export async function notifyTooltip(
  tabId: number | undefined,
  windowWidth?: number,
  windowHeight?: number
): Promise<void> {
  if (!tabId) return;
  try {
    await ext.tabs.sendMessage(tabId, {
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth,
      windowHeight,
    } satisfies RuntimeMessage);
  } catch {
    // ignore on restricted pages
  }
}
