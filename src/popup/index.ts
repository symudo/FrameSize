import {
  CATALOG_CATEGORIES,
  filterPresets,
  type CatalogCategory,
} from '../shared/catalog';
import { ext } from '../shared/ext';
import { getBreakpointBadge } from '../shared/geometry';
import { createTranslator, type I18nKey } from '../shared/i18n';
import { createDeviceIcon, createUiIcon, setIconContent } from '../shared/icons';
import { loadAppData, savePresets } from '../shared/storage';
import type {
  CurrentDimensions,
  Preset,
  ResizeTarget,
  RuntimeMessage,
  ScreenWorkArea,
  Settings,
} from '../shared/types';

let presets: Preset[] = [];
let settings!: Settings;
let currentDims: CurrentDimensions | null = null;
let customTarget: ResizeTarget = 'viewport';
let kbdFocusIndex = -1;
let popupSearchQuery = '';
let popupCategory: CatalogCategory = 'all';
let popupWindowId: number | undefined;
let t: (key: I18nKey) => string = createTranslator('auto');
let toastTimer: number | null = null;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

async function getPopupWindowId(): Promise<number | undefined> {
  if (typeof popupWindowId === 'number' && popupWindowId >= 0) {
    return popupWindowId;
  }
  try {
    const win = await ext.windows.getCurrent();
    if (typeof win?.id === 'number' && win.id >= 0) {
      popupWindowId = win.id;
      return popupWindowId;
    }
  } catch {
    // ignore
  }
  return undefined;
}

function showErrorToast(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('[FrameSize]', err);
  showToast(msg || 'Operation failed');
}

function getPopupScreenWorkArea(): ScreenWorkArea {
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
  return {
    availLeft: typeof scr.availLeft === 'number' ? scr.availLeft : 0,
    availTop: typeof scr.availTop === 'number' ? scr.availTop : 0,
    availWidth: scr.availWidth || 1920,
    availHeight: scr.availHeight || 1080,
    screenWidth: scr.width || undefined,
    screenHeight: scr.height || undefined,
    systemDpr: window.devicePixelRatio || 1,
  };
}

async function sendBg<T>(message: RuntimeMessage): Promise<T> {
  const res = (await ext.runtime.sendMessage(message)) as {
    ok: boolean;
    data?: T;
    error?: string;
  };
  if (!res?.ok) {
    throw new Error(res?.error || 'Background error');
  }
  return res.data as T;
}

function showToast(text: string): void {
  const el = $<HTMLDivElement>('toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('show');
    toastTimer = null;
  }, 1800);
}

function formatPresetDims(p: Preset): string {
  const w = p.width !== null ? String(p.width) : 'Auto';
  const h = p.height !== null ? String(p.height) : 'Auto';
  return `${w} × ${h}`;
}

function isPresetMatchingCurrent(p: Preset): boolean {
  if (!currentDims) return false;
  const curW = p.target === 'viewport' ? currentDims.viewportWidth : currentDims.windowWidth;
  const curH = p.target === 'viewport' ? currentDims.viewportHeight : currentDims.windowHeight;
  if (curW === null || curH === null) return false;

  const wMatch = p.width === null || Math.abs(p.width - curW) <= 2;
  const hMatch = p.height === null || Math.abs(p.height - curH) <= 2;
  return wMatch && hMatch;
}

