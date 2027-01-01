import {
  getActiveDetectedBreakpoint,
  resolveEdgeAnchorBreakpoint,
} from '../shared/breakpoints';
import { $, createToastController, getWindowScreenWorkArea } from '../shared/dom';
import { ext } from '../shared/ext';
import { getBreakpointBadge, MIN_WINDOW_SIZE } from '../shared/geometry';
import { applyDocumentLanguage, createTranslator, type I18nKey } from '../shared/i18n';
import { createDeviceIcon, createUiIcon, setIconContent } from '../shared/icons';
import {
  formatPresetDimensions,
  generatePresetId,
  parseDimensionInputs,
} from '../shared/presets';
import { loadAppData, savePresets } from '../shared/storage';
import type {
  CurrentDimensions,
  PageBreakpoints,
  Preset,
  ResizeTarget,
  RuntimeMessage,
  Settings,
} from '../shared/types';

let presets: Preset[] = [];
let settings!: Settings;
let currentDims: CurrentDimensions | null = null;
let detectedBreakpoints: PageBreakpoints | null = null;
let isBreakpointsExpanded = false;
let isLoadingBreakpoints = false;
let selectedBreakpointWidth: number | null = null;
let customTarget: ResizeTarget = 'viewport';
let popupWindowId: number | undefined;
let isReloadingTab = false;
let t: (key: I18nKey) => string = createTranslator('auto');

const showToast = createToastController('toast', 1800);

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

function isPresetMatchingCurrent(p: Preset): boolean {
  if (!currentDims) return false;
  const curW = p.target === 'viewport' ? currentDims.viewportWidth : currentDims.windowWidth;
  const curH = p.target === 'viewport' ? currentDims.viewportHeight : currentDims.windowHeight;
  if (curW === null || curH === null) return false;

  const wMatch = p.width === null || Math.abs(p.width - curW) <= 2;
  const hMatch = p.height === null || Math.abs(p.height - curH) <= 2;
  return wMatch && hMatch;
}

function renderStatusBanner(
  kind: 'hidden' | 'restricted' | 'needs-reload' | 'error',
  message = '',
  action?: { label: string; disabled?: boolean; onClick: () => void }
): void {
  const banner = $<HTMLDivElement>('restricted-banner');
  banner.classList.remove('needs-reload', 'error');

  if (kind === 'hidden') {
    banner.replaceChildren();
    banner.classList.add('hidden');
    return;
  }

  if (kind === 'needs-reload') {
    banner.classList.add('needs-reload');
  } else if (kind === 'error') {
    banner.classList.add('error');
  }

  const textEl = document.createElement('span');
  textEl.className = 'banner-text';
  textEl.textContent = message;

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'banner-action-btn';
    btn.textContent = action.label;
    btn.disabled = Boolean(action.disabled);
    btn.addEventListener('click', action.onClick);
    banner.replaceChildren(textEl, btn);
  } else {
    banner.replaceChildren(textEl);
  }

  banner.classList.remove('hidden');
}

async function reloadCurrentTab(): Promise<void> {
  if (isReloadingTab) return;
  isReloadingTab = true;
  if (currentDims?.pageStatus === 'needs-reload') {
    renderStatusBanner('needs-reload', t('needsReloadHint'), {
      label: t('reloadingTab'),
      disabled: true,
      onClick: () => {},
    });
  }
  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'RELOAD_ACTIVE_TAB',
      screen: getWindowScreenWorkArea(1920, 1080),
      windowId,
    });
    isReloadingTab = false;
    updateMetricsUI(dims);
    if (dims.pageStatus === 'ready') {
      showToast(t('tabReloadedToast'));
    }
  } catch (err) {
    isReloadingTab = false;
    if (currentDims) {
      updateMetricsUI(currentDims);
    }
    showErrorToast(err);
  }
}

async function loadCurrentDimensions(): Promise<void> {
  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'GET_CURRENT_DIMENSIONS',
      screen: getWindowScreenWorkArea(1920, 1080),
      windowId,
    });
    updateMetricsUI(dims);
  } catch (err) {
    console.error('[FrameSize]', err);
    renderStatusBanner('error', t('loadDimensionsError'), {
      label: t('retryLoad'),
      onClick: () => {
        void loadCurrentDimensions();
      },
    });
  }
}

