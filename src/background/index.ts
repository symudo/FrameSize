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

interface PreloadedResizeContext {
  win?: chrome.windows.Window;
  tab?: chrome.tabs.Tab | null;
  metrics?: ViewportMetrics | null;
  zoom?: number;
  cachedOverhead?: FrameOverhead;
  displays?: SystemDisplayLike[] | null;
  cachedScreen?: ScreenWorkArea;
  workArea?: ScreenWorkArea;
  settings?: Settings;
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

async function getSystemDisplayInfo(): Promise<SystemDisplayLike[] | null> {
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
    return Array.isArray(displays) && displays.length > 0 ? displays : null;
  } catch {
    return null;
  }
}

async function getSessionValues(keys: string[]): Promise<Record<string, unknown>> {
  if (keys.length === 0) return {};
  try {
    return await getSessionStorage().get(keys);
  } catch {
    return {};
  }
}

async function setSessionValues(values: Record<string, unknown>): Promise<void> {
  if (Object.keys(values).length === 0) return;
  try {
    await getSessionStorage().set(values);
  } catch {
    // ignore
  }
}

function parseCachedOverhead(val: unknown): FrameOverhead {
  if (
    val &&
    typeof val === 'object' &&
    typeof (val as FrameOverhead).dx === 'number' &&
    typeof (val as FrameOverhead).dy === 'number'
  ) {
    return val as FrameOverhead;
  }
  return { ...DEFAULT_OVERHEAD };
}

function parseCachedScreen(val: unknown): ScreenWorkArea | undefined {
  return isValidWorkArea(val as ScreenWorkArea | undefined) ? (val as ScreenWorkArea) : undefined;
}

/**
 * 权威解析当前浏览器窗口所在显示器的逻辑工作区：
 * 1. Chromium（Chrome/Edge）优先使用 chrome.system.display（免疫网页 window.screen 伪装与多屏偏差）；
 * 2. Firefox 等环境回退到 Popup/页面上报的 window.screen（并做有效性校验）。
 */
function computeWorkArea(
  win: chrome.windows.Window,
  displays: SystemDisplayLike[] | null,
  cachedScreen?: ScreenWorkArea,
  hintScreen?: ScreenWorkArea,
  metricsScreen?: ScreenWorkArea,
  zoom = 1
): ScreenWorkArea | undefined {
  const sysArea = displays ? resolveDisplayWorkAreaForWindow(displays, win) : null;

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

  return {
    ...baseArea,
    systemDpr: resolvedDpr,
  };
}

function buildCurrentDimensions(
  win: chrome.windows.Window,
  metrics: ViewportMetrics | null,
  zoom: number,
  screen: ScreenWorkArea | undefined,
  autoZoomApplied: boolean,
  canUndo: boolean
): CurrentDimensions {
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
    screen,
    canUndo,
    isRestrictedPage: metrics === null,
  };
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