function updateMetricsUI(dims: CurrentDimensions): void {
  currentDims = dims;
  const vpEl = $<HTMLSpanElement>('val-viewport');
  const winEl = $<HTMLSpanElement>('val-window');
  const banner = $<HTMLDivElement>('restricted-banner');
  const undoBtn = $<HTMLButtonElement>('btn-undo');

  vpEl.textContent =
    dims.viewportWidth && dims.viewportHeight
      ? `${dims.viewportWidth} × ${dims.viewportHeight}`
      : '— × —';
  winEl.textContent = `${dims.windowWidth} × ${dims.windowHeight}`;

  const bpPill = $<HTMLSpanElement>('bp-pill');
  const bp = dims.isRestrictedPage
    ? null
    : getBreakpointBadge(dims.viewportWidth, settings.breakpointPreset);
  bpPill.textContent = bp ?? '';
  bpPill.classList.toggle('hidden', !bp);

  const zoomPill = $<HTMLButtonElement>('zoom-pill');
  const zoomPct = Math.round(dims.zoom * 100);
  zoomPill.textContent = `${zoomPct}%`;
  zoomPill.title = t('resetZoomTitle');
  zoomPill.classList.toggle('hidden', zoomPct === 100 || dims.isRestrictedPage);

  const screenMeta = $<HTMLDivElement>('screen-meta');
  const scr = dims.screen ?? getPopupScreenWorkArea();
  if (scr && scr.availWidth > 0 && scr.availHeight > 0) {
    const scalePct = Math.round((scr.systemDpr ?? window.devicePixelRatio ?? 1) * 100);
    const leftSpan = document.createElement('span');
    leftSpan.textContent = `${t('screenLogicalLabel')} ${scr.availWidth} × ${scr.availHeight}`;
    const rightSpan = document.createElement('span');
    rightSpan.textContent = `${t('screenScaleLabel')} ${scalePct}%`;
    screenMeta.replaceChildren(leftSpan, rightSpan);
    screenMeta.classList.remove('hidden');
  } else {
    screenMeta.classList.add('hidden');
  }

  banner.textContent = t('restrictedHint');
  banner.classList.toggle('hidden', !dims.isRestrictedPage);
  undoBtn.disabled = !dims.canUndo;

  const wInput = $<HTMLInputElement>('input-width');
  const hInput = $<HTMLInputElement>('input-height');
  const refW =
    customTarget === 'viewport' ? dims.viewportWidth ?? dims.windowWidth : dims.windowWidth;
  const refH =
    customTarget === 'viewport' ? dims.viewportHeight ?? dims.windowHeight : dims.windowHeight;
  wInput.placeholder = String(refW);
  hInput.placeholder = String(refH);

  renderPresets();
}

function getFilteredPresets(): Preset[] {
  return filterPresets(presets, popupSearchQuery, popupCategory);
}

function getCategoryLabel(cat: CatalogCategory): string {
  switch (cat) {
    case 'mobile':
      return t('iconMobile');
    case 'tablet':
      return t('iconTablet');
    case 'laptop':
      return t('iconLaptop');
    case 'desktop':
      return t('iconDesktop');
    default:
      return t('categoryAll');
  }
}