function updateMetricsUI(dims: CurrentDimensions): void {
  currentDims = dims;
  const vpEl = $<HTMLSpanElement>('val-viewport');
  const winEl = $<HTMLSpanElement>('val-window');
  const undoBtn = $<HTMLButtonElement>('btn-undo');
  const pageStatus =
    dims.pageStatus ?? (dims.isRestrictedPage ? 'restricted' : 'ready');

  if (pageStatus !== 'ready') {
    detectedBreakpoints = null;
    isBreakpointsExpanded = false;
  } else if (dims.breakpoints !== undefined) {
    detectedBreakpoints = dims.breakpoints;
  }

  vpEl.textContent =
    dims.viewportWidth && dims.viewportHeight
      ? `${dims.viewportWidth} × ${dims.viewportHeight}`
      : '— × —';
  winEl.textContent = `${dims.windowWidth} × ${dims.windowHeight}`;

  const bpPill = $<HTMLSpanElement>('bp-pill');
  const bp =
    dims.viewportWidth !== null
      ? getBreakpointBadge(
          dims.viewportWidth,
          settings.breakpointPreset,
          detectedBreakpoints?.widths
        )
      : null;
  bpPill.textContent = bp ?? '';
  bpPill.classList.toggle('hidden', !bp);

  const zoomPill = $<HTMLButtonElement>('zoom-pill');
  const zoomPct = Math.round(dims.zoom * 100);
  zoomPill.textContent = `${zoomPct}%`;
  zoomPill.title = t('resetZoomTitle');
  zoomPill.classList.toggle('hidden', zoomPct === 100 || pageStatus === 'restricted');

  const screenMeta = $<HTMLDivElement>('screen-meta');
  const scr = dims.screen ?? getWindowScreenWorkArea(1920, 1080);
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

  if (pageStatus === 'needs-reload') {
    renderStatusBanner('needs-reload', t('needsReloadHint'), {
      label: isReloadingTab ? t('reloadingTab') : t('reloadTab'),
      disabled: isReloadingTab,
      onClick: () => {
        void reloadCurrentTab();
      },
    });
  } else if (pageStatus === 'restricted') {
    renderStatusBanner('restricted', t('restrictedHint'));
  } else {
    renderStatusBanner('hidden');
  }
  undoBtn.disabled = !dims.canUndo;

  const wInput = $<HTMLInputElement>('input-width');
  const hInput = $<HTMLInputElement>('input-height');
  const refW =
    customTarget === 'viewport' ? dims.viewportWidth ?? dims.windowWidth : dims.windowWidth;
  const refH =
    customTarget === 'viewport' ? dims.viewportHeight ?? dims.windowHeight : dims.windowHeight;
  wInput.placeholder = String(refW);
  hInput.placeholder = String(refH);

  renderBreakpointsStrip(dims, pageStatus);
  renderPresets();
}

