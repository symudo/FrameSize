import { DEFAULT_OVERHEAD } from '../shared/defaults';
import { ext, getSessionStorage } from '../shared/ext';
import {
  computeAutoZoomForViewport,
  computeFrameOverhead,
  computeTargetWindowSize,
  computeWindowPosition,
  isValidWorkArea,
  resolveDisplayWorkAreaForWindow,
} from '../shared/geometry';
import { initializeStorageDefaults, loadAppData } from '../shared/storage';
import type {
  CurrentDimensions,
  FrameOverhead,
  ResizePayload,
  RuntimeMessage,
  ScreenWorkArea,
  SystemDisplayLike,
  ViewportMetrics,
} from '../shared/types';
import {
  WindowCommandCoordinator,
  type WindowCommandContext,
  type WindowCommandMode,
} from './concurrency';
import {
  clearAutoZoomOriginIfMatches,
  hasUndoHistory,
  popAutoZoomOrigin,
  popUndoSnapshot,
  pushUndoSnapshot,
  removeAutoZoomOrigin,
  removeUndoHistory,
  saveAutoZoomOrigin,
} from './session';

const SESSION_OVERHEAD_KEY = 'framesize_overhead_cache';
const SESSION_SCREEN_KEY = 'framesize_screen_cache';

const windowCoordinator = new WindowCommandCoordinator();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitStep(ms: number, ctx?: WindowCommandContext): Promise<boolean> {
  if (ctx) {
    return ctx.sleep(ms);
  }
  return sleep(ms).then(() => true);
}

async function resolveTargetWindowId(windowId?: number): Promise<number> {
  if (typeof windowId === 'number' && windowId >= 0) {
    return windowId;
  }
  const { win } = await getActiveWindowAndTab();
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }
  return win.id;
}

async function runWindowCommand(
  windowId: number | undefined,
  mode: WindowCommandMode,
  task: (resolvedWindowId: number, ctx: WindowCommandContext) => Promise<CurrentDimensions>,
  hintScreen?: ScreenWorkArea
): Promise<CurrentDimensions> {
  const resolvedWindowId = await resolveTargetWindowId(windowId);
  return windowCoordinator.run(
    resolvedWindowId,
    mode,
    (ctx) => task(resolvedWindowId, ctx),
    () => getCurrentDimensions(hintScreen, false, resolvedWindowId)
  );
}

async function getActiveWindowAndTab(windowId?: number): Promise<{
  win: chrome.windows.Window;
  tab: chrome.tabs.Tab | null;
}> {
  if (typeof windowId === 'number' && windowId >= 0) {
    try {
      const win = await ext.windows.get(windowId, { populate: true });
      const tab = win.tabs?.find((t) => t.active) ?? null;
      return { win, tab };
    } catch {
      // 指定窗口已关闭时回退到最近聚焦窗口
    }
  }
  try {
    const win = await ext.windows.getLastFocused({ populate: true, windowTypes: ['normal'] });
    if (win?.id !== undefined) {
      const tab = win.tabs?.find((t) => t.active) ?? null;
      return { win, tab };
    }
  } catch {
    // 某些环境若无普通窗口则不限 windowTypes 兜底
  }
  const win = await ext.windows.getLastFocused({ populate: true });
  const tab = win.tabs?.find((t) => t.active) ?? null;
  return { win, tab };
}

