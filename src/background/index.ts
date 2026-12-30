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
  WindowSnapshot,
} from '../shared/types';

interface SessionState {
  overhead: FrameOverhead;
  hasOverhead: boolean;
  screen?: ScreenWorkArea;
  undoMap: Record<string, WindowSnapshot[]>;
  autoZoomMap: Record<string, number>;
}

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

const SESSION_HISTORY_KEY = 'framesize_undo_history';
const SESSION_OVERHEAD_KEY = 'framesize_overhead_cache';
const SESSION_SCREEN_KEY = 'framesize_screen_cache';
const SESSION_AUTO_ZOOM_KEY = 'framesize_auto_zoom_tabs';
const MAX_HISTORY_PER_WINDOW = 10;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    a.screenWidth === b.screenWidth &&
    a.screenHeight === b.screenHeight &&
    a.systemDpr === b.systemDpr
  );
}

function areOverheadsEqual(a: FrameOverhead | null, b: FrameOverhead): boolean {
  return a !== null && a.dx === b.dx && a.dy === b.dy;
}

async function readSessionState(): Promise<SessionState> {
  try {
    const store = await getSessionStorage().get([
      SESSION_OVERHEAD_KEY,
      SESSION_SCREEN_KEY,
      SESSION_HISTORY_KEY,
      SESSION_AUTO_ZOOM_KEY,
    ]);
    const rawOverhead = store[SESSION_OVERHEAD_KEY] as FrameOverhead | undefined;
    const hasOverhead =
      Boolean(rawOverhead) &&
      typeof rawOverhead?.dx === 'number' &&
      typeof rawOverhead?.dy === 'number';
    const rawScreen = store[SESSION_SCREEN_KEY] as ScreenWorkArea | undefined;
    const rawUndo = store[SESSION_HISTORY_KEY];
    const rawAutoZoom = store[SESSION_AUTO_ZOOM_KEY];

    return {
      overhead: hasOverhead ? rawOverhead! : { ...DEFAULT_OVERHEAD },
      hasOverhead,
      screen: isValidWorkArea(rawScreen) ? rawScreen : undefined,
      undoMap:
        rawUndo && typeof rawUndo === 'object'
          ? (rawUndo as Record<string, WindowSnapshot[]>)
          : {},
      autoZoomMap:
        rawAutoZoom && typeof rawAutoZoom === 'object'
          ? (rawAutoZoom as Record<string, number>)
          : {},
    };
  } catch {
    return {
      overhead: { ...DEFAULT_OVERHEAD },
      hasOverhead: false,
      screen: undefined,
      undoMap: {},
      autoZoomMap: {},
    };
  }
}

async function writeSessionUpdates(updates: Record<string, unknown>): Promise<void> {
  if (Object.keys(updates).length === 0) return;
  try {
    await getSessionStorage().set(updates);
  } catch {
    // ignore
  }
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

async function getAutoZoomMap(): Promise<Record<string, number>> {
  try {
    const store = await getSessionStorage().get(SESSION_AUTO_ZOOM_KEY);
    const map = store[SESSION_AUTO_ZOOM_KEY];
    if (map && typeof map === 'object') {
      return map as Record<string, number>;
    }
  } catch {
    // ignore
  }
  return {};
}

async function popAutoZoomOrigin(tabId: number): Promise<number | null> {
  const map = await getAutoZoomMap();
  const key = String(tabId);
  const prev = map[key];
  if (prev === undefined) return null;
  delete map[key];
  try {
    await getSessionStorage().set({ [SESSION_AUTO_ZOOM_KEY]: map });
  } catch {
    // ignore
  }
  return prev;
}

async function getUndoMap(): Promise<Record<string, WindowSnapshot[]>> {
  try {
    const store = await getSessionStorage().get(SESSION_HISTORY_KEY);
    const map = store[SESSION_HISTORY_KEY];
    if (map && typeof map === 'object') {
      return map as Record<string, WindowSnapshot[]>;
    }
  } catch {
    // ignore
  }
  return {};
}

function appendUndoSnapshot(
  undoMap: Record<string, WindowSnapshot[]>,
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): { changed: boolean; canUndo: boolean } {
  if (win.id === undefined) return { changed: false, canUndo: false };
  const snapshot: WindowSnapshot = {
    width: win.width ?? 1280,
    height: win.height ?? 800,
    left: win.left ?? 0,
    top: win.top ?? 0,
    state: win.state ?? 'normal',
    tabId,
    zoom,
  };
  const key = String(win.id);
  const stack = Array.isArray(undoMap[key]) ? undoMap[key] : [];
  const last = stack[stack.length - 1];
  if (
    last &&
    last.width === snapshot.width &&
    last.height === snapshot.height &&
    last.left === snapshot.left &&
    last.top === snapshot.top &&
    last.state === snapshot.state &&
    last.zoom === snapshot.zoom
  ) {
    return { changed: false, canUndo: stack.length > 0 };
  }
  stack.push(snapshot);
  if (stack.length > MAX_HISTORY_PER_WINDOW) {
    stack.shift();
  }
  undoMap[key] = stack;
  return { changed: true, canUndo: stack.length > 0 };
}

async function pushUndoSnapshot(
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): Promise<void> {
  if (win.id === undefined) return;
  const map = await getUndoMap();
  const { changed } = appendUndoSnapshot(map, win, tabId, zoom);
  if (!changed) return;
  try {
    await getSessionStorage().set({ [SESSION_HISTORY_KEY]: map });
  } catch {
    // ignore
  }
}

async function popUndoSnapshot(windowId: number): Promise<WindowSnapshot | null> {
  const map = await getUndoMap();
  const key = String(windowId);
  const stack = Array.isArray(map[key]) ? map[key] : [];
  const snap = stack.pop() ?? null;
  map[key] = stack;
  try {
    await getSessionStorage().set({ [SESSION_HISTORY_KEY]: map });
  } catch {
    // ignore
  }
  return snap;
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

export async function getCurrentDimensions(
  hintScreen?: ScreenWorkArea,
  autoZoomApplied = false,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  const [metrics, zoom, sysArea, sessionState] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    getSystemDisplayWorkArea(win),
    readSessionState(),
  ]);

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

  await writeSessionUpdates(sessionUpdates);

  const undoStack = win.id !== undefined ? sessionState.undoMap[String(win.id)] : undefined;
  const canUndo = Array.isArray(undoStack) && undoStack.length > 0;
  const pageStatus = resolvePageStatus(tab?.url, metrics !== null);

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
    pageStatus,
    isRestrictedPage: pageStatus === 'restricted',
  };
}