function renderCategoryChips(): void {
  const container = $<HTMLDivElement>('popup-category-chips');
  container.textContent = '';

  for (const cat of CATALOG_CATEGORIES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-chip${popupCategory === cat ? ' active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(popupCategory === cat));
    btn.dataset.category = cat;
    btn.textContent = getCategoryLabel(cat);
    btn.addEventListener('click', () => {
      popupCategory = cat;
      kbdFocusIndex = -1;
      renderCategoryChips();
      renderPresets();
    });
    container.appendChild(btn);
  }
}

function clearPopupFilters(): void {
  popupSearchQuery = '';
  popupCategory = 'all';
  kbdFocusIndex = -1;
  const searchInput = $<HTMLInputElement>('preset-search');
  searchInput.value = '';
  renderCategoryChips();
  renderPresets();
}

function renderPresets(): void {
  const list = $<HTMLUListElement>('preset-list');
  const clearSearchBtn = $<HTMLButtonElement>('btn-clear-search');
  clearSearchBtn.classList.toggle('hidden', popupSearchQuery.length === 0);
  list.textContent = '';

  if (presets.length === 0) {
    kbdFocusIndex = -1;
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = t('emptyPresets');
    list.appendChild(empty);
    return;
  }

  const filtered = getFilteredPresets();
  if (filtered.length === 0) {
    kbdFocusIndex = -1;
    const empty = document.createElement('li');
    empty.className = 'empty-state';

    const msg = document.createElement('span');
    msg.textContent = t('emptyFilteredPresets');

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'empty-clear-btn';
    clearBtn.textContent = t('clearFilters');
    clearBtn.addEventListener('click', () => {
      clearPopupFilters();
      $<HTMLInputElement>('preset-search').focus();
    });

    empty.append(msg, clearBtn);
    list.appendChild(empty);
    return;
  }

  if (kbdFocusIndex >= filtered.length) {
    kbdFocusIndex = filtered.length - 1;
  }

  filtered.forEach((preset, idx) => {
    const li = document.createElement('li');
    li.className = 'preset-item';
    if (isPresetMatchingCurrent(preset)) {
      li.classList.add('active');
    }
    if (idx === kbdFocusIndex) {
      li.classList.add('kbd-focus');
    }

    const iconWrap = document.createElement('span');
    iconWrap.className = 'preset-icon';
    setIconContent(iconWrap, createDeviceIcon(preset.icon));

    const title = document.createElement('span');
    title.className = 'preset-title';
    title.textContent = preset.title;
    title.title = preset.title;

    const right = document.createElement('div');
    right.className = 'preset-right';

    const dimsEl = document.createElement('span');
    dimsEl.className = 'preset-dims';
    dimsEl.textContent = formatPresetDims(preset);
    right.appendChild(dimsEl);

    if (preset.shortcut) {
      const kbd = document.createElement('span');
      kbd.className = 'kbd';
      kbd.textContent = preset.shortcut;
      right.appendChild(kbd);
    }

    const badge = document.createElement('span');
    badge.className = `badge ${preset.target === 'viewport' ? 'badge-vp' : 'badge-win'}`;
    badge.textContent = preset.target === 'viewport' ? 'VP' : 'WIN';
    right.appendChild(badge);

    const popBtn = document.createElement('button');
    popBtn.type = 'button';
    popBtn.className = 'popout-btn';
    popBtn.title = t('popOutTitle');
    setIconContent(popBtn, createUiIcon('popOut'));
    popBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void applyPreset(preset.id, true);
    });
    right.appendChild(popBtn);

    li.append(iconWrap, title, right);
    li.addEventListener('click', () => {
      kbdFocusIndex = idx;
      void applyPreset(preset.id, false);
    });

    list.appendChild(li);
  });
}

function showAppliedFeedback(dims: CurrentDimensions): void {
  updateMetricsUI(dims);
  if (dims.autoZoomApplied) {
    showToast(`${t('appliedAutoZoomToast')} ${Math.round(dims.zoom * 100)}%`);
  } else {
    showToast(t('appliedToast'));
  }
}

async function applyPreset(presetId: string, popOut: boolean): Promise<void> {
  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'APPLY_PRESET',
      presetId,
      screen: getPopupScreenWorkArea(),
      popOut,
      windowId,
    });
    if (settings.closePopupOnResize || popOut) {
      window.close();
      return;
    }
    showAppliedFeedback(dims);
  } catch (err) {
    showErrorToast(err);
  }
}

function guessIconByWidth(w: number | null): Preset['icon'] {
  if (!w) return 'desktop';
  if (w <= 500) return 'mobile';
  if (w <= 1024) return 'tablet';
  if (w <= 1600) return 'laptop';
  return 'desktop';
}

async function saveNewPreset(
  width: number | null,
  height: number | null,
  target: ResizeTarget
): Promise<void> {
  const newPreset: Preset = {
    id: `p_${Date.now().toString(36)}`,
    title: `${width ?? 'Auto'} × ${height ?? 'Auto'}`,
    width,
    height,
    target,
    icon: guessIconByWidth(width),
    alignment: 'center',
  };
  presets = [...presets, newPreset];
  await savePresets(presets);
  renderPresets();
  showToast(t('savedToast'));
}