async function queryTabMetrics(tabId?: number): Promise<ViewportMetrics | null> {
  if (!tabId) return null;
  try {
    const res = await ext.tabs.sendMessage(tabId, {
      type: 'QUERY_PAGE_METRICS',
    } satisfies RuntimeMessage);
    if (res && typeof res.innerWidth === 'number' && typeof res.innerHeight === 'number') {
      return res as ViewportMetrics;
    }
  } catch {
    // chrome://, edge://, about:, 扩展商店或尚未注入内容脚本的页面会报错，静默降级
  }
  return null;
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

async function getCachedOverhead(): Promise<FrameOverhead> {
  try {
    const store = await getSessionStorage().get(SESSION_OVERHEAD_KEY);
    const val = store[SESSION_OVERHEAD_KEY] as FrameOverhead | undefined;
    if (val && typeof val.dx === 'number' && typeof val.dy === 'number') {
      return val;
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_OVERHEAD };
}

async function setCachedOverhead(overhead: FrameOverhead): Promise<void> {
  try {
    await getSessionStorage().set({ [SESSION_OVERHEAD_KEY]: overhead });
  } catch {
    // ignore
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

/**
 * 权威解析当前浏览器窗口所在显示器的逻辑工作区：
 * 1. Chromium（Chrome/Edge）优先使用 chrome.system.display（免疫网页 window.screen 伪装与多屏偏差）；
 * 2. Firefox 等环境回退到 Popup/页面上报的 window.screen（并做有效性校验）。
 */
async function resolveWorkArea(
  win: chrome.windows.Window,
  hintScreen?: ScreenWorkArea,
  metricsScreen?: ScreenWorkArea,
  zoom = 1
): Promise<ScreenWorkArea | undefined> {
  const [sysArea, cachedScreen] = await Promise.all([
    getSystemDisplayWorkArea(win),
    getCachedScreen(),
  ]);

  const pageSysDpr =
    metricsScreen?.systemDpr && zoom > 0
      ? Number((metricsScreen.systemDpr / zoom).toFixed(2))
      : undefined;
  const resolvedDpr =
    hintScreen?.systemDpr ??
    pageSysDpr ??
    cachedScreen?.systemDpr ??
    sysArea?.systemDpr;

  const baseArea =
    (isValidWorkArea(sysArea ?? undefined) ? sysArea! : undefined) ??
    (isValidWorkArea(hintScreen) ? hintScreen : undefined) ??
    (isValidWorkArea(metricsScreen) ? metricsScreen : undefined) ??
    cachedScreen;

  if (!baseArea) return undefined;

  const merged: ScreenWorkArea = {
    ...baseArea,
    systemDpr: resolvedDpr,
  };
  await setCachedScreen(merged);
  return merged;
}

/**
 * 退出最大化/全屏态并轮询确认窗口真正落定为 normal 态，
 * 避免 Chrome 159+ 在恢复动画未完成时忽略随后传入的 left/top 导致窗口落回 (0, 0)。
 */
async function ensureNormalWindowState(
  win: chrome.windows.Window,
  ctx?: WindowCommandContext
): Promise<boolean> {
  if (ctx?.isSuperseded()) {
    return false;
  }
  if (win.id === undefined || !win.state || win.state === 'normal') {
    return true;
  }
  await ext.windows.update(win.id, { state: 'normal' });
  for (let i = 0; i < 20; i++) {
    if (!(await waitStep(30, ctx)) || ctx?.isSuperseded()) {
      return false;
    }
    try {
      const check = await ext.windows.get(win.id);
      if (ctx?.isSuperseded()) {
        return false;
      }
      if (check.state === 'normal') {
        return waitStep(25, ctx);
      }
    } catch {
      return !ctx?.isSuperseded();
    }
  }
  return !ctx?.isSuperseded();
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
  customPos: { left?: number; top?: number },
  ctx?: WindowCommandContext
): Promise<chrome.windows.Window | null> {
  if (ctx?.isSuperseded()) {
    return null;
  }
  if (!(await waitStep(55, ctx)) || ctx?.isSuperseded()) {
    return null;
  }
  let actualWin = await ext.windows.get(windowId);
  if (ctx?.isSuperseded() || !alignment || alignment === 'keep') {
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
    if (ctx?.isSuperseded()) {
      return actualWin;
    }
    actualWin = await ext.windows.update(windowId, {
      left: expectedPos.left,
      top: expectedPos.top,
    });
    if (!(await waitStep(35, ctx)) || ctx?.isSuperseded()) {
      return actualWin;
    }
    const recheck = await ext.windows.get(windowId);
    if (ctx?.isSuperseded()) {
      return recheck;
    }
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

async function getCurrentDimensions(
  hintScreen?: ScreenWorkArea,
  autoZoomApplied = false,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  const [metrics, zoom, canUndo] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    hasUndoHistory(win.id),
  ]);

  const resolvedScreen = await resolveWorkArea(win, hintScreen, metrics?.screen, zoom);

  if (metrics && win.type === 'normal' && win.state === 'normal' && win.width && win.height) {
    const overhead = computeFrameOverhead(
      win.width,
      win.height,
      metrics.innerWidth,
      metrics.innerHeight,
      zoom
    );
    await setCachedOverhead(overhead);
  }

  return {
    windowId: win.id ?? -1,
    windowWidth: win.width ?? 0,
    windowHeight: win.height ?? 0,
    windowLeft: win.left ?? 0,
    windowTop: win.top ?? 0,
    windowState: win.state ?? 'normal',
    viewportWidth: metrics ? Math.round(metrics.innerWidth) : null,
    viewportHeight: metrics ? Math.round(metrics.innerHeight) : null,
    zoom,
    autoZoomApplied,
    screen: resolvedScreen,
    canUndo,
    isRestrictedPage: metrics === null,
  };
}

async function applyResize(
  payload: ResizePayload,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(payload.windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(payload.screen, false, win.id);
  }

  const [metrics, zoom, cachedOverhead] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    getCachedOverhead(),
  ]);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(payload.screen, false, win.id);
  }

  const workArea = await resolveWorkArea(win, payload.screen, metrics?.screen, zoom);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }

  const currentWidth = win.width ?? 1280;
  const currentHeight = win.height ?? 800;

  // 独立无标签栏弹窗（Pop-out）模式
  if (payload.popOut && tab?.id !== undefined) {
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
        if (!(await waitStep(100, ctx)) || ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, false, created.id);
        }
        const afterMetrics = await queryTabMetrics(tab.id);
        if (ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, false, created.id);
        }
        if (afterMetrics) {
          const createdWin = await ext.windows.get(created.id);
          if (ctx?.isSuperseded()) {
            return getCurrentDimensions(workArea, false, created.id);
          }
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
      if (!ctx?.isSuperseded()) {
        await verifyAndCorrectPosition(
          created.id,
          payload.alignment ?? 'center',
          workArea,
          {
            left: payload.left,
            top: payload.top,
          },
          ctx
        );
      }
    }

    return getCurrentDimensions(workArea);
  }

  // 记录撤销快照（含当前 zoom，便于撤销时同步恢复缩放）
  await pushUndoSnapshot(win, tab?.id, zoom);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }

  const { settings } = await loadAppData();
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }
  const isNormalState = !win.state || win.state === 'normal';
  const overhead: FrameOverhead =
    metrics && isNormalState && win.width && win.height
      ? computeFrameOverhead(win.width, win.height, metrics.innerWidth, metrics.innerHeight, zoom)
      : cachedOverhead;

  if (metrics && isNormalState && win.type === 'normal') {
    await setCachedOverhead(overhead);
  }

  // 超屏自动缩放模拟大屏 Viewport（例如 150% 缩放屏幕下测试 1920×1080）
  let effectiveZoom = zoom;
  let autoZoomApplied = false;
  if (tab?.id !== undefined) {
    const fitZoom =
      payload.target === 'viewport' && metrics && settings.autoZoomOversized
        ? computeAutoZoomForViewport(payload.width, payload.height, workArea, overhead)
        : null;

    if (fitZoom !== null) {
      await saveAutoZoomOrigin(tab.id, zoom);
      if (ctx?.isSuperseded()) {
        return getCurrentDimensions(workArea, false, win.id);
      }
      if (Math.abs(fitZoom - zoom) > 0.005) {
        const ok = await setTabZoomSafe(tab.id, fitZoom);
        if (ok) {
          if (!(await waitStep(40, ctx)) || ctx?.isSuperseded()) {
            return getCurrentDimensions(workArea, true, win.id);
          }
          effectiveZoom = await getTabZoom(tab.id);
          autoZoomApplied = true;
        }
      } else {
        autoZoomApplied = true;
      }
    } else {
      const originZoom = await popAutoZoomOrigin(tab.id);
      if (ctx?.isSuperseded()) {
        return getCurrentDimensions(workArea, false, win.id);
      }
      if (originZoom !== null && Math.abs(originZoom - zoom) > 0.005) {
        const ok = await setTabZoomSafe(tab.id, originZoom);
        if (ok) {
          if (!(await waitStep(40, ctx)) || ctx?.isSuperseded()) {
            return getCurrentDimensions(workArea, false, win.id);
          }
          effectiveZoom = await getTabZoom(tab.id);
        }
      }
    }
  }

  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, autoZoomApplied, win.id);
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
  if (!(await ensureNormalWindowState(win, ctx)) || ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, autoZoomApplied, win.id);
  }

  const updateInfo: chrome.windows.UpdateInfo = {
    width: targetSize.width,
    height: targetSize.height,
    ...(pos ?? {}),
  };
  let updatedWin = await ext.windows.update(win.id, updateInfo);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, autoZoomApplied, win.id);
  }

  // Viewport 模式执行一次精准微调
  if (payload.target === 'viewport' && metrics && tab?.id !== undefined) {
    if (!(await waitStep(70, ctx)) || ctx?.isSuperseded()) {
      return getCurrentDimensions(workArea, autoZoomApplied, win.id);
    }
    const afterMetrics = await queryTabMetrics(tab.id);
    if (ctx?.isSuperseded()) {
      return getCurrentDimensions(workArea, autoZoomApplied, win.id);
    }
    if (afterMetrics) {
      const actualW = Math.round(afterMetrics.innerWidth);
      const actualH = Math.round(afterMetrics.innerHeight);
      const errCssW = payload.width !== null ? payload.width - actualW : 0;
      const errCssH = payload.height !== null ? payload.height - actualH : 0;

      if (Math.abs(errCssW) > 1 || Math.abs(errCssH) > 1) {
        const refinedW = Math.max(
          200,
          Math.round((updatedWin.width ?? targetSize.width) + errCssW * effectiveZoom)
        );
        const refinedH = Math.max(
          200,
          Math.round((updatedWin.height ?? targetSize.height) + errCssH * effectiveZoom)
        );
        const refinedPos = computeWindowPosition(
          payload.alignment,
          refinedW,
          refinedH,
          workArea,
          customPos
        );
        if (ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, autoZoomApplied, win.id);
        }
        updatedWin = await ext.windows.update(win.id, {
          width: refinedW,
          height: refinedH,
          ...(refinedPos ?? {}),
        });
        if (ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, autoZoomApplied, win.id);
        }
      }

      if (win.type === 'normal' && updatedWin.width && updatedWin.height) {
        const finalMetrics = (await queryTabMetrics(tab.id)) ?? afterMetrics;
        if (ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, autoZoomApplied, win.id);
        }
        const finalOverhead = computeFrameOverhead(
          updatedWin.width,
          updatedWin.height,
          finalMetrics.innerWidth,
          finalMetrics.innerHeight,
          effectiveZoom
        );
        await setCachedOverhead(finalOverhead);
      }
    }
  }

  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, autoZoomApplied, win.id);
  }

  // 最终位置复验补调（彻底防止 Chrome 159 同帧 resize+move 丢弃坐标回落到左上角 0,0）
  const verifiedWin = await verifyAndCorrectPosition(
    win.id,
    payload.alignment,
    workArea,
    customPos,
    ctx
  );
  if (verifiedWin) {
    updatedWin = verifiedWin;
  }
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, autoZoomApplied, win.id);
  }

  await notifyTooltip(tab?.id, updatedWin.width, updatedWin.height);
  return getCurrentDimensions(workArea, autoZoomApplied, win.id);
}

