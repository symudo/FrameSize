import { ext } from '../shared/ext';
import { computeWindowPosition } from '../shared/geometry';
import { isInjectableWebUrl } from '../shared/pageStatus';
import { loadAppData, loadSettings } from '../shared/storage';
import type { CurrentDimensions, Preset, ScreenWorkArea, Settings } from '../shared/types';
import { finalizeCurrentDimensions, getCurrentDimensions } from './dimensions';
import { BackgroundError } from './errors';
import { applyResize, type PreloadedResizeContext } from './resizeEngine';
import {
  clearAutoZoomOriginIfMatches,
  clearTabAutoZoomOrigin,
  popUndoSnapshot,
  pushUndoSnapshot,
  readSessionState,
} from './session';
import {
  getTabZoom,
  notifyTooltip,
  queryTabMetrics,
  setTabZoomSafe,
  sleep,
  toggleTabOverflowHighlight,
} from './tabBridge';
import { ensureNormalWindowState, verifyAndCorrectPosition } from './windowPosition';
import { resolveActiveWindowAndTab } from './windowResolver';
import { getSystemDisplayWorkArea, mergeWorkArea, resolveWorkArea } from './workArea';

export async function rotateCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new BackgroundError('NO_ACTIVE_WINDOW', 'No active browser window');
  }

  const [metrics, zoom, sysArea, sessionState, settings] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    getSystemDisplayWorkArea(win),
    readSessionState(win.id, tab?.id),
    loadSettings(),
  ]);

  const workArea = mergeWorkArea(sysArea, sessionState.screen, hintScreen, metrics?.screen, zoom);
  const preloaded: PreloadedResizeContext = {
    win,
    tab,
    metrics,
    zoom,
    sysArea,
    sessionState,
    workArea,
  };

  const viewportWidth = metrics ? Math.round(metrics.innerWidth) : null;
  const viewportHeight = metrics ? Math.round(metrics.innerHeight) : null;

  if (viewportWidth && viewportHeight) {
    return applyResize(
      {
        width: viewportHeight,
        height: viewportWidth,
        target: 'viewport',
        alignment: 'center',
        screen: hintScreen,
        windowId: win.id,
      },
      { settings, preloaded }
    );
  }
  return applyResize(
    {
      width: win.height ?? 0,
      height: win.width ?? 0,
      target: 'window',
      alignment: 'center',
      screen: hintScreen,
      windowId: win.id,
    },
    { settings, preloaded }
  );
}

export async function centerCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new BackgroundError('NO_ACTIVE_WINDOW', 'No active browser window');
  }
  const [metrics, zoom] = await Promise.all([queryTabMetrics(tab?.id), getTabZoom(tab?.id)]);
  const workArea = await resolveWorkArea(win, hintScreen, metrics?.screen, zoom);

  await pushUndoSnapshot(win, tab?.id, zoom);
  await ensureNormalWindowState(win);

  const cur = await ext.windows.get(win.id);
  const pos = computeWindowPosition('center', cur.width ?? 1280, cur.height ?? 800, workArea);
  if (pos) {
    try {
      await ext.windows.update(win.id, { left: pos.left, top: pos.top });
    } catch {
      if (cur.state && cur.state !== 'normal') {
        await ensureNormalWindowState(cur);
      }
      await ext.windows.update(win.id, {
        left: pos.left,
        top: pos.top,
        width: cur.width,
        height: cur.height,
      });
    }
    await verifyAndCorrectPosition(win.id, 'center', workArea, {});
  }
  return getCurrentDimensions(workArea, false, win.id);
}

export async function resetCurrentTabZoom(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (tab?.id !== undefined) {
    await setTabZoomSafe(tab.id, 1);
    await clearTabAutoZoomOrigin(tab.id);
    await sleep(40);
  }
  return getCurrentDimensions(hintScreen, false, win.id);
}

export async function toggleOverflowHighlight(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  const [metrics, zoom, sysArea, sessionState] = await Promise.all([
    toggleTabOverflowHighlight(tab?.id),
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
    autoZoomApplied: false,
  });
}