function applyStaticLabels(): void {
  setIconContent($<HTMLSpanElement>('brand-icon'), createUiIcon('logo'));

  const btnCenter = $<HTMLButtonElement>('btn-center');
  setIconContent(btnCenter, createUiIcon('center'));
  btnCenter.title = t('centerTitle');

  const btnRotate = $<HTMLButtonElement>('btn-rotate');
  setIconContent(btnRotate, createUiIcon('rotate'));
  btnRotate.title = t('rotateTitle');

  const btnUndo = $<HTMLButtonElement>('btn-undo');
  setIconContent(btnUndo, createUiIcon('undo'));
  btnUndo.title = t('undoTitle');

  const btnMax = $<HTMLButtonElement>('btn-maximize');
  setIconContent(btnMax, createUiIcon('maximize'));
  btnMax.title = t('maximize');

  const btnCapture = $<HTMLButtonElement>('btn-capture');
  setIconContent(btnCapture, createUiIcon('bookmark'));
  btnCapture.title = t('captureTitle');

  const btnSettings = $<HTMLButtonElement>('btn-settings');
  setIconContent(btnSettings, createUiIcon('settings'));
  btnSettings.title = t('settings');

  const btnSaveCustom = $<HTMLButtonElement>('btn-save-custom');
  setIconContent(btnSaveCustom, createUiIcon('plus'));
  btnSaveCustom.title = t('savePreset');

  $<HTMLSpanElement>('lbl-viewport').textContent = t('currentViewport');
  $<HTMLSpanElement>('lbl-window').textContent = t('currentWindow');
  $<HTMLSpanElement>('lbl-presets').textContent = t('presetsHeading');
  $<HTMLSpanElement>('lbl-w').textContent = t('width');
  $<HTMLSpanElement>('lbl-h').textContent = t('height');
  $<HTMLButtonElement>('btn-apply').textContent = t('apply');

  setIconContent($<HTMLSpanElement>('popup-search-icon'), createUiIcon('search'));
  const searchInput = $<HTMLInputElement>('preset-search');
  searchInput.placeholder = t('popupSearchPlaceholder');
  searchInput.setAttribute('aria-label', t('popupSearchPlaceholder'));

  const clearSearchBtn = $<HTMLButtonElement>('btn-clear-search');
  clearSearchBtn.title = t('clearSearch');
  clearSearchBtn.setAttribute('aria-label', t('clearSearch'));
  setIconContent(clearSearchBtn, createUiIcon('close'));

  renderCategoryChips();
}

function bindStepKeys(input: HTMLInputElement): void {
  input.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!ev.shiftKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
    ev.preventDefault();
    const cur = Number(input.value || input.placeholder || 800);
    const delta = ev.key === 'ArrowUp' ? 10 : -10;
    const next = Math.max(200, Math.min(9999, Math.round(cur + delta)));
    input.value = String(next);
  });
}