async function rotateCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const current = await getCurrentDimensions(hintScreen, false, windowId);
  if (ctx?.isSuperseded()) {
    return current;
  }
  if (current.viewportWidth && current.viewportHeight) {
    return applyResize(
      {
        width: current.viewportHeight,
        height: current.viewportWidth,
        target: 'viewport',
        alignment: 'center',
        screen: hintScreen,
        windowId: current.windowId >= 0 ? current.windowId : windowId,
      },
      ctx
    );
  }
  return applyResize(
    {
      width: current.windowHeight,
      height: current.windowWidth,
      target: 'window',
      alignment: 'center',
      screen: hintScreen,
      windowId: current.windowId >= 0 ? current.windowId : windowId,
    },
    ctx
  );
}

async function centerCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(hintScreen, false, win.id);
  }
  const [metrics, zoom] = await Promise.all([queryTabMetrics(tab?.id), getTabZoom(tab?.id)]);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(hintScreen, false, win.id);
  }
  const workArea = await resolveWorkArea(win, hintScreen, metrics?.screen, zoom);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }

  await pushUndoSnapshot(win, tab?.id, zoom);
  if (!(await ensureNormalWindowState(win, ctx)) || ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }

  const cur = await ext.windows.get(win.id);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(workArea, false, win.id);
  }
  const pos = computeWindowPosition('center', cur.width ?? 1280, cur.height ?? 800, workArea);
  if (pos) {
    try {
      await ext.windows.update(win.id, { left: pos.left, top: pos.top });
    } catch {
      if (ctx?.isSuperseded()) {
        return getCurrentDimensions(workArea, false, win.id);
      }
      if (cur.state && cur.state !== 'normal') {
        if (!(await ensureNormalWindowState(cur, ctx)) || ctx?.isSuperseded()) {
          return getCurrentDimensions(workArea, false, win.id);
        }
      }
      await ext.windows.update(win.id, {
        left: pos.left,
        top: pos.top,
        width: cur.width,
        height: cur.height,
      });
    }
    if (!ctx?.isSuperseded()) {
      await verifyAndCorrectPosition(win.id, 'center', workArea, {}, ctx);
    }
  }
  return getCurrentDimensions(workArea, false, win.id);
}