export function createTabReloadWaiter(
  tabId: number,
  timeoutMs = 6000
): { promise: Promise<void>; cancel: () => void } {
  if (!ext.tabs?.onUpdated) {
    return { promise: sleep(400), cancel: () => {} };
  }

  let settled = false;
  let cleanup = () => {};

  const promise = new Promise<void>((resolve) => {
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ext.tabs.onUpdated.removeListener(onUpdated);
      ext.tabs.onRemoved?.removeListener(onRemoved);
      resolve();
    };
    const onUpdated = (updatedTabId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        done();
      }
    };
    const onRemoved = (removedTabId: number) => {
      if (removedTabId === tabId) {
        done();
      }
    };
    const timer = setTimeout(done, timeoutMs);
    cleanup = done;
    ext.tabs.onUpdated.addListener(onUpdated);
    ext.tabs.onRemoved?.addListener(onRemoved);
  });

  return { promise, cancel: cleanup };
}

export async function reloadActiveTab(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (tab?.id !== undefined && isInjectableWebUrl(tab.url)) {
    const waiter = createTabReloadWaiter(tab.id);
    try {
      await ext.tabs.reload(tab.id);
    } catch (err) {
      waiter.cancel();
      throw err;
    }
    await waiter.promise;

    // content_scripts 使用 document_idle，页面 complete 后短暂轮询等待内容脚本就绪
    for (let i = 0; i < 6; i++) {
      const metrics = await queryTabMetrics(tab.id);
      if (metrics) break;
      if (i < 5) {
        await sleep(150);
      }
    }
  }
  return getCurrentDimensions(hintScreen, false, win.id);
}

export async function undoResize(windowId?: number): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new BackgroundError('NO_ACTIVE_WINDOW', 'No active browser window');
  }
  const snapshot = await popUndoSnapshot(win.id);
  if (!snapshot) {
    return getCurrentDimensions(undefined, false, win.id);
  }

  if (snapshot.tabId !== undefined && typeof snapshot.zoom === 'number') {
    await setTabZoomSafe(snapshot.tabId, snapshot.zoom);
    await clearAutoZoomOriginIfMatches(snapshot.tabId, snapshot.zoom);
  }

  if (snapshot.state === 'maximized' || snapshot.state === 'fullscreen') {
    await ext.windows.update(win.id, { state: snapshot.state });
  } else {
    await ensureNormalWindowState(win);
    const updated = await ext.windows.update(win.id, {
      width: snapshot.width,
      height: snapshot.height,
      left: snapshot.left,
      top: snapshot.top,
    });
    await verifyAndCorrectPosition(win.id, 'custom', undefined, {
      left: snapshot.left,
      top: snapshot.top,
    });
    await notifyTooltip(tab?.id, updated.width, updated.height);
  }
  return getCurrentDimensions(undefined, false, win.id);
}

export async function maximizeWindow(windowId?: number): Promise<CurrentDimensions> {
  const { win } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new BackgroundError('NO_ACTIVE_WINDOW', 'No active browser window');
  }
  await pushUndoSnapshot(win);
  const nextState: chrome.windows.windowStateEnum =
    win.state === 'maximized' ? 'normal' : 'maximized';
  await ext.windows.update(win.id, { state: nextState });
  return getCurrentDimensions(undefined, false, win.id);
}

export function applyPreset(
  preset: Preset,
  options: {
    screen?: ScreenWorkArea;
    popOut?: boolean;
    windowId?: number;
    settings?: Settings;
  } = {}
): Promise<CurrentDimensions> {
  return applyResize(
    {
      width: preset.width,
      height: preset.height,
      target: preset.target,
      alignment: preset.alignment,
      left: preset.left,
      top: preset.top,
      screen: options.screen,
      popOut: options.popOut,
      windowId: options.windowId,
    },
    { settings: options.settings }
  );
}

export async function applyPresetById(
  presetId: string,
  screen?: ScreenWorkArea,
  popOut?: boolean,
  windowId?: number
): Promise<CurrentDimensions> {
  const { presets, settings } = await loadAppData();
  const preset = presets.find((p) => p.id === presetId);
  if (!preset) {
    throw new BackgroundError('PRESET_NOT_FOUND', `Preset not found: ${presetId}`);
  }
  return applyPreset(preset, { screen, popOut, windowId, settings });
}
