import { ext, getSessionStorage } from '../shared/ext';
import {
  computeAutoZoomForViewport,
  computeFrameOverhead,
  computeTargetWindowSize,
  computeWindowPosition,
  isValidWorkArea,
  MIN_WINDOW_SIZE,
  resolveDisplayWorkAreaForWindow,
} from '../shared/geometry';
import { isInjectableWebUrl, resolvePageStatus } from '../shared/pageStatus';
import { initializeStorageDefaults, loadAppData, loadSettings } from '../shared/storage';
import type {
  CurrentDimensions,
  FrameOverhead,
  Preset,
  ResizePayload,
  RuntimeMessage,
  ScreenWorkArea,
  Settings,
  SystemDisplayLike,
  ViewportMetrics,
} from '../shared/types';
import {
  appendUndoSnapshotToStack,
  autoZoomTabKey,
  clearAutoZoomOriginIfMatches,
  clearTabAutoZoomOrigin,
  clearWindowUndoHistory,
  commitSessionChanges,
  popUndoSnapshot,
  pushUndoSnapshot,
  readSessionState,
  SESSION_OVERHEAD_KEY,
  SESSION_SCREEN_KEY,
  type SessionState,
  undoWindowKey,
} from './session';
import { resolveActiveWindowAndTab } from './windowResolver';

interface PreloadedResizeContext {
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
  metrics: ViewportMetrics | null;
  zoom: number;
  sysArea: ScreenWorkArea | null;
  sessionState: SessionState;
  workArea?: ScreenWorkArea;
}