function bindEvents(): void {
  $<HTMLButtonElement>('btn-center').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'CENTER_WINDOW',
        screen: getPopupScreenWorkArea(),
        windowId,
      });
      updateMetricsUI(dims);
      showToast(t('centeredToast'));
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('zoom-pill').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'RESET_ZOOM',
        screen: getPopupScreenWorkArea(),
        windowId,
      });
      updateMetricsUI(dims);
      showToast(t('zoomResetToast'));
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-rotate').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'ROTATE_WINDOW',
        screen: getPopupScreenWorkArea(),
        windowId,
      });
      updateMetricsUI(dims);
      showToast(t('rotatedToast'));
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-undo').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({ type: 'UNDO_RESIZE', windowId });
      updateMetricsUI(dims);
      showToast(t('undoneToast'));
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-maximize').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({ type: 'MAXIMIZE_WINDOW', windowId });
      updateMetricsUI(dims);
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-capture').addEventListener('click', async () => {
    if (!currentDims) return;
    const useVp = currentDims.viewportWidth !== null && currentDims.viewportHeight !== null;
    const w = useVp ? currentDims.viewportWidth : currentDims.windowWidth;
    const h = useVp ? currentDims.viewportHeight : currentDims.windowHeight;
    await saveNewPreset(w, h, useVp ? 'viewport' : 'window');
  });

  $<HTMLButtonElement>('btn-settings').addEventListener('click', () => {
    void ext.runtime.openOptionsPage();
  });

  for (const segBtn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    segBtn.addEventListener('click', () => {
      customTarget = (segBtn.dataset.target as ResizeTarget) || 'viewport';
      for (const b of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
        b.classList.toggle('active', b === segBtn);
      }
      if (currentDims) updateMetricsUI(currentDims);
    });
  }

  const searchInput = $<HTMLInputElement>('preset-search');
  searchInput.addEventListener('input', () => {
    popupSearchQuery = searchInput.value;
    kbdFocusIndex = -1;
    renderPresets();
  });

  $<HTMLButtonElement>('btn-clear-search').addEventListener('click', () => {
    popupSearchQuery = '';
    searchInput.value = '';
    kbdFocusIndex = -1;
    renderPresets();
    searchInput.focus();
  });

  const wInput = $<HTMLInputElement>('input-width');
  const hInput = $<HTMLInputElement>('input-height');
  bindStepKeys(wInput);
  bindStepKeys(hInput);

  // 键盘流：支持在搜索框或列表中使用 ↑ / ↓ 选择过滤后的预设，Enter 应用，Esc 先清空搜索词
  document.addEventListener('keydown', (ev: KeyboardEvent) => {
    const activeEl = document.activeElement as HTMLElement | null;
    const isSearchFocused = activeEl === searchInput;

    if (ev.key === 'Escape' && popupSearchQuery.length > 0) {
      ev.preventDefault();
      popupSearchQuery = '';
      searchInput.value = '';
      kbdFocusIndex = -1;
      renderPresets();
      return;
    }

    const activeTag = activeEl?.tagName;
    if (
      !isSearchFocused &&
      (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT')
    ) {
      return;
    }

    const filtered = getFilteredPresets();
    if (filtered.length === 0) return;

    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (activeTag === 'BUTTON') activeEl?.blur();
      kbdFocusIndex = (kbdFocusIndex + 1) % filtered.length;
      renderPresets();
      const item = document.querySelectorAll<HTMLLIElement>('.preset-item')[kbdFocusIndex];
      item?.scrollIntoView({ block: 'nearest' });
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (activeTag === 'BUTTON') activeEl?.blur();
      kbdFocusIndex = kbdFocusIndex <= 0 ? filtered.length - 1 : kbdFocusIndex - 1;
      renderPresets();
      const item = document.querySelectorAll<HTMLLIElement>('.preset-item')[kbdFocusIndex];
      item?.scrollIntoView({ block: 'nearest' });
    } else if (ev.key === 'Enter') {
      if (isSearchFocused) {
        const targetIdx = kbdFocusIndex >= 0 && kbdFocusIndex < filtered.length ? kbdFocusIndex : 0;
        ev.preventDefault();
        void applyPreset(filtered[targetIdx].id, false);
      } else if (
        activeTag !== 'BUTTON' &&
        kbdFocusIndex >= 0 &&
        kbdFocusIndex < filtered.length
      ) {
        ev.preventDefault();
        void applyPreset(filtered[kbdFocusIndex].id, false);
      }
    }
  });

  const parseCustomInputs = (): { w: number | null; h: number | null } | null => {
    const wRaw = wInput.value.trim();
    const hRaw = hInput.value.trim();
    const w = wRaw ? Number(wRaw) : null;
    const h = hRaw ? Number(hRaw) : null;

    if (w === null && h === null) return null;
    if (
      (w !== null && (!Number.isFinite(w) || w < 200)) ||
      (h !== null && (!Number.isFinite(h) || h < 200))
    ) {
      return null;
    }
    return { w: w !== null ? Math.round(w) : null, h: h !== null ? Math.round(h) : null };
  };

  $<HTMLFormElement>('custom-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const parsed = parseCustomInputs();
    if (!parsed) {
      showToast(t('invalidSize'));
      return;
    }
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'APPLY_RESIZE',
        payload: {
          width: parsed.w,
          height: parsed.h,
          target: customTarget,
          alignment: 'center',
          screen: getPopupScreenWorkArea(),
          windowId,
        },
      });
      if (settings.closePopupOnResize) {
        window.close();
        return;
      }
      showAppliedFeedback(dims);
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-save-custom').addEventListener('click', async () => {
    const parsed = parseCustomInputs();
    if (!parsed) {
      showToast(t('invalidSize'));
      return;
    }
    await saveNewPreset(parsed.w, parsed.h, customTarget);
  });
}

async function init(): Promise<void> {
  const data = await loadAppData();
  presets = data.presets;
  settings = data.settings;
  t = createTranslator(settings.language);

  applyStaticLabels();
  bindEvents();
  renderPresets();

  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'GET_CURRENT_DIMENSIONS',
      screen: getPopupScreenWorkArea(),
      windowId,
    });
    updateMetricsUI(dims);
  } catch {
    // ignore
  }
}

void init();