async function resetCurrentTabZoom(
  hintScreen?: ScreenWorkArea,
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(hintScreen, false, win.id);
  }
  if (tab?.id !== undefined) {
    await setTabZoomSafe(tab.id, 1);
    await popAutoZoomOrigin(tab.id);
    await waitStep(40, ctx);
  }
  return getCurrentDimensions(hintScreen, false, win.id);
}

async function undoResize(
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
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
    await ensureNormalWindowState(win, ctx);
    const updated = await ext.windows.update(win.id, {
      width: snapshot.width,
      height: snapshot.height,
      left: snapshot.left,
      top: snapshot.top,
    });
    await verifyAndCorrectPosition(
      win.id,
      'custom',
      undefined,
      {
        left: snapshot.left,
        top: snapshot.top,
      },
      ctx
    );
    await notifyTooltip(tab?.id, updated.width, updated.height);
  }
  return getCurrentDimensions(undefined, false, win.id);
}

async function maximizeWindow(
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { win } = await getActiveWindowAndTab(windowId);
  if (win.id === undefined) throw new Error('No active browser window');
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(undefined, false, win.id);
  }
  await pushUndoSnapshot(win);
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(undefined, false, win.id);
  }
  const nextState: chrome.windows.windowStateEnum =
    win.state === 'maximized' ? 'normal' : 'maximized';
  await ext.windows.update(win.id, { state: nextState });
  return getCurrentDimensions(undefined, false, win.id);
}