interface ApplyResizeOptions {
  settings?: Settings;
  preloaded?: PreloadedResizeContext;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendTabMetricsMessage(
  tabId: number | undefined,
  type: 'QUERY_PAGE_METRICS' | 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT' | 'TOGGLE_PAGE_LAYOUT_OUTLINE'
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

async function queryTabMetrics(tabId?: number): Promise<ViewportMetrics | null> {
  return sendTabMetricsMessage(tabId, 'QUERY_PAGE_METRICS');
}

async function toggleTabOverflowHighlight(tabId?: number): Promise<ViewportMetrics | null> {
  return sendTabMetricsMessage(tabId, 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT');
}

async function toggleTabLayoutOutline(tabId?: number): Promise<ViewportMetrics | null> {
  return sendTabMetricsMessage(tabId, 'TOGGLE_PAGE_LAYOUT_OUTLINE');
}

async function getTabZoom(tabId?: number): Promise<number> {
  if (!tabId) return 1;
  try {
    const z = await ext.tabs.getZoom(tabId);
    return Number.isFinite(z) && z > 0 ? z : 1;
  } catch {
    return 1;
  }
}

async function setTabZoomSafe(tabId: number | undefined, zoom: number): Promise<boolean> {
  if (!tabId || !ext.tabs?.setZoom) return false;
  try {
    await ext.tabs.setZoom(tabId, zoom);
    return true;
  } catch {
    return false;
  }
}

async function getSystemDisplayWorkArea(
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

async function getCachedScreen(): Promise<ScreenWorkArea | undefined> {
  try {
    const store = await getSessionStorage().get(SESSION_SCREEN_KEY);
    const val = store[SESSION_SCREEN_KEY] as ScreenWorkArea | undefined;
    return isValidWorkArea(val) ? val : undefined;
  } catch {
    return undefined;
  }
}

async function setCachedScreen(screen?: ScreenWorkArea): Promise<void> {
  if (!isValidWorkArea(screen)) return;
  try {
    await getSessionStorage().set({ [SESSION_SCREEN_KEY]: screen });
  } catch {
    // ignore
  }
}

function areWorkAreasEqual(a?: ScreenWorkArea, b?: ScreenWorkArea): boolean {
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

function areOverheadsEqual(a: FrameOverhead | null, b: FrameOverhead): boolean {
  return a !== null && a.dx === b.dx && a.dy === b.dy;
}

function mergeWorkArea(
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

/**
 * 退出最大化/全屏态并轮询确认窗口真正落定为 normal 态，
 * 避免 Chrome 159+ 在恢复动画未完成时忽略随后传入的 left/top 导致窗口落回 (0, 0)。
 */
async function ensureNormalWindowState(win: chrome.windows.Window): Promise<void> {
  if (win.id === undefined || !win.state || win.state === 'normal') {
    return;
  }
  await ext.windows.update(win.id, { state: 'normal' });
  for (let i = 0; i < 20; i++) {
    await sleep(30);
    try {
      const check = await ext.windows.get(win.id);
      if (check.state === 'normal') {
        await sleep(25);
        return;
      }
    } catch {
      return;
    }
  }
}

/**
 * 在 resize + move 完成后复验窗口真实位置；
 * 若浏览器因同帧尺寸变化吞掉坐标（例如归零到左上角 0,0）或尺寸被系统轻微钳制，
 * 按窗口实际尺寸重算目标坐标并单独补发一次纯定位 update({ left, top })。
 */
async function verifyAndCorrectPosition(
  windowId: number,
  alignment: ResizePayload['alignment'],
  workArea: ScreenWorkArea | undefined,
  customPos: { left?: number; top?: number }
): Promise<chrome.windows.Window> {
  await sleep(55);
  let actualWin = await ext.windows.get(windowId);
  if (!alignment || alignment === 'keep') {
    return actualWin;
  }

  const expectedPos = computeWindowPosition(
    alignment,
    actualWin.width ?? 0,
    actualWin.height ?? 0,
    workArea,
    customPos
  );
  if (!expectedPos) {
    return actualWin;
  }

  const dx = Math.abs((actualWin.left ?? 0) - expectedPos.left);
  const dy = Math.abs((actualWin.top ?? 0) - expectedPos.top);
  if (dx > 4 || dy > 4) {
    actualWin = await ext.windows.update(windowId, {
      left: expectedPos.left,
      top: expectedPos.top,
    });
    await sleep(35);
    const recheck = await ext.windows.get(windowId);
    const rdx = Math.abs((recheck.left ?? 0) - expectedPos.left);
    const rdy = Math.abs((recheck.top ?? 0) - expectedPos.top);
    if ((rdx > 4 || rdy > 4) && recheck.width && recheck.height) {
      actualWin = await ext.windows.update(windowId, {
        left: expectedPos.left,
        top: expectedPos.top,
        width: recheck.width,
        height: recheck.height,
      });
    } else {
      actualWin = recheck;
    }
  }
  return actualWin;
}

async function notifyTooltip(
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

async function finalizeCurrentDimensions(params: {
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
  metrics: ViewportMetrics | null;
  zoom: number;
  sysArea: ScreenWorkArea | null;
  sessionState: Awaited<ReturnType<typeof readSessionState>>;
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
    layoutOutlineActive: metrics ? Boolean(metrics.layoutOutlineActive) : false,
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

export async function applyResize(
  payload: ResizePayload,
  options?: ApplyResizeOptions
): Promise<CurrentDimensions> {
  const preloaded = options?.preloaded;
  const { win, tab } = preloaded
    ? { win: preloaded.win, tab: preloaded.tab }
    : await resolveActiveWindowAndTab(payload.windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }

  const [metrics, zoom, sysArea, sessionState, settings] = preloaded
    ? [
        preloaded.metrics,
        preloaded.zoom,
        preloaded.sysArea,
        preloaded.sessionState,
        options?.settings ?? (await loadSettings()),
      ]
    : await Promise.all([
        queryTabMetrics(tab?.id),
        getTabZoom(tab?.id),
        getSystemDisplayWorkArea(win),
        readSessionState(win.id, tab?.id),
        options?.settings ? Promise.resolve(options.settings) : loadSettings(),
      ]);

  const workArea =
    preloaded?.workArea ??
    mergeWorkArea(sysArea, sessionState.screen, payload.screen, metrics?.screen, zoom);

  const currentWidth = win.width ?? 1280;
  const currentHeight = win.height ?? 800;

  // 独立无标签栏弹窗（Pop-out）模式
  if (payload.popOut && tab?.id !== undefined) {
    if (workArea && isValidWorkArea(workArea) && !areWorkAreasEqual(workArea, sessionState.screen)) {
      await setCachedScreen(workArea);
    }
    const popupOverhead: FrameOverhead = { dx: 16, dy: 40 };
    const initialSize = computeTargetWindowSize(
      payload.width,
      payload.height,
      payload.target,
      { width: currentWidth, height: currentHeight },
      popupOverhead,
      zoom
    );
    const pos = computeWindowPosition(
      payload.alignment ?? 'center',
      initialSize.width,
      initialSize.height,
      workArea,
      { left: payload.left, top: payload.top }
    );

    const created = await ext.windows.create({
      tabId: tab.id,
      type: 'popup',
      width: initialSize.width,
      height: initialSize.height,
      ...(pos ?? {}),
      focused: true,
    });

    if (created?.id !== undefined) {
      if (payload.target === 'viewport') {
        await sleep(100);
        const afterMetrics = await queryTabMetrics(tab.id);
        if (afterMetrics) {
          const createdWin = await ext.windows.get(created.id);
          const realOverhead = computeFrameOverhead(
            createdWin.width ?? initialSize.width,
            createdWin.height ?? initialSize.height,
            afterMetrics.innerWidth,
            afterMetrics.innerHeight,
            zoom
          );
          const corrected = computeTargetWindowSize(
            payload.width,
            payload.height,
            'viewport',
            {
              width: createdWin.width ?? initialSize.width,
              height: createdWin.height ?? initialSize.height,
            },
            realOverhead,
            zoom
          );
          if (
            Math.abs(corrected.width - (createdWin.width ?? 0)) > 1 ||
            Math.abs(corrected.height - (createdWin.height ?? 0)) > 1
          ) {
            await ext.windows.update(created.id, corrected);
          }
        }
      }
      await verifyAndCorrectPosition(created.id, payload.alignment ?? 'center', workArea, {
        left: payload.left,
        top: payload.top,
      });
    }

    return getCurrentDimensions(workArea, false, created?.id);
  }

  const preSessionUpdates: Record<string, unknown> = {};
  const preSessionRemovals: string[] = [];
  if (workArea && isValidWorkArea(workArea) && !areWorkAreasEqual(workArea, sessionState.screen)) {
    preSessionUpdates[SESSION_SCREEN_KEY] = workArea;
  }

  // 记录撤销快照（含当前 zoom，便于撤销时同步恢复缩放）
  const undoResult = appendUndoSnapshotToStack(sessionState.undoStack, win, tab?.id, zoom);
  if (undoResult.changed) {
    preSessionUpdates[undoWindowKey(win.id)] = undoResult.nextStack;
  }
  const canUndo = undoResult.canUndo;

  const isNormalState = !win.state || win.state === 'normal';
  const overhead: FrameOverhead =
    metrics && isNormalState && win.width && win.height
      ? computeFrameOverhead(win.width, win.height, metrics.innerWidth, metrics.innerHeight, zoom)
      : sessionState.overhead;

  let lastKnownOverhead: FrameOverhead | null = sessionState.hasOverhead
    ? sessionState.overhead
    : null;
  if (metrics && isNormalState && win.type === 'normal') {
    if (!areOverheadsEqual(lastKnownOverhead, overhead)) {
      preSessionUpdates[SESSION_OVERHEAD_KEY] = overhead;
      lastKnownOverhead = overhead;
    }
  }

  // 超屏自动缩放模拟大屏 Viewport（例如 150% 缩放屏幕下测试 1920×1080）
  const pageStatus = resolvePageStatus(tab?.url, metrics !== null);
  let effectiveZoom = zoom;
  let autoZoomApplied = false;
  let pendingZoomTarget: number | null = null;
  let markAutoZoomOnSuccess = false;

  if (tab?.id !== undefined) {
    const fitZoom =
      payload.target === 'viewport' &&
      pageStatus !== 'restricted' &&
      settings.autoZoomOversized
        ? computeAutoZoomForViewport(payload.width, payload.height, workArea, overhead)
        : null;

    const zKey = autoZoomTabKey(tab.id);
    if (fitZoom !== null) {
      if (sessionState.autoZoomOrigin === undefined) {
        preSessionUpdates[zKey] = zoom;
      }
      if (Math.abs(fitZoom - zoom) > 0.005) {
        pendingZoomTarget = fitZoom;
        markAutoZoomOnSuccess = true;
      } else {
        autoZoomApplied = true;
      }
    } else if (sessionState.autoZoomOrigin !== undefined) {
      const originZoom = sessionState.autoZoomOrigin;
      preSessionRemovals.push(zKey);
      if (Math.abs(originZoom - zoom) > 0.005) {
        pendingZoomTarget = originZoom;
      }
    }
  }

  // 合并提交所有 resize 前会话存储写入（确保 autoZoom 原始值在 setTabZoom 之前落盘）
  await commitSessionChanges(preSessionUpdates, preSessionRemovals);

  if (tab?.id !== undefined && pendingZoomTarget !== null) {
    const ok = await setTabZoomSafe(tab.id, pendingZoomTarget);
    if (ok) {
      await sleep(40);
      effectiveZoom = await getTabZoom(tab.id);
      if (markAutoZoomOnSuccess) {
        autoZoomApplied = true;
      }
    }
  }

  const targetSize = computeTargetWindowSize(
    payload.width,
    payload.height,
    payload.target,
    { width: currentWidth, height: currentHeight },
    overhead,
    effectiveZoom
  );

  const customPos = { left: payload.left, top: payload.top };
  const pos = computeWindowPosition(
    payload.alignment,
    targetSize.width,
    targetSize.height,
    workArea,
    customPos
  );

  // 最大化或全屏态先恢复并等待 normal 态落定
  await ensureNormalWindowState(win);

  const updateInfo: chrome.windows.UpdateInfo = {
    width: targetSize.width,
    height: targetSize.height,
    ...(pos ?? {}),
  };
  let updatedWin = await ext.windows.update(win.id, updateInfo);
  let latestMetrics: ViewportMetrics | null = metrics;
  const postSessionUpdates: Record<string, unknown> = {};

  // Viewport 模式执行一次精准微调
  let didRefine = false;
  let afterMetricsForFallback: ViewportMetrics | null = null;
  if (payload.target === 'viewport' && metrics && tab?.id !== undefined) {
    await sleep(70);
    const afterMetrics = await queryTabMetrics(tab.id);
    afterMetricsForFallback = afterMetrics;
    latestMetrics = afterMetrics;
    if (afterMetrics) {
      const actualW = Math.round(afterMetrics.innerWidth);
      const actualH = Math.round(afterMetrics.innerHeight);
      const errCssW = payload.width !== null ? payload.width - actualW : 0;
      const errCssH = payload.height !== null ? payload.height - actualH : 0;

      if (Math.abs(errCssW) > 1 || Math.abs(errCssH) > 1) {
        const refinedW = Math.max(
          MIN_WINDOW_SIZE,
          Math.round((updatedWin.width ?? targetSize.width) + errCssW * effectiveZoom)
        );
        const refinedH = Math.max(
          MIN_WINDOW_SIZE,
          Math.round((updatedWin.height ?? targetSize.height) + errCssH * effectiveZoom)
        );
        const refinedPos = computeWindowPosition(
          payload.alignment,
          refinedW,
          refinedH,
          workArea,
          customPos
        );
        updatedWin = await ext.windows.update(win.id, {
          width: refinedW,
          height: refinedH,
          ...(refinedPos ?? {}),
        });
        didRefine = true;
      }
    }
  }

  const preVerifyW = updatedWin.width;
  const preVerifyH = updatedWin.height;

  // 最终位置复验补调（彻底防止 Chrome 159 同帧 resize+move 丢弃坐标回落到左上角 0,0）
  updatedWin = await verifyAndCorrectPosition(win.id, payload.alignment, workArea, customPos);

  const sizeChangedDuringVerify =
    updatedWin.width !== preVerifyW || updatedWin.height !== preVerifyH;

  if (metrics && tab?.id !== undefined) {
    if (payload.target === 'window' || didRefine || sizeChangedDuringVerify) {
      latestMetrics = (await queryTabMetrics(tab.id)) ?? afterMetricsForFallback ?? latestMetrics;
    }
    if (
      latestMetrics &&
      win.type === 'normal' &&
      (!updatedWin.state || updatedWin.state === 'normal') &&
      updatedWin.width &&
      updatedWin.height
    ) {
      const finalOverhead = computeFrameOverhead(
        updatedWin.width,
        updatedWin.height,
        latestMetrics.innerWidth,
        latestMetrics.innerHeight,
        effectiveZoom
      );
      if (!areOverheadsEqual(lastKnownOverhead, finalOverhead)) {
        postSessionUpdates[SESSION_OVERHEAD_KEY] = finalOverhead;
        lastKnownOverhead = finalOverhead;
      }
    }
  }

  await Promise.all([
    notifyTooltip(tab?.id, updatedWin.width, updatedWin.height),
    commitSessionChanges(postSessionUpdates),
  ]);

  const finalPageStatus = resolvePageStatus(tab?.url, latestMetrics !== null);

  return {
    windowId: updatedWin.id ?? win.id,
    windowWidth: updatedWin.width ?? 0,
    windowHeight: updatedWin.height ?? 0,
    viewportWidth: latestMetrics ? Math.round(latestMetrics.innerWidth) : null,
    viewportHeight: latestMetrics ? Math.round(latestMetrics.innerHeight) : null,
    zoom: effectiveZoom,
    autoZoomApplied,
    screen: workArea,
    canUndo,
    pageStatus: finalPageStatus,
    isRestrictedPage: finalPageStatus === 'restricted',
    horizontalOverflowPx: latestMetrics ? (latestMetrics.horizontalOverflowPx ?? 0) : 0,
    overflowHighlightActive: latestMetrics ? Boolean(latestMetrics.overflowHighlightActive) : false,
    layoutOutlineActive: latestMetrics ? Boolean(latestMetrics.layoutOutlineActive) : false,
  };
}

export async function rotateCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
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

async function centerCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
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

async function resetCurrentTabZoom(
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

async function toggleOverflowHighlight(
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

async function toggleLayoutOutline(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  const [metrics, zoom, sysArea, sessionState] = await Promise.all([
    toggleTabLayoutOutline(tab?.id),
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

function createTabReloadWaiter(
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

async function reloadActiveTab(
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

async function undoResize(windowId?: number): Promise<CurrentDimensions> {
  const { win, tab } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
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

async function maximizeWindow(windowId?: number): Promise<CurrentDimensions> {
  const { win } = await resolveActiveWindowAndTab(windowId);
  if (win.id === undefined) throw new Error('No active browser window');
  await pushUndoSnapshot(win);
  const nextState: chrome.windows.windowStateEnum =
    win.state === 'maximized' ? 'normal' : 'maximized';
  await ext.windows.update(win.id, { state: nextState });
  return getCurrentDimensions(undefined, false, win.id);
}

function applyPreset(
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
    throw new Error(`Preset not found: ${presetId}`);
  }
  return applyPreset(preset, { screen, popOut, windowId, settings });
}

export async function handleMessage(
  message: RuntimeMessage,
  senderWindowId?: number
): Promise<unknown> {
  switch (message.type) {
    case 'GET_CURRENT_DIMENSIONS':
      return getCurrentDimensions(message.screen, false, message.windowId ?? senderWindowId);
    case 'APPLY_RESIZE':
      return applyResize({
        ...message.payload,
        windowId: message.payload.windowId ?? senderWindowId,
      });
    case 'APPLY_PRESET':
      return applyPresetById(
        message.presetId,
        message.screen,
        message.popOut,
        message.windowId ?? senderWindowId
      );
    case 'ROTATE_WINDOW':
      return rotateCurrentWindow(message.screen, message.windowId ?? senderWindowId);
    case 'CENTER_WINDOW':
      return centerCurrentWindow(message.screen, message.windowId ?? senderWindowId);
    case 'RESET_ZOOM':
      return resetCurrentTabZoom(message.screen, message.windowId ?? senderWindowId);
    case 'TOGGLE_OVERFLOW_HIGHLIGHT':
      return toggleOverflowHighlight(message.screen, message.windowId ?? senderWindowId);
    case 'TOGGLE_LAYOUT_OUTLINE':
      return toggleLayoutOutline(message.screen, message.windowId ?? senderWindowId);
    case 'RELOAD_ACTIVE_TAB':
      return reloadActiveTab(message.screen, message.windowId ?? senderWindowId);
    case 'UNDO_RESIZE':
      return undoResize(message.windowId ?? senderWindowId);
    case 'MAXIMIZE_WINDOW':
      return maximizeWindow(message.windowId ?? senderWindowId);
    default:
      return null;
  }
}

ext.runtime.onInstalled.addListener(() => {
  void initializeStorageDefaults();
});

if (ext.tabs?.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId) => {
    void clearTabAutoZoomOrigin(tabId);
  });
}

if (ext.windows?.onRemoved) {
  ext.windows.onRemoved.addListener((windowId) => {
    void clearWindowUndoHistory(windowId);
  });
}

ext.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) {
    return false;
  }
  if (
    message.type === 'QUERY_PAGE_METRICS' ||
    message.type === 'SHOW_TOOLTIP_HINT' ||
    message.type === 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT' ||
    message.type === 'TOGGLE_PAGE_LAYOUT_OUTLINE'
  ) {
    return false;
  }
  handleMessage(message, sender?.tab?.windowId)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      sendResponse({ ok: false, error: msg });
    });
  return true;
});

if (ext.commands?.onCommand) {
  ext.commands.onCommand.addListener(async (command, tab) => {
    const windowId = tab?.windowId;
    try {
      if (command === 'rotate-window') {
        await rotateCurrentWindow(undefined, windowId);
        return;
      }
      if (command === 'undo-resize') {
        await undoResize(windowId);
        return;
      }
      if (command === 'center-window') {
        await centerCurrentWindow(undefined, windowId);
        return;
      }
      if (command === 'toggle-layout-outline') {
        await toggleLayoutOutline(undefined, windowId);
        return;
      }
      const match = /^apply-preset-(\d+)$/.exec(command);
      if (match) {
        const index = Number(match[1]) - 1;
        const { presets, settings } = await loadAppData();
        const preset = presets[index];
        if (preset) {
          await applyPreset(preset, { settings, windowId });
        }
      }
    } catch {
      // 快捷键在无可用窗口等极端场景下静默处理
    }
  });
}
