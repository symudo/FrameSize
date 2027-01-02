import { ext } from '../shared/ext';
import {
  computeAutoZoomForViewport,
  computeFrameOverhead,
  computeTargetWindowSize,
  computeWindowPosition,
  isValidWorkArea,
  MIN_WINDOW_SIZE,
} from '../shared/geometry';
import { resolvePageStatus } from '../shared/pageStatus';
import { loadSettings } from '../shared/storage';
import type {
  CurrentDimensions,
  FrameOverhead,
  ResizePayload,
  ScreenWorkArea,
  Settings,
  ViewportMetrics,
} from '../shared/types';
import {
  getCurrentDimensions,
  sanitizeOverflowMatchCount,
  sanitizeOverflowPx,
} from './dimensions';
import { BackgroundError } from './errors';
import {
  appendUndoSnapshotToStack,
  autoZoomTabKey,
  commitSessionChanges,
  readSessionState,
  SESSION_OVERHEAD_KEY,
  SESSION_SCREEN_KEY,
  type SessionState,
  undoWindowKey,
} from './session';
import { getTabZoom, notifyTooltip, queryTabMetrics, setTabZoomSafe, sleep } from './tabBridge';
import { ensureNormalWindowState, verifyAndCorrectPosition } from './windowPosition';
import { resolveActiveWindowAndTab } from './windowResolver';
import {
  areOverheadsEqual,
  areWorkAreasEqual,
  getSystemDisplayWorkArea,
  mergeWorkArea,
  setCachedScreen,
} from './workArea';

export interface PreloadedResizeContext {
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
  metrics: ViewportMetrics | null;
  zoom: number;
  sysArea: ScreenWorkArea | null;
  sessionState: SessionState;
  workArea?: ScreenWorkArea;
}

export interface ApplyResizeOptions {
  settings?: Settings;
  preloaded?: PreloadedResizeContext;
}

interface LoadedResizeContext {
  win: chrome.windows.Window;
  windowId: number;
  tab: chrome.tabs.Tab | null;
  metrics: ViewportMetrics | null;
  zoom: number;
  sessionState: SessionState;
  settings: Settings;
  workArea?: ScreenWorkArea;
  currentWidth: number;
  currentHeight: number;
}