async function applyPresetById(
  presetId: string,
  screen?: ScreenWorkArea,
  popOut?: boolean,
  windowId?: number,
  ctx?: WindowCommandContext
): Promise<CurrentDimensions> {
  const { presets } = await loadAppData();
  if (ctx?.isSuperseded()) {
    return getCurrentDimensions(screen, false, windowId);
  }
  const preset = presets.find((p) => p.id === presetId);
  if (!preset) {
    throw new Error(`Preset not found: ${presetId}`);
  }
  return applyResize(
    {
      width: preset.width,
      height: preset.height,
      target: preset.target,
      alignment: preset.alignment,
      left: preset.left,
      top: preset.top,
      screen,
      popOut,
      windowId,
    },
    ctx
  );
}

export async function handleMessage(
  message: RuntimeMessage,
  senderWindowId?: number
): Promise<unknown> {
  switch (message.type) {
    case 'GET_CURRENT_DIMENSIONS':
      return getCurrentDimensions(message.screen, false, message.windowId ?? senderWindowId);
    case 'APPLY_RESIZE':
      return runWindowCommand(
        message.payload.windowId ?? senderWindowId,
        'latest-wins',
        (winId, ctx) =>
          applyResize(
            {
              ...message.payload,
              windowId: winId,
            },
            ctx
          ),
        message.payload.screen
      );
    case 'APPLY_PRESET':
      return runWindowCommand(
        message.windowId ?? senderWindowId,
        'latest-wins',
        (winId, ctx) =>
          applyPresetById(message.presetId, message.screen, message.popOut, winId, ctx),
        message.screen
      );
    case 'ROTATE_WINDOW':
      return runWindowCommand(
        message.windowId ?? senderWindowId,
        'latest-wins',
        (winId, ctx) => rotateCurrentWindow(message.screen, winId, ctx),
        message.screen
      );
    case 'CENTER_WINDOW':
      return runWindowCommand(
        message.windowId ?? senderWindowId,
        'latest-wins',
        (winId, ctx) => centerCurrentWindow(message.screen, winId, ctx),
        message.screen
      );
    case 'RESET_ZOOM':
      return runWindowCommand(
        message.windowId ?? senderWindowId,
        'latest-wins',
        (winId, ctx) => resetCurrentTabZoom(message.screen, winId, ctx),
        message.screen
      );
    case 'UNDO_RESIZE':
      return runWindowCommand(message.windowId ?? senderWindowId, 'serial', (winId, ctx) =>
        undoResize(winId, ctx)
      );
    case 'MAXIMIZE_WINDOW':
      return runWindowCommand(message.windowId ?? senderWindowId, 'latest-wins', (winId, ctx) =>
        maximizeWindow(winId, ctx)
      );
    default:
      return null;
  }
}