function renderBreakpointsStrip(
  dims: CurrentDimensions,
  pageStatus: CurrentDimensions['pageStatus']
): void {
  const toggleBtn = $<HTMLButtonElement>('btn-bp-toggle');
  const strip = $<HTMLElement>('breakpoints-strip');
  const chipsEl = $<HTMLDivElement>('bp-chips');
  const skippedEl = $<HTMLSpanElement>('bp-skipped');
  const anchorEl = $<HTMLSpanElement>('bp-anchor');
  const minusBtn = $<HTMLButtonElement>('btn-bp-minus');
  const plusBtn = $<HTMLButtonElement>('btn-bp-plus');

  const widths = detectedBreakpoints?.widths ?? [];
  const skipped = detectedBreakpoints?.skippedCrossOriginSheets ?? 0;

  if (pageStatus !== 'ready' || settings.breakpointPreset === 'off') {
    isBreakpointsExpanded = false;
    selectedBreakpointWidth = null;
    toggleBtn.classList.add('hidden');
    toggleBtn.classList.remove('active');
    toggleBtn.setAttribute('aria-expanded', 'false');
    chipsEl.replaceChildren();
    skippedEl.textContent = '';
    skippedEl.classList.add('hidden');
    anchorEl.textContent = '';
    anchorEl.classList.add('hidden');
    strip.classList.add('hidden');
    return;
  }

  if (detectedBreakpoints !== null && widths.length === 0) {
    isBreakpointsExpanded = false;
    selectedBreakpointWidth = null;
    toggleBtn.classList.add('hidden');
    toggleBtn.classList.remove('active');
    toggleBtn.setAttribute('aria-expanded', 'false');
    chipsEl.replaceChildren();
    skippedEl.textContent = '';
    skippedEl.classList.add('hidden');
    anchorEl.textContent = '';
    anchorEl.classList.add('hidden');
    strip.classList.add('hidden');
    return;
  }

  toggleBtn.textContent =
    detectedBreakpoints !== null
      ? `${t('breakpointsHeading')} (${widths.length})`
      : t('breakpointsHeading');
  toggleBtn.classList.remove('hidden');
  toggleBtn.classList.toggle('active', isBreakpointsExpanded);
  toggleBtn.setAttribute('aria-expanded', String(isBreakpointsExpanded));
  toggleBtn.disabled = isLoadingBreakpoints;
  setAccessibleButtonLabel(toggleBtn, t('bpToggleTitle'));

  if (!isBreakpointsExpanded || widths.length === 0) {
    strip.classList.add('hidden');
    return;
  }

  if (selectedBreakpointWidth !== null && !widths.includes(selectedBreakpointWidth)) {
    selectedBreakpointWidth = null;
  }

  const activeWidth = getActiveDetectedBreakpoint(dims.viewportWidth, widths);
  const anchorWidth = resolveEdgeAnchorBreakpoint(
    dims.viewportWidth,
    widths,
    selectedBreakpointWidth
  );

  if (skipped > 0) {
    skippedEl.textContent = t('bpSkippedCrossOrigin').replace('{count}', String(skipped));
    skippedEl.classList.remove('hidden');
  } else {
    skippedEl.textContent = '';
    skippedEl.classList.add('hidden');
  }

  if (anchorWidth !== null) {
    const minusTarget = anchorWidth - 1;
    const canStepMinus = minusTarget >= MIN_WINDOW_SIZE;
    const plusTarget = anchorWidth + 1;
    anchorEl.textContent = `${anchorWidth}px`;
    anchorEl.classList.remove('hidden');
    minusBtn.disabled = !canStepMinus;
    plusBtn.disabled = false;
    setAccessibleButtonLabel(
      minusBtn,
      canStepMinus
        ? t('bpEdgeMinusTitle').replace('{width}', String(minusTarget))
        : t('bpEdgeMinLimitTitle')
    );
    setAccessibleButtonLabel(
      plusBtn,
      t('bpEdgePlusTitle').replace('{width}', String(plusTarget))
    );
  } else {
    anchorEl.textContent = '';
    anchorEl.classList.add('hidden');
    minusBtn.disabled = true;
    plusBtn.disabled = true;
  }

  const chipNodes: HTMLButtonElement[] = [];
  for (const w of widths) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = activeWidth === w;
    btn.className = isActive ? 'bp-chip active' : 'bp-chip';
    btn.dataset.width = String(w);
    btn.textContent = String(w);
    btn.setAttribute('aria-pressed', String(isActive));
    setAccessibleButtonLabel(btn, t('bpChipTitle').replace('{width}', String(w)));
    btn.addEventListener('click', () => {
      selectedBreakpointWidth = w;
      void applyBreakpointWidth(w);
    });
    chipNodes.push(btn);
  }

  chipsEl.replaceChildren(...chipNodes);
  strip.classList.remove('hidden');
}