async function saveAutoZoomOrigin(tabId: number, originalZoom: number): Promise<void> {
  const map = await getAutoZoomMap();
  const key = String(tabId);
  if (map[key] === undefined) {
    map[key] = originalZoom;
    try {
      await getSessionStorage().set({ [SESSION_AUTO_ZOOM_KEY]: map });
    } catch {
      // ignore
    }
  }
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

async function pushUndoSnapshot(
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): Promise<void> {
  if (win.id === undefined) return;
  const snapshot: WindowSnapshot = {
    width: win.width ?? 1280,
    height: win.height ?? 800,
    left: win.left ?? 0,
    top: win.top ?? 0,
    state: win.state ?? 'normal',
    tabId,
    zoom,
  };
  const map = await getUndoMap();
  const key = String(win.id);
  const stack = Array.isArray(map[key]) ? map[key] : [];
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
    return;
  }
  stack.push(snapshot);
  if (stack.length > MAX_HISTORY_PER_WINDOW) {
    stack.shift();
  }
  map[key] = stack;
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

function hasUndoHistoryInMap(
  rawMap: unknown,
  windowId?: number
): boolean {
  if (windowId === undefined || !rawMap || typeof rawMap !== 'object') return false;
  const stack = (rawMap as Record<string, WindowSnapshot[]>)[String(windowId)];
  return Array.isArray(stack) && stack.length > 0;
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
  const [{ win, tab }, displays, sessionData] = await Promise.all([
    getActiveWindowAndTab(windowId),
    getSystemDisplayInfo(),
    getSessionValues([SESSION_HISTORY_KEY, SESSION_SCREEN_KEY]),
  ]);
  const [metrics, zoom] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
  ]);

  const cachedScreen = parseCachedScreen(sessionData[SESSION_SCREEN_KEY]);
  const canUndo = hasUndoHistoryInMap(sessionData[SESSION_HISTORY_KEY], win.id);
  const resolvedScreen = computeWorkArea(win, displays, cachedScreen, hintScreen, metrics?.screen, zoom);

  const sessionWrites: Record<string, unknown> = {};
  if (isValidWorkArea(resolvedScreen)) {
    sessionWrites[SESSION_SCREEN_KEY] = resolvedScreen;
  }
  if (metrics && win.type === 'normal' && win.state === 'normal' && win.width && win.height) {
    sessionWrites[SESSION_OVERHEAD_KEY] = computeFrameOverhead(
      win.width,
      win.height,
      metrics.innerWidth,
      metrics.innerHeight,
      zoom
    );
  }
  await setSessionValues(sessionWrites);

  return buildCurrentDimensions(win, metrics, zoom, resolvedScreen, autoZoomApplied, canUndo);
}