if (ext?.runtime?.onInstalled) {
  ext.runtime.onInstalled.addListener(() => {
    void initializeStorageDefaults();
  });
}

if (ext?.tabs?.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId) => {
    void removeAutoZoomOrigin(tabId);
  });
}

if (ext?.windows?.onRemoved) {
  ext.windows.onRemoved.addListener((windowId) => {
    windowCoordinator.cancel(windowId);
    void removeUndoHistory(windowId);
  });
}

if (ext?.runtime?.onMessage) {
  ext.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }
    if (message.type === 'QUERY_PAGE_METRICS' || message.type === 'SHOW_TOOLTIP_HINT') {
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
}

if (ext?.commands?.onCommand) {
  ext.commands.onCommand.addListener(async (command) => {
    try {
      if (command === 'rotate-window') {
        await runWindowCommand(undefined, 'latest-wins', (winId, ctx) =>
          rotateCurrentWindow(undefined, winId, ctx)
        );
        return;
      }
      if (command === 'undo-resize') {
        await runWindowCommand(undefined, 'serial', (winId, ctx) => undoResize(winId, ctx));
        return;
      }
      if (command === 'center-window') {
        await runWindowCommand(undefined, 'latest-wins', (winId, ctx) =>
          centerCurrentWindow(undefined, winId, ctx)
        );
        return;
      }
      const match = /^apply-preset-(\d+)$/.exec(command);
      if (match) {
        const index = Number(match[1]) - 1;
        const { presets } = await loadAppData();
        const preset = presets[index];
        if (preset) {
          await runWindowCommand(undefined, 'latest-wins', (winId, ctx) =>
            applyPresetById(preset.id, undefined, undefined, winId, ctx)
          );
        }
      }
    } catch {
      // 快捷键在无普通窗口等极端场景下静默处理
    }
  });
}