export async function applyResize(
  payload: ResizePayload,
  options?: ApplyResizeOptions
): Promise<CurrentDimensions> {
  const preloaded = options?.preloaded;
  const { win, tab } = preloaded
    ? { win: preloaded.win, tab: preloaded.tab }
    : await getActiveWindowAndTab(payload.windowId);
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
        readSessionState(),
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

    return getCurrentDimensions(workArea);
  }

  const preSessionUpdates: Record<string, unknown> = {};
  if (workArea && isValidWorkArea(workArea) && !areWorkAreasEqual(workArea, sessionState.screen)) {
    preSessionUpdates[SESSION_SCREEN_KEY] = workArea;
  }

  // 记录撤销快照（含当前 zoom，便于撤销时同步恢复缩放）
  const undoResult = appendUndoSnapshot(sessionState.undoMap, win, tab?.id, zoom);
  if (undoResult.changed) {
    preSessionUpdates[SESSION_HISTORY_KEY] = sessionState.undoMap;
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

    const tabKey = String(tab.id);
    if (fitZoom !== null) {
      if (sessionState.autoZoomMap[tabKey] === undefined) {
        sessionState.autoZoomMap[tabKey] = zoom;
        preSessionUpdates[SESSION_AUTO_ZOOM_KEY] = sessionState.autoZoomMap;
      }
      if (Math.abs(fitZoom - zoom) > 0.005) {
        pendingZoomTarget = fitZoom;
        markAutoZoomOnSuccess = true;
      } else {
        autoZoomApplied = true;
      }
    } else if (sessionState.autoZoomMap[tabKey] !== undefined) {
      const originZoom = sessionState.autoZoomMap[tabKey];
      delete sessionState.autoZoomMap[tabKey];
      preSessionUpdates[SESSION_AUTO_ZOOM_KEY] = sessionState.autoZoomMap;
      if (Math.abs(originZoom - zoom) > 0.005) {
        pendingZoomTarget = originZoom;
      }
    }
  }

  // 合并提交所有 resize 前会话存储写入（确保 autoZoom 原始值在 setTabZoom 之前落盘）
  await writeSessionUpdates(preSessionUpdates);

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
    writeSessionUpdates(postSessionUpdates),
  ]);

  const finalPageStatus = resolvePageStatus(tab?.url, latestMetrics !== null);

  return {
    windowId: updatedWin.id ?? win.id,
    windowWidth: updatedWin.width ?? 0,
    windowHeight: updatedWin.height ?? 0,
    windowLeft: updatedWin.left ?? 0,
    windowTop: updatedWin.top ?? 0,
    windowState: updatedWin.state ?? 'normal',
    viewportWidth: latestMetrics ? Math.round(latestMetrics.innerWidth) : null,
    viewportHeight: latestMetrics ? Math.round(latestMetrics.innerHeight) : null,
    zoom: effectiveZoom,
    autoZoomApplied,
    screen: workArea,
    canUndo,
    pageStatus: finalPageStatus,
    isRestrictedPage: finalPageStatus === 'restricted',
  };
}

export async function rotateCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }

  const [metrics, zoom, sysArea, sessionState, settings] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
    getSystemDisplayWorkArea(win),
    readSessionState(),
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
  const { win, tab } = await getActiveWindowAndTab(windowId);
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
  const { win, tab } = await getActiveWindowAndTab(windowId);
  if (tab?.id !== undefined) {
    await setTabZoomSafe(tab.id, 1);
    await popAutoZoomOrigin(tab.id);
    await sleep(40);
  }
  return getCurrentDimensions(hintScreen, false, win.id);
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
  const { win, tab } = await getActiveWindowAndTab(windowId);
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
    await popAutoZoomOrigin(snapshot.tabId);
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
  const { win } = await getActiveWindowAndTab(windowId);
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
    void popAutoZoomOrigin(tabId);
  });
}

if (ext.windows?.onRemoved) {
  ext.windows.onRemoved.addListener(async (windowId) => {
    const map = await getUndoMap();
    const key = String(windowId);
    if (key in map) {
      delete map[key];
      try {
        await getSessionStorage().set({ [SESSION_HISTORY_KEY]: map });
      } catch {
        // ignore
      }
    }
  });
}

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

if (ext.commands?.onCommand) {
  ext.commands.onCommand.addListener(async (command) => {
    try {
      if (command === 'rotate-window') {
        await rotateCurrentWindow();
        return;
      }
      if (command === 'undo-resize') {
        await undoResize();
        return;
      }
      if (command === 'center-window') {
        await centerCurrentWindow();
        return;
      }
      const match = /^apply-preset-(\d+)$/.exec(command);
      if (match) {
        const index = Number(match[1]) - 1;
        const { presets, settings } = await loadAppData();
        const preset = presets[index];
        if (preset) {
          await applyPreset(preset, { settings });
        }
      }
    } catch {
      // 快捷键在无普通窗口等极端场景下静默处理
    }
  });
}