export async function applyResize(
  payload: ResizePayload,
  preloaded?: PreloadedResizeContext
): Promise<CurrentDimensions> {
  const sessionKeysToFetch: string[] = [];
  if (!preloaded?.cachedOverhead) {
    sessionKeysToFetch.push(SESSION_OVERHEAD_KEY);
  }
  if (!preloaded?.workArea && preloaded?.cachedScreen === undefined) {
    sessionKeysToFetch.push(SESSION_SCREEN_KEY);
  }

  const [{ win, tab }, displays, sessionData, loadedSettings] = await Promise.all([
    preloaded?.win
      ? Promise.resolve({ win: preloaded.win, tab: preloaded.tab ?? null })
      : getActiveWindowAndTab(payload.windowId),
    preloaded?.workArea
      ? Promise.resolve(null)
      : preloaded && 'displays' in preloaded
        ? Promise.resolve(preloaded.displays ?? null)
        : getSystemDisplayInfo(),
    getSessionValues(sessionKeysToFetch),
    !payload.popOut && !preloaded?.settings
      ? loadSettings()
      : Promise.resolve(preloaded?.settings),
  ]);

  if (win.id === undefined) {
    throw new Error('No active browser window');
  }

  const [metrics, zoom] = await Promise.all([
    preloaded && 'metrics' in preloaded
      ? Promise.resolve(preloaded.metrics ?? null)
      : queryTabMetrics(tab?.id),
    preloaded?.zoom !== undefined
      ? Promise.resolve(preloaded.zoom)
      : getTabZoom(tab?.id),
  ]);

  const cachedOverhead =
    preloaded?.cachedOverhead ?? parseCachedOverhead(sessionData[SESSION_OVERHEAD_KEY]);
  const cachedScreen =
    preloaded?.cachedScreen ?? parseCachedScreen(sessionData[SESSION_SCREEN_KEY]);
  const workArea =
    preloaded?.workArea ??
    computeWorkArea(win, displays, cachedScreen, payload.screen, metrics?.screen, zoom);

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

    const screenWritePromise = isValidWorkArea(workArea)
      ? setSessionValues({ [SESSION_SCREEN_KEY]: workArea })
      : Promise.resolve();

    const created = await ext.windows.create({
      tabId: tab.id,
      type: 'popup',
      width: initialSize.width,
      height: initialSize.height,
      ...(pos ?? {}),
      focused: true,
    });

    if (created?.id !== undefined) {
      let popOutAfterMetrics: ViewportMetrics | null = null;
      let popOutDidRefine = false;
      let popOutSizeRef = { width: created.width, height: created.height };

      if (payload.target === 'viewport') {
        await sleep(100);
        const [afterMetrics, createdWin] = await Promise.all([
          queryTabMetrics(tab.id),
          ext.windows.get(created.id),
        ]);
        popOutAfterMetrics = afterMetrics;
        popOutSizeRef = { width: createdWin.width, height: createdWin.height };
        if (afterMetrics) {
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
            const refinedWin = await ext.windows.update(created.id, corrected);
            popOutDidRefine = true;
            popOutSizeRef = { width: refinedWin.width, height: refinedWin.height };
          }
        }
      }

      const finalWin = await verifyAndCorrectPosition(
        created.id,
        payload.alignment ?? 'center',
        workArea,
        {
          left: payload.left,
          top: payload.top,
        }
      );

      const canReusePopOutMetrics =
        popOutAfterMetrics !== null &&
        !popOutDidRefine &&
        finalWin.width === popOutSizeRef.width &&
        finalWin.height === popOutSizeRef.height;

      const [finalMetrics] = await Promise.all([
        canReusePopOutMetrics
          ? Promise.resolve(popOutAfterMetrics)
          : metrics === null
            ? Promise.resolve(null)
            : queryTabMetrics(tab.id),
        screenWritePromise,
      ]);

      return buildCurrentDimensions(finalWin, finalMetrics, zoom, workArea, false, false);
    }

    await screenWritePromise;
    return getCurrentDimensions(workArea);
  }

  const settings = loadedSettings ?? (await loadSettings());
  const isNormalState = !win.state || win.state === 'normal';
  const overhead: FrameOverhead =
    metrics && isNormalState && win.width && win.height
      ? computeFrameOverhead(win.width, win.height, metrics.innerWidth, metrics.innerHeight, zoom)
      : cachedOverhead;

  const preSessionWrites: Record<string, unknown> = {};
  if (isValidWorkArea(workArea)) {
    preSessionWrites[SESSION_SCREEN_KEY] = workArea;
  }
  const wrotePreOverhead = Boolean(metrics && isNormalState && win.type === 'normal');
  if (wrotePreOverhead) {
    preSessionWrites[SESSION_OVERHEAD_KEY] = overhead;
  }

  // 并行执行互不依赖的会话写入（撤销快照、屏幕/边框缓存）与窗口退出最大化态
  const undoPromise = pushUndoSnapshot(win, tab?.id, zoom);
  const preSessionWritePromise = setSessionValues(preSessionWrites);
  const normalStatePromise = ensureNormalWindowState(win);

  // 超屏自动缩放模拟大屏 Viewport（例如 150% 缩放屏幕下测试 1920×1080）
  let effectiveZoom = zoom;
  let autoZoomApplied = false;
  let autoZoomWritePromise: Promise<void> = Promise.resolve();
  if (tab?.id !== undefined) {
    const fitZoom =
      payload.target === 'viewport' && metrics && settings.autoZoomOversized
        ? computeAutoZoomForViewport(payload.width, payload.height, workArea, overhead)
        : null;

    if (fitZoom !== null) {
      autoZoomWritePromise = saveAutoZoomOrigin(tab.id, zoom);
      if (Math.abs(fitZoom - zoom) > 0.005) {
        const ok = await setTabZoomSafe(tab.id, fitZoom);
        if (ok) {
          await sleep(40);
          effectiveZoom = await getTabZoom(tab.id);
          autoZoomApplied = true;
        }
      } else {
        autoZoomApplied = true;
      }
    } else {
      const originZoom = await popAutoZoomOrigin(tab.id);
      if (originZoom !== null && Math.abs(originZoom - zoom) > 0.005) {
        const ok = await setTabZoomSafe(tab.id, originZoom);
        if (ok) {
          await sleep(40);
          effectiveZoom = await getTabZoom(tab.id);
        }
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

  // 确保最大化或全屏态已恢复为 normal 态再执行 resize
  await normalStatePromise;

  const updateInfo: chrome.windows.UpdateInfo = {
    width: targetSize.width,
    height: targetSize.height,
    ...(pos ?? {}),
  };
  let updatedWin = await ext.windows.update(win.id, updateInfo);

  // Viewport 模式执行一次精准微调
  let afterMetrics: ViewportMetrics | null = null;
  let didRefine = false;
  if (payload.target === 'viewport' && metrics && tab?.id !== undefined) {
    await sleep(70);
    afterMetrics = await queryTabMetrics(tab.id);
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

  // 最终位置复验补调（彻底防止 Chrome 159 同帧 resize+move 丢弃坐标回落到左上角 0,0）
  const finalWin = await verifyAndCorrectPosition(win.id, payload.alignment, workArea, customPos);

  const canReuseAfterMetrics =
    afterMetrics !== null &&
    !didRefine &&
    finalWin.width === updatedWin.width &&
    finalWin.height === updatedWin.height;

  const [finalMetrics] = await Promise.all([
    canReuseAfterMetrics
      ? Promise.resolve(afterMetrics)
      : metrics === null || tab?.id === undefined
        ? Promise.resolve(null)
        : queryTabMetrics(tab.id),
    notifyTooltip(tab?.id, finalWin.width, finalWin.height),
    undoPromise,
    preSessionWritePromise,
    autoZoomWritePromise,
  ]);

  if (
    finalMetrics &&
    finalWin.type === 'normal' &&
    (!finalWin.state || finalWin.state === 'normal') &&
    finalWin.width &&
    finalWin.height
  ) {
    const finalOverhead = computeFrameOverhead(
      finalWin.width,
      finalWin.height,
      finalMetrics.innerWidth,
      finalMetrics.innerHeight,
      effectiveZoom
    );
    if (
      !wrotePreOverhead ||
      finalOverhead.dx !== overhead.dx ||
      finalOverhead.dy !== overhead.dy
    ) {
      await setSessionValues({ [SESSION_OVERHEAD_KEY]: finalOverhead });
    }
  }

  return buildCurrentDimensions(finalWin, finalMetrics, effectiveZoom, workArea, autoZoomApplied, true);
}

export async function rotateCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const [{ win, tab }, displays, sessionData, settings] = await Promise.all([
    getActiveWindowAndTab(windowId),
    getSystemDisplayInfo(),
    getSessionValues([SESSION_OVERHEAD_KEY, SESSION_SCREEN_KEY]),
    loadSettings(),
  ]);
  const [metrics, zoom] = await Promise.all([
    queryTabMetrics(tab?.id),
    getTabZoom(tab?.id),
  ]);

  const cachedOverhead = parseCachedOverhead(sessionData[SESSION_OVERHEAD_KEY]);
  const cachedScreen = parseCachedScreen(sessionData[SESSION_SCREEN_KEY]);
  const workArea = computeWorkArea(win, displays, cachedScreen, hintScreen, metrics?.screen, zoom);
  const preloaded: PreloadedResizeContext = {
    win,
    tab,
    metrics,
    zoom,
    cachedOverhead,
    displays,
    cachedScreen,
    workArea,
    settings,
  };

  const vpW = metrics ? Math.round(metrics.innerWidth) : null;
  const vpH = metrics ? Math.round(metrics.innerHeight) : null;
  const targetWindowId = win.id !== undefined && win.id >= 0 ? win.id : windowId;

  if (vpW && vpH) {
    return applyResize(
      {
        width: vpH,
        height: vpW,
        target: 'viewport',
        alignment: 'center',
        screen: hintScreen,
        windowId: targetWindowId,
      },
      preloaded
    );
  }
  return applyResize(
    {
      width: win.height ?? 0,
      height: win.width ?? 0,
      target: 'window',
      alignment: 'center',
      screen: hintScreen,
      windowId: targetWindowId,
    },
    preloaded
  );
}

async function centerCurrentWindow(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const [{ win, tab }, displays, sessionData] = await Promise.all([
    getActiveWindowAndTab(windowId),
    getSystemDisplayInfo(),
    getSessionValues([SESSION_SCREEN_KEY]),
  ]);
  if (win.id === undefined) {
    throw new Error('No active browser window');
  }
  const [metrics, zoom] = await Promise.all([queryTabMetrics(tab?.id), getTabZoom(tab?.id)]);
  const cachedScreen = parseCachedScreen(sessionData[SESSION_SCREEN_KEY]);
  const workArea = computeWorkArea(win, displays, cachedScreen, hintScreen, metrics?.screen, zoom);

  const undoPromise = pushUndoSnapshot(win, tab?.id, zoom);
  const screenWritePromise = isValidWorkArea(workArea)
    ? setSessionValues({ [SESSION_SCREEN_KEY]: workArea })
    : Promise.resolve();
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
  await Promise.all([undoPromise, screenWritePromise]);
  return getCurrentDimensions(workArea, false, win.id);
}

async function resetCurrentTabZoom(
  hintScreen?: ScreenWorkArea,
  windowId?: number
): Promise<CurrentDimensions> {
  const { win, tab } = await getActiveWindowAndTab(windowId);
  if (tab?.id !== undefined) {
    await Promise.all([setTabZoomSafe(tab.id, 1), popAutoZoomOrigin(tab.id)]);
    await sleep(40);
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
    await Promise.all([
      setTabZoomSafe(snapshot.tabId, snapshot.zoom),
      popAutoZoomOrigin(snapshot.tabId),
    ]);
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

async function applyPreset(
  preset: Preset,
  options?: {
    screen?: ScreenWorkArea;
    popOut?: boolean;
    windowId?: number;
    preloaded?: PreloadedResizeContext;
  }
): Promise<CurrentDimensions> {
  return applyResize(
    {
      width: preset.width,
      height: preset.height,
      target: preset.target,
      alignment: preset.alignment,
      left: preset.left,
      top: preset.top,
      screen: options?.screen,
      popOut: options?.popOut,
      windowId: options?.windowId,
    },
    options?.preloaded
  );
}

export async function applyPresetById(
  presetId: string,
  screen?: ScreenWorkArea,
  popOut?: boolean,
  windowId?: number
): Promise<CurrentDimensions> {
  const [{ presets, settings }, winTab, displays, sessionData] = await Promise.all([
    loadAppData(),
    getActiveWindowAndTab(windowId),
    getSystemDisplayInfo(),
    getSessionValues([SESSION_OVERHEAD_KEY, SESSION_SCREEN_KEY]),
  ]);
  const preset = presets.find((p) => p.id === presetId);
  if (!preset) {
    throw new Error(`Preset not found: ${presetId}`);
  }
  return applyPreset(preset, {
    screen,
    popOut,
    windowId,
    preloaded: {
      win: winTab.win,
      tab: winTab.tab,
      displays,
      cachedOverhead: parseCachedOverhead(sessionData[SESSION_OVERHEAD_KEY]),
      cachedScreen: parseCachedScreen(sessionData[SESSION_SCREEN_KEY]),
      settings,
    },
  });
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
    case 'UNDO_RESIZE':
      return undoResize(message.windowId ?? senderWindowId);
    case 'MAXIMIZE_WINDOW':
      return maximizeWindow(message.windowId ?? senderWindowId);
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
    void popAutoZoomOrigin(tabId);
  });
}

if (ext?.windows?.onRemoved) {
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
        const [{ presets, settings }, winTab, displays, sessionData] = await Promise.all([
          loadAppData(),
          getActiveWindowAndTab(),
          getSystemDisplayInfo(),
          getSessionValues([SESSION_OVERHEAD_KEY, SESSION_SCREEN_KEY]),
        ]);
        const preset = presets[index];
        if (preset) {
          await applyPreset(preset, {
            preloaded: {
              win: winTab.win,
              tab: winTab.tab,
              displays,
              cachedOverhead: parseCachedOverhead(sessionData[SESSION_OVERHEAD_KEY]),
              cachedScreen: parseCachedScreen(sessionData[SESSION_SCREEN_KEY]),
              settings,
            },
          });
        }
      }
    } catch {
      // 快捷键在无普通窗口等极端场景下静默处理
    }
  });
}