async function loadResizeContext(
  payload: ResizePayload,
  options?: ApplyResizeOptions
): Promise<LoadedResizeContext> {
  const preloaded = options?.preloaded;
  const { win, tab } = preloaded
    ? { win: preloaded.win, tab: preloaded.tab }
    : await resolveActiveWindowAndTab(payload.windowId);
  if (win.id === undefined) {
    throw new BackgroundError('NO_ACTIVE_WINDOW', 'No active browser window');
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

  return {
    win,
    windowId: win.id,
    tab,
    metrics,
    zoom,
    sessionState,
    settings,
    workArea,
    currentWidth: win.width ?? 1280,
    currentHeight: win.height ?? 800,
  };
}

async function applyPopOutResize(
  payload: ResizePayload,
  ctx: LoadedResizeContext,
  tabId: number
): Promise<CurrentDimensions> {
  const { workArea, sessionState, currentWidth, currentHeight, zoom } = ctx;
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
    tabId,
    type: 'popup',
    width: initialSize.width,
    height: initialSize.height,
    ...(pos ?? {}),
    focused: true,
  });

  if (created?.id !== undefined) {
    if (payload.target === 'viewport') {
      await sleep(100);
      const afterMetrics = await queryTabMetrics(tabId);
      if (afterMetrics) {
        const createdWin = await ext.windows.get(created.id);
        const createdW = createdWin.width ?? initialSize.width;
        const createdH = createdWin.height ?? initialSize.height;
        const realOverhead = computeFrameOverhead(
          createdW,
          createdH,
          afterMetrics.innerWidth,
          afterMetrics.innerHeight,
          zoom
        );
        const corrected = computeTargetWindowSize(
          payload.width,
          payload.height,
          'viewport',
          { width: createdW, height: createdH },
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

interface PreparedResizeState {
  canUndo: boolean;
  overhead: FrameOverhead;
  lastKnownOverhead: FrameOverhead | null;
  effectiveZoom: number;
  autoZoomApplied: boolean;
}

async function preparePreResizeSessionAndZoom(
  payload: ResizePayload,
  ctx: LoadedResizeContext
): Promise<PreparedResizeState> {
  const { win, windowId, tab, metrics, zoom, sessionState, settings, workArea } = ctx;
  const preSessionUpdates: Record<string, unknown> = {};
  const preSessionRemovals: string[] = [];
  if (workArea && isValidWorkArea(workArea) && !areWorkAreasEqual(workArea, sessionState.screen)) {
    preSessionUpdates[SESSION_SCREEN_KEY] = workArea;
  }

  // 记录撤销快照（含当前 zoom，便于撤销时同步恢复缩放）
  const undoResult = appendUndoSnapshotToStack(sessionState.undoStack, win, tab?.id, zoom);
  if (undoResult.changed) {
    preSessionUpdates[undoWindowKey(windowId)] = undoResult.nextStack;
  }

  const isNormalState = !win.state || win.state === 'normal';
  const overhead: FrameOverhead =
    metrics && isNormalState && win.width && win.height
      ? computeFrameOverhead(win.width, win.height, metrics.innerWidth, metrics.innerHeight, zoom)
      : sessionState.overhead;

  let lastKnownOverhead: FrameOverhead | null = sessionState.hasOverhead ? sessionState.overhead : null;
  if (metrics && isNormalState && win.type === 'normal' && !areOverheadsEqual(lastKnownOverhead, overhead)) {
    preSessionUpdates[SESSION_OVERHEAD_KEY] = overhead;
    lastKnownOverhead = overhead;
  }

  // 超屏自动缩放模拟大屏 Viewport（例如 150% 缩放屏幕下测试 1920×1080）
  const pageStatus = resolvePageStatus(tab?.url, metrics !== null);
  let effectiveZoom = zoom;
  let autoZoomApplied = false;
  let pendingZoomTarget: number | null = null;
  let markAutoZoomOnSuccess = false;

  if (tab?.id !== undefined) {
    const fitZoom =
      payload.target === 'viewport' && pageStatus !== 'restricted' && settings.autoZoomOversized
        ? computeAutoZoomForViewport(payload.width, payload.height, workArea, overhead)
        : null;
    const zKey = autoZoomTabKey(tab.id);
    if (fitZoom !== null) {
      if (sessionState.autoZoomOrigin === undefined) preSessionUpdates[zKey] = zoom;
      if (Math.abs(fitZoom - zoom) > 0.005) {
        pendingZoomTarget = fitZoom;
        markAutoZoomOnSuccess = true;
      } else {
        autoZoomApplied = true;
      }
    } else if (sessionState.autoZoomOrigin !== undefined) {
      preSessionRemovals.push(zKey);
      if (Math.abs(sessionState.autoZoomOrigin - zoom) > 0.005) {
        pendingZoomTarget = sessionState.autoZoomOrigin;
      }
    }
  }

  // 合并提交所有 resize 前会话存储写入（确保 autoZoom 原始值在 setTabZoom 之前落盘）
  await commitSessionChanges(preSessionUpdates, preSessionRemovals);

  if (tab?.id !== undefined && pendingZoomTarget !== null) {
    if (await setTabZoomSafe(tab.id, pendingZoomTarget)) {
      await sleep(40);
      effectiveZoom = await getTabZoom(tab.id);
      if (markAutoZoomOnSuccess) autoZoomApplied = true;
    }
  }

  return { canUndo: undoResult.canUndo, overhead, lastKnownOverhead, effectiveZoom, autoZoomApplied };
}

interface ViewportRefinementResult {
  updatedWin: chrome.windows.Window;
  latestMetrics: ViewportMetrics | null;
  afterMetricsForFallback: ViewportMetrics | null;
  didRefine: boolean;
}

async function refineViewportSize(params: {
  payload: ResizePayload;
  windowId: number;
  tabId?: number;
  metrics: ViewportMetrics | null;
  updatedWin: chrome.windows.Window;
  targetSize: { width: number; height: number };
  effectiveZoom: number;
  workArea?: ScreenWorkArea;
  customPos: { left?: number; top?: number };
}): Promise<ViewportRefinementResult> {
  const { payload, windowId, tabId, metrics, targetSize, effectiveZoom, workArea, customPos } = params;
  let updatedWin = params.updatedWin;
  let latestMetrics: ViewportMetrics | null = metrics;
  let afterMetricsForFallback: ViewportMetrics | null = null;
  let didRefine = false;

  if (payload.target === 'viewport' && metrics && tabId !== undefined) {
    await sleep(70);
    const afterMetrics = await queryTabMetrics(tabId);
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
        const refinedPos = computeWindowPosition(payload.alignment, refinedW, refinedH, workArea, customPos);
        updatedWin = await ext.windows.update(windowId, {
          width: refinedW,
          height: refinedH,
          ...(refinedPos ?? {}),
        });
        didRefine = true;
      }
    }
  }

  return { updatedWin, latestMetrics, afterMetricsForFallback, didRefine };
}

interface FinalizeResizeParams {
  payload: ResizePayload;
  ctx: LoadedResizeContext;
  prepared: PreparedResizeState;
  refinement: ViewportRefinementResult;
  updatedWin: chrome.windows.Window;
  preVerifyW?: number;
  preVerifyH?: number;
}

async function finalizeResizeResult(params: FinalizeResizeParams): Promise<CurrentDimensions> {
  const { payload, ctx, prepared, refinement, updatedWin, preVerifyW, preVerifyH } = params;
  let latestMetrics = refinement.latestMetrics;
  const postSessionUpdates: Record<string, unknown> = {};
  const sizeChangedDuringVerify =
    updatedWin.width !== preVerifyW || updatedWin.height !== preVerifyH;

  if (ctx.metrics && ctx.tab?.id !== undefined) {
    if (payload.target === 'window' || refinement.didRefine || sizeChangedDuringVerify) {
      latestMetrics =
        (await queryTabMetrics(ctx.tab.id)) ?? refinement.afterMetricsForFallback ?? latestMetrics;
    }
    if (
      latestMetrics &&
      ctx.win.type === 'normal' &&
      (!updatedWin.state || updatedWin.state === 'normal') &&
      updatedWin.width &&
      updatedWin.height
    ) {
      const finalOverhead = computeFrameOverhead(
        updatedWin.width,
        updatedWin.height,
        latestMetrics.innerWidth,
        latestMetrics.innerHeight,
        prepared.effectiveZoom
      );
      if (!areOverheadsEqual(prepared.lastKnownOverhead, finalOverhead)) {
        postSessionUpdates[SESSION_OVERHEAD_KEY] = finalOverhead;
      }
    }
  }

  await Promise.all([
    notifyTooltip(ctx.tab?.id, updatedWin.width, updatedWin.height),
    commitSessionChanges(postSessionUpdates),
  ]);

  const finalPageStatus = resolvePageStatus(ctx.tab?.url, latestMetrics !== null);
  const overflowMatchCount = sanitizeOverflowMatchCount(latestMetrics);

  return {
    windowId: updatedWin.id ?? ctx.windowId,
    windowWidth: updatedWin.width ?? 0,
    windowHeight: updatedWin.height ?? 0,
    viewportWidth: latestMetrics ? Math.round(latestMetrics.innerWidth) : null,
    viewportHeight: latestMetrics ? Math.round(latestMetrics.innerHeight) : null,
    zoom: prepared.effectiveZoom,
    autoZoomApplied: prepared.autoZoomApplied,
    screen: ctx.workArea,
    canUndo: prepared.canUndo,
    pageStatus: finalPageStatus,
    isRestrictedPage: finalPageStatus === 'restricted',
    horizontalOverflowPx: sanitizeOverflowPx(latestMetrics),
    overflowHighlightActive: latestMetrics ? Boolean(latestMetrics.overflowHighlightActive) : false,
    ...(overflowMatchCount !== undefined ? { overflowMatchCount } : {}),
  };
}

export async function applyResize(
  payload: ResizePayload,
  options?: ApplyResizeOptions
): Promise<CurrentDimensions> {
  const ctx = await loadResizeContext(payload, options);

  // 独立无标签栏弹窗（Pop-out）模式
  if (payload.popOut && ctx.tab?.id !== undefined) {
    return applyPopOutResize(payload, ctx, ctx.tab.id);
  }

  const prepared = await preparePreResizeSessionAndZoom(payload, ctx);
  const targetSize = computeTargetWindowSize(
    payload.width,
    payload.height,
    payload.target,
    { width: ctx.currentWidth, height: ctx.currentHeight },
    prepared.overhead,
    prepared.effectiveZoom
  );

  const customPos = { left: payload.left, top: payload.top };
  const pos = computeWindowPosition(
    payload.alignment,
    targetSize.width,
    targetSize.height,
    ctx.workArea,
    customPos
  );

  // 最大化或全屏态先恢复并等待 normal 态落定
  await ensureNormalWindowState(ctx.win);

  const updateInfo: chrome.windows.UpdateInfo = {
    width: targetSize.width,
    height: targetSize.height,
    ...(pos ?? {}),
  };
  let updatedWin = await ext.windows.update(ctx.windowId, updateInfo);

  // Viewport 模式执行一次精准微调
  const refinement = await refineViewportSize({
    payload,
    windowId: ctx.windowId,
    tabId: ctx.tab?.id,
    metrics: ctx.metrics,
    updatedWin,
    targetSize,
    effectiveZoom: prepared.effectiveZoom,
    workArea: ctx.workArea,
    customPos,
  });
  updatedWin = refinement.updatedWin;

  const preVerifyW = updatedWin.width;
  const preVerifyH = updatedWin.height;

  // 最终位置复验补调（彻底防止 Chrome 159 同帧 resize+move 丢弃坐标回落到左上角 0,0）
  updatedWin = await verifyAndCorrectPosition(ctx.windowId, payload.alignment, ctx.workArea, customPos);

  return finalizeResizeResult({
    payload,
    ctx,
    prepared,
    refinement,
    updatedWin,
    preVerifyW,
    preVerifyH,
  });
}