async function toggleBreakpointsPanel(): Promise<void> {
  if (!currentDims || currentDims.pageStatus !== 'ready') return;

  if (isBreakpointsExpanded) {
    isBreakpointsExpanded = false;
    renderBreakpointsStrip(currentDims, currentDims.pageStatus);
    return;
  }

  if (detectedBreakpoints !== null) {
    if (detectedBreakpoints.widths.length === 0) {
      showToast(t('bpNoneDetected'));
      return;
    }
    isBreakpointsExpanded = true;
    renderBreakpointsStrip(currentDims, currentDims.pageStatus);
    return;
  }

  if (isLoadingBreakpoints) return;
  isLoadingBreakpoints = true;
  renderBreakpointsStrip(currentDims, currentDims.pageStatus);

  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'GET_CURRENT_DIMENSIONS',
      screen: getWindowScreenWorkArea(1920, 1080),
      windowId,
      includeBreakpoints: true,
    });
    isLoadingBreakpoints = false;
    const widths = dims.breakpoints?.widths ?? [];
    isBreakpointsExpanded = dims.pageStatus === 'ready' && widths.length > 0;
    updateMetricsUI(dims);
    if (dims.pageStatus === 'ready' && widths.length === 0) {
      showToast(t('bpNoneDetected'));
    }
  } catch (err) {
    isLoadingBreakpoints = false;
    if (currentDims) {
      renderBreakpointsStrip(currentDims, currentDims.pageStatus);
    }
    showErrorToast(err);
  }
}

