import { computeFrameOverhead, isValidWorkArea } from '../shared/geometry';
import { resolvePageStatus } from '../shared/pageStatus';
import type { CurrentDimensions, ScreenWorkArea, ViewportMetrics } from '../shared/types';
import {
  commitSessionChanges,
  readSessionState,
  SESSION_OVERHEAD_KEY,
  SESSION_SCREEN_KEY,
  type SessionState,
} from './session';
import { getTabZoom, queryTabMetrics } from './tabBridge';
import { resolveActiveWindowAndTab } from './windowResolver';
import {
  areOverheadsEqual,
  areWorkAreasEqual,
  getSystemDisplayWorkArea,
  mergeWorkArea,
} from './workArea';

export async function finalizeCurrentDimensions(params: {
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
  metrics: ViewportMetrics | null;
  zoom: number;
  sysArea: ScreenWorkArea | null;
  sessionState: SessionState;
  hintScreen?: ScreenWorkArea;
  autoZoomApplied: boolean;
}): Promise<CurrentDimensions> {
  const { win, tab, metrics, zoom, sysArea, sessionState, hintScreen, autoZoomApplied } = params;
  const resolvedScreen = mergeWorkArea(sysArea, sessionState.screen, hintScreen, metrics?.screen, zoom);
  const sessionUpdates: Record<string, unknown> = {};
  if (resolvedScreen && isValidWorkArea(resolvedScreen) && !areWorkAreasEqual(resolvedScreen, sessionState.screen)) {
    sessionUpdates[SESSION_SCREEN_KEY] = resolvedScreen;
  }

  if (metrics && win.type === 'normal' && win.state === 'normal' && win.width && win.height) {
    const overhead = computeFrameOverhead(
      win.width,
      win.height,
      metrics.innerWidth,
      metrics.innerHeight,
      zoom
    );
    if (!sessionState.hasOverhead || !areOverheadsEqual(sessionState.overhead, overhead)) {
      sessionUpdates[SESSION_OVERHEAD_KEY] = overhead;
    }
  }

  await commitSessionChanges(sessionUpdates);

  const canUndo = sessionState.undoStack.length > 0;
  const pageStatus = resolvePageStatus(tab?.url, metrics !== null);

  return {
    windowId: win.id ?? -1,
    windowWidth: win.width ?? 0,
    windowHeight: win.height ?? 0,
    viewportWidth: metrics ? Math.round(metrics.innerWidth) : null,
    viewportHeight: metrics ? Math.round(metrics.innerHeight) : null,
    zoom,
    autoZoomApplied,
    screen: resolvedScreen,
    canUndo,
    pageStatus,
    isRestrictedPage: pageStatus === 'restricted',
    horizontalOverflowPx: metrics ? (metrics.horizontalOverflowPx ?? 0) : 0,
    overflowHighlightActive: metrics ? Boolean(metrics.overflowHighlightActive) : false,
  };
}

export async function getCurrentDimensions(
  hintScreen?: ScreenWorkArea,
  autoZoomApplied = false,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  const [metrics, zoom, sysArea, sessionState] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    getSystemDisplayWorkArea(win),
    readSessionState(win.id, tab?.id),
  ]);

  return finalizeCurrentDimensions({
    win,
    tab,
    metrics,
    zoom,
    sysArea,
    sessionState,
    hintScreen,
    autoZoomApplied,
  });
}