async function applyBreakpointWidth(width: number): Promise<void> {
  try {
    const windowId = await getPopupWindowId();
    const dims = await sendBg<CurrentDimensions>({
      type: 'APPLY_RESIZE',
      payload: {
        width,
        height: null,
        target: 'viewport',
        alignment: 'center',
        screen: getWindowScreenWorkArea(1920, 1080),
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
}

function setAccessibleButtonLabel(button: HTMLButtonElement, label: string): void {
  button.setAttribute('aria-label', label);
  button.title = label;
}

function syncSegmentedTargetState(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    const isActive = (btn.dataset.target as ResizeTarget) === customTarget;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }
}

function renderPresets(): void {
  const list = $<HTMLUListElement>('preset-list');
  const activeEl = document.activeElement;
  const focusedBtn =
    typeof HTMLButtonElement !== 'undefined' &&
    activeEl instanceof HTMLButtonElement &&
    list.contains(activeEl)
      ? activeEl
      : null;
  const focusedPresetId = focusedBtn?.dataset.presetId ?? null;
  const focusedAction = focusedBtn?.dataset.action ?? null;

  list.textContent = '';

  if (presets.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = t('emptyPresets');
    list.appendChild(empty);
    return;
  }

  let buttonToRestore: HTMLButtonElement | null = null;

  for (const preset of presets) {
    const li = document.createElement('li');
    li.className = 'preset-item';
    if (isPresetMatchingCurrent(preset)) {
      li.classList.add('active');
    }

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'preset-apply-btn';
    applyBtn.dataset.presetId = preset.id;
    applyBtn.dataset.action = 'apply';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'preset-icon';
    setIconContent(iconWrap, createDeviceIcon(preset.icon));

    const title = document.createElement('span');
    title.className = 'preset-title';
    title.textContent = preset.title;
    title.title = preset.title;

    const right = document.createElement('span');
    right.className = 'preset-right';

    const dimsEl = document.createElement('span');
    dimsEl.className = 'preset-dims';
    dimsEl.textContent = formatPresetDimensions(preset.width, preset.height);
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

    applyBtn.append(iconWrap, title, right);
    applyBtn.addEventListener('click', () => {
      void applyPreset(preset.id, false);
    });

    const popBtn = document.createElement('button');
    popBtn.type = 'button';
    popBtn.className = 'popout-btn';
    popBtn.dataset.presetId = preset.id;
    popBtn.dataset.action = 'popout';
    setAccessibleButtonLabel(popBtn, `${t('popOutTitle')}: ${preset.title}`);
    setIconContent(popBtn, createUiIcon('popOut'));
    popBtn.addEventListener('click', () => {
      void applyPreset(preset.id, true);
    });

    li.append(applyBtn, popBtn);
    list.appendChild(li);

    if (focusedPresetId === preset.id) {
      buttonToRestore = focusedAction === 'popout' ? popBtn : applyBtn;
    }
  }

  if (buttonToRestore) {
    buttonToRestore.focus({ preventScroll: true });
  }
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
      screen: getWindowScreenWorkArea(1920, 1080),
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
    id: generatePresetId(),
    title: formatPresetDimensions(width, height),
    width,
    height,
    target,
    icon: guessIconByWidth(width),
    alignment: 'center',
  };
  presets = [...presets, newPreset];
  const res = await savePresets(presets);
  if (res.usedFallback) {
    settings.syncEnabled = false;
  }
  renderPresets();
  showToast(t(res.usedFallback ? 'syncFallbackNotice' : 'savedToast'));
}

function applyStaticLabels(): void {
  setIconContent($<HTMLSpanElement>('brand-icon'), createUiIcon('logo'));

  const btnCenter = $<HTMLButtonElement>('btn-center');
  setIconContent(btnCenter, createUiIcon('center'));
  setAccessibleButtonLabel(btnCenter, t('centerTitle'));

  const btnRotate = $<HTMLButtonElement>('btn-rotate');
  setIconContent(btnRotate, createUiIcon('rotate'));
  setAccessibleButtonLabel(btnRotate, t('rotateTitle'));

  const btnUndo = $<HTMLButtonElement>('btn-undo');
  setIconContent(btnUndo, createUiIcon('undo'));
  setAccessibleButtonLabel(btnUndo, t('undoTitle'));

  const btnMax = $<HTMLButtonElement>('btn-maximize');
  setIconContent(btnMax, createUiIcon('maximize'));
  setAccessibleButtonLabel(btnMax, t('maximize'));

  const btnCapture = $<HTMLButtonElement>('btn-capture');
  setIconContent(btnCapture, createUiIcon('bookmark'));
  setAccessibleButtonLabel(btnCapture, t('captureTitle'));

  const btnSettings = $<HTMLButtonElement>('btn-settings');
  setIconContent(btnSettings, createUiIcon('settings'));
  setAccessibleButtonLabel(btnSettings, t('settings'));

  const btnSaveCustom = $<HTMLButtonElement>('btn-save-custom');
  setIconContent(btnSaveCustom, createUiIcon('plus'));
  setAccessibleButtonLabel(btnSaveCustom, t('savePreset'));

  $<HTMLDivElement>('seg-target-group').setAttribute('aria-label', t('presetTarget'));
  syncSegmentedTargetState();

  $<HTMLSpanElement>('lbl-viewport').textContent = t('currentViewport');
  $<HTMLSpanElement>('lbl-window').textContent = t('currentWindow');
  $<HTMLHeadingElement>('lbl-breakpoints').textContent = t('breakpointsHeading');
  $<HTMLHeadingElement>('lbl-presets').textContent = t('presetsHeading');
  $<HTMLSpanElement>('lbl-w').textContent = t('width');
  $<HTMLSpanElement>('lbl-h').textContent = t('height');
  $<HTMLButtonElement>('btn-apply').textContent = t('apply');
}

function bindStepKeys(input: HTMLInputElement): void {
  input.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!ev.shiftKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown')) return;
    ev.preventDefault();
    const cur = Number(input.value || input.placeholder || 800);
    const delta = ev.key === 'ArrowUp' ? 10 : -10;
    const next = Math.max(MIN_WINDOW_SIZE, Math.min(9999, Math.round(cur + delta)));
    input.value = String(next);
  });
}

function bindEvents(): void {
  $<HTMLButtonElement>('btn-center').addEventListener('click', async () => {
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'CENTER_WINDOW',
        screen: getWindowScreenWorkArea(1920, 1080),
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
        screen: getWindowScreenWorkArea(1920, 1080),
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
        screen: getWindowScreenWorkArea(1920, 1080),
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
    if (!currentDims) {
      showToast(t('dimensionsUnavailableToast'));
      return;
    }
    const useVp = currentDims.viewportWidth !== null && currentDims.viewportHeight !== null;
    const w = useVp ? currentDims.viewportWidth : currentDims.windowWidth;
    const h = useVp ? currentDims.viewportHeight : currentDims.windowHeight;
    await saveNewPreset(w, h, useVp ? 'viewport' : 'window');
  });

  $<HTMLButtonElement>('btn-settings').addEventListener('click', () => {
    void ext.runtime.openOptionsPage();
  });

  $<HTMLButtonElement>('btn-bp-toggle').addEventListener('click', () => {
    void toggleBreakpointsPanel();
  });

  const handleEdgeJump = (delta: -1 | 1) => {
    const widths = detectedBreakpoints?.widths ?? [];
    const anchor = resolveEdgeAnchorBreakpoint(
      currentDims?.viewportWidth ?? null,
      widths,
      selectedBreakpointWidth
    );
    if (anchor === null) return;
    const targetWidth = anchor + delta;
    if (targetWidth < MIN_WINDOW_SIZE) return;
    selectedBreakpointWidth = anchor;
    void applyBreakpointWidth(targetWidth);
  };

  $<HTMLButtonElement>('btn-bp-minus').addEventListener('click', () => {
    handleEdgeJump(-1);
  });

  $<HTMLButtonElement>('btn-bp-plus').addEventListener('click', () => {
    handleEdgeJump(1);
  });

  for (const segBtn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    segBtn.addEventListener('click', () => {
      customTarget = (segBtn.dataset.target as ResizeTarget) || 'viewport';
      syncSegmentedTargetState();
      if (currentDims) updateMetricsUI(currentDims);
    });
  }

  const wInput = $<HTMLInputElement>('input-width');
  const hInput = $<HTMLInputElement>('input-height');
  bindStepKeys(wInput);
  bindStepKeys(hInput);

  // 键盘流：未聚焦输入框时可用 ↑ / ↓ 在预设按钮间移动真实 DOM 焦点，Enter / Space 由原生 button 触发
  document.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const activeEl = document.activeElement as HTMLElement | null;
    const activeTag = activeEl?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

    const applyButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('#preset-list .preset-apply-btn')
    );
    if (applyButtons.length === 0) return;

    const currentItem = activeEl?.closest<HTMLLIElement>('#preset-list .preset-item') ?? null;
    const currentIndex = currentItem
      ? applyButtons.findIndex((btn) => btn.closest('.preset-item') === currentItem)
      : -1;

    ev.preventDefault();
    const nextIndex =
      ev.key === 'ArrowDown'
        ? currentIndex < 0
          ? 0
          : (currentIndex + 1) % applyButtons.length
        : currentIndex <= 0
          ? applyButtons.length - 1
          : currentIndex - 1;

    const targetBtn = applyButtons[nextIndex];
    targetBtn.focus();
    targetBtn.closest('.preset-item')?.scrollIntoView({ block: 'nearest' });
  });

  $<HTMLFormElement>('custom-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const parsed = parseDimensionInputs(wInput.value, hInput.value);
    if (!parsed) {
      showToast(t('invalidSize'));
      return;
    }
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'APPLY_RESIZE',
        payload: {
          width: parsed.width,
          height: parsed.height,
          target: customTarget,
          alignment: 'center',
          screen: getWindowScreenWorkArea(1920, 1080),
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
    const parsed = parseDimensionInputs(wInput.value, hInput.value);
    if (!parsed) {
      showToast(t('invalidSize'));
      return;
    }
    await saveNewPreset(parsed.width, parsed.height, customTarget);
  });
}

export async function init(): Promise<void> {
  const appDataPromise = loadAppData();
  const dimsPromise = getPopupWindowId()
    .then((windowId) =>
      sendBg<CurrentDimensions>({
        type: 'GET_CURRENT_DIMENSIONS',
        screen: getWindowScreenWorkArea(1920, 1080),
        windowId,
      })
    )
    .catch(() => null);

  const data = await appDataPromise;
  presets = data.presets;
  settings = data.settings;
  t = createTranslator(settings.language);
  applyDocumentLanguage(settings.language);

  applyStaticLabels();
  bindEvents();
  renderPresets();

  const dims = await dimsPromise;
  if (dims) {
    updateMetricsUI(dims);
  } else {
    renderStatusBanner('error', t('loadDimensionsError'), {
      label: t('retryLoad'),
      onClick: () => {
        void loadCurrentDimensions();
      },
    });
  }
}

if (typeof document !== 'undefined' && document.getElementById('preset-list')) {
  void init();
}
