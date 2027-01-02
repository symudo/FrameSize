import {
  $,
  createDimensionFormErrorController,
  createToastController,
  getWindowScreenWorkArea,
} from '../shared/dom';
import { ext } from '../shared/ext';
import { getBreakpointBadge, MIN_WINDOW_SIZE } from '../shared/geometry';
import { applyDocumentLanguage, createTranslator, type I18nKey } from '../shared/i18n';
import { createDeviceIcon, createUiIcon, setIconContent } from '../shared/icons';
import {
  applyTheme,
  toggleThemeSetting,
  watchSystemTheme,
  type EffectiveTheme,
} from '../shared/theme';
import {
  formatPresetDimensions,
  generatePresetId,
  parseDimensionInputs,
} from '../shared/presets';
import { loadAppData, mutatePresets, mutateSettings } from '../shared/storage';
import {
  DEFAULT_BROWSER_COMMANDS,
  diagnosePresetShortcuts,
  formatShortcutDiagnosticTooltip,
  loadBrowserCommandShortcuts,
  type BrowserCommandShortcut,
} from '../shared/shortcuts';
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
let popupWindowId: number | undefined;
let isReloadingTab = false;
let alertReannounceTimer: number | null = null;
let lastAlertAnnouncement = '';
let bannerTextEl: HTMLSpanElement | null = null;
let bannerActionBtn: HTMLButtonElement | null = null;
let bannerActionHandler: (() => void) | null = null;
let browserCommands: BrowserCommandShortcut[] = DEFAULT_BROWSER_COMMANDS.map((cmd) => ({ ...cmd }));
let t: (key: I18nKey) => string = createTranslator('auto');
let currentEffectiveTheme: EffectiveTheme = 'light';

const ALERT_REANNOUNCE_DELAY_MS = 100;

const showToast = createToastController('toast', 1800);

function getPopupScreenWorkArea(): ScreenWorkArea {
  return getWindowScreenWorkArea(1920, 1080);
}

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

function syncBannerLiveRegions(
  kind: 'hidden' | 'restricted' | 'needs-reload' | 'error',
  announcement: string
): void {
  if (alertReannounceTimer !== null) {
    window.clearTimeout(alertReannounceTimer);
    alertReannounceTimer = null;
  }

  const statusLive = document.getElementById('banner-status-live');
  const alertLive = document.getElementById('banner-alert-live');

  if (kind === 'hidden') {
    lastAlertAnnouncement = '';
    if (statusLive) statusLive.textContent = '';
    if (alertLive) alertLive.textContent = '';
    return;
  }

  if (kind === 'error') {
    if (statusLive) statusLive.textContent = '';
    if (!alertLive) {
      lastAlertAnnouncement = '';
      return;
    }
    if (alertLive.textContent === announcement || lastAlertAnnouncement === announcement) {
      lastAlertAnnouncement = announcement;
      alertLive.textContent = '';
      alertReannounceTimer = window.setTimeout(() => {
        alertReannounceTimer = null;
        alertLive.textContent = announcement;
      }, ALERT_REANNOUNCE_DELAY_MS);
    } else {
      lastAlertAnnouncement = announcement;
      alertLive.textContent = announcement;
    }
    return;
  }

  lastAlertAnnouncement = '';
  if (alertLive) alertLive.textContent = '';
  if (statusLive) statusLive.textContent = announcement;
}

function renderStatusBanner(
  kind: 'hidden' | 'restricted' | 'needs-reload' | 'error',
  message = '',
  action?: { label: string; disabled?: boolean; onClick: () => void }
): void {
  const banner = $<HTMLDivElement>('restricted-banner');
  banner.classList.remove('needs-reload', 'error');

  if (kind === 'hidden') {
    bannerActionHandler = null;
    banner.replaceChildren();
    banner.classList.add('hidden');
    syncBannerLiveRegions('hidden', '');
    return;
  }

  if (kind === 'needs-reload') {
    banner.classList.add('needs-reload');
  } else if (kind === 'error') {
    banner.classList.add('error');
  }

  if (!bannerTextEl) {
    bannerTextEl = document.createElement('span');
    bannerTextEl.className = 'banner-text';
    bannerTextEl.setAttribute('aria-hidden', 'true');
  }
  bannerTextEl.textContent = message;

  if (action) {
    if (!bannerActionBtn) {
      bannerActionBtn = document.createElement('button');
      bannerActionBtn.type = 'button';
      bannerActionBtn.className = 'banner-action-btn';
      bannerActionBtn.addEventListener('click', () => {
        if (bannerActionBtn?.getAttribute('aria-disabled') === 'true') return;
        bannerActionHandler?.();
      });
    }
    bannerActionBtn.textContent = action.label;
    if (action.disabled) {
      bannerActionBtn.setAttribute('aria-disabled', 'true');
    } else if (bannerActionBtn.getAttribute('aria-disabled') !== null) {
      bannerActionBtn.removeAttribute('aria-disabled');
    }
    bannerActionHandler = action.onClick;

    if (
      banner.children.length !== 2 ||
      banner.children[0] !== bannerTextEl ||
      banner.children[1] !== bannerActionBtn
    ) {
      banner.replaceChildren(bannerTextEl, bannerActionBtn);
    }
  } else {
    bannerActionHandler = null;
    if (banner.children.length !== 1 || banner.children[0] !== bannerTextEl) {
      banner.replaceChildren(bannerTextEl);
    }
  }

  banner.classList.remove('hidden');
  syncBannerLiveRegions(kind, message);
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
      screen: getPopupScreenWorkArea(),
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

async function fetchCurrentDimensions(): Promise<CurrentDimensions> {
  const windowId = await getPopupWindowId();
  return sendBg<CurrentDimensions>({
    type: 'GET_CURRENT_DIMENSIONS',
    screen: getPopupScreenWorkArea(),
    windowId,
  });
}

function renderLoadDimensionsErrorBanner(): void {
  renderStatusBanner('error', t('loadDimensionsError'), {
    label: t('retryLoad'),
    onClick: () => {
      void loadCurrentDimensions();
    },
  });
}

async function loadCurrentDimensions(): Promise<void> {
  try {
    const dims = await fetchCurrentDimensions();
    updateMetricsUI(dims);
  } catch (err) {
    console.error('[FrameSize]', err);
    renderLoadDimensionsErrorBanner();
  }
}

function resolveOverflowState(dims: CurrentDimensions | null): {
  pageStatus: 'ready' | 'needs-reload' | 'restricted';
  overflowPx: number;
  hasOverflow: boolean;
  matchCount: number | null;
  isHighlightActive: boolean;
} {
  const pageStatus =
    dims?.pageStatus ?? (dims?.isRestrictedPage ? 'restricted' : 'ready');
  const rawOverflowPx = dims?.horizontalOverflowPx;
  const overflowPx =
    typeof rawOverflowPx === 'number' && Number.isFinite(rawOverflowPx)
      ? Math.max(0, Math.round(rawOverflowPx))
      : 0;
  const hasOverflow = pageStatus === 'ready' && overflowPx > 0;
  const rawMatchCount = dims?.overflowMatchCount;
  const matchCount =
    typeof rawMatchCount === 'number' && Number.isFinite(rawMatchCount)
      ? Math.max(0, Math.round(rawMatchCount))
      : null;
  const isHighlightActive =
    hasOverflow &&
    Boolean(dims?.overflowHighlightActive) &&
    (matchCount === null || matchCount > 0);
  return { pageStatus, overflowPx, hasOverflow, matchCount, isHighlightActive };
}

function formatOverflowActiveTitle(matchCount: number | null): string {
  if (matchCount === null) {
    return t('overflowHighlightActiveTitleGeneric');
  }
  const key =
    matchCount === 1 ? 'overflowHighlightActiveTitleOne' : 'overflowHighlightActiveTitle';
  return t(key).replace('{count}', String(matchCount));
}

function formatOverflowActiveToast(matchCount: number | null): string {
  if (matchCount === null) {
    return t('overflowHighlightOnToastGeneric');
  }
  const key = matchCount === 1 ? 'overflowHighlightOnToastOne' : 'overflowHighlightOnToast';
  return t(key).replace('{count}', String(matchCount));
}

function updateMetricsUI(dims: CurrentDimensions): void {
  currentDims = dims;
  const vpEl = $<HTMLSpanElement>('val-viewport');
  const winEl = $<HTMLSpanElement>('val-window');
  const undoBtn = $<HTMLButtonElement>('btn-undo');
  const pageStatus =
    dims.pageStatus ?? (dims.isRestrictedPage ? 'restricted' : 'ready');

  vpEl.textContent =
    dims.viewportWidth && dims.viewportHeight
      ? `${dims.viewportWidth} × ${dims.viewportHeight}`
      : '— × —';
  winEl.textContent = `${dims.windowWidth} × ${dims.windowHeight}`;

  const bpPill = $<HTMLSpanElement>('bp-pill');
  const bp =
    dims.viewportWidth !== null
      ? getBreakpointBadge(dims.viewportWidth, settings.breakpointPreset)
      : null;
  bpPill.textContent = bp ?? '';
  bpPill.classList.toggle('hidden', !bp);

  const zoomPill = $<HTMLButtonElement>('zoom-pill');
  const zoomPct = Math.round(dims.zoom * 100);
  zoomPill.textContent = `${zoomPct}%`;
  zoomPill.title = t('resetZoomTitle');
  zoomPill.classList.toggle('hidden', zoomPct === 100 || pageStatus === 'restricted');

  const overflowPill = $<HTMLButtonElement>('overflow-pill');
  const {
    overflowPx,
    hasOverflow,
    matchCount: overflowMatchCount,
    isHighlightActive,
  } = resolveOverflowState(dims);
  if (hasOverflow) {
    const textEl = document.createElement('span');
    textEl.textContent = `+${overflowPx}px`;
    overflowPill.replaceChildren(createUiIcon('warning'), textEl);
  } else {
    overflowPill.replaceChildren();
  }
  overflowPill.classList.toggle('hidden', !hasOverflow);
  overflowPill.classList.toggle('active', isHighlightActive);
  overflowPill.setAttribute('aria-pressed', String(isHighlightActive));
  const overflowLabel = isHighlightActive
    ? formatOverflowActiveTitle(overflowMatchCount)
    : t('overflowDetectedTitle');
  overflowPill.title = hasOverflow ? overflowLabel : '';
  overflowPill.setAttribute('aria-label', hasOverflow ? `${overflowLabel} (+${overflowPx}px)` : '');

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

  renderPresets();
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
  const shortcutDiagnostics = diagnosePresetShortcuts(presets, {
    enablePageShortcuts: settings.enablePageShortcuts,
    commands: browserCommands,
  });

  for (let idx = 0; idx < presets.length; idx++) {
    const preset = presets[idx];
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

    let shortcutDescEl: HTMLSpanElement | null = null;
    if (preset.shortcut) {
      const diag = shortcutDiagnostics.get(preset.id);
      const kbd = document.createElement('span');
      kbd.className = 'kbd';
      if (diag?.status === 'disabled') {
        kbd.classList.add('kbd-disabled');
      } else if (diag?.status === 'conflict') {
        kbd.classList.add('kbd-conflict');
      }
      kbd.textContent = preset.shortcut;
      const tooltip = formatShortcutDiagnosticTooltip(preset.shortcut, diag, t);
      kbd.title = tooltip;
      if (diag && diag.status !== 'active') {
        const descId = `popup-shortcut-desc-${idx}`;
        shortcutDescEl = document.createElement('span');
        shortcutDescEl.id = descId;
        shortcutDescEl.className = 'sr-only';
        shortcutDescEl.textContent = tooltip;
        applyBtn.setAttribute('aria-describedby', descId);
      }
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

    if (shortcutDescEl) {
      li.append(applyBtn, shortcutDescEl, popBtn);
    } else {
      li.append(applyBtn, popBtn);
    }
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
    id: generatePresetId(),
    title: formatPresetDimensions(width, height),
    width,
    height,
    target,
    icon: guessIconByWidth(width),
    alignment: 'center',
  };
  try {
    const res = await mutatePresets((current) => [...current, newPreset]);
    presets = res.presets;
    if (res.usedFallback) {
      settings = { ...settings, syncEnabled: false };
    }
    renderPresets();
    showToast(t(res.usedFallback ? 'syncFallbackNotice' : 'savedToast'));
  } catch (err) {
    console.error('[FrameSize]', err);
    renderPresets();
    showToast(t('saveFailedNotice'));
  }
}

function syncThemeUI(): void {
  currentEffectiveTheme = applyTheme(settings?.theme ?? 'system');
  const toggleBtn = document.getElementById('btn-theme-toggle') as HTMLButtonElement | null;
  if (toggleBtn) {
    const isDark = currentEffectiveTheme === 'dark';
    setIconContent(toggleBtn, createUiIcon(isDark ? 'sun' : 'moon'));
    setAccessibleButtonLabel(
      toggleBtn,
      isDark ? t('toggleThemeToLight') : t('toggleThemeToDark')
    );
  }
}

function applyStaticLabels(): void {
  const brandIcon = document.getElementById('brand-icon');
  if (brandIcon) {
    setIconContent(brandIcon, createUiIcon('logo'));
  }
  const headerSubtitle = document.getElementById('header-subtitle');
  if (headerSubtitle) {
    headerSubtitle.textContent = t('popupSubtitle');
  }
  const toolbarEl = document.getElementById('window-actions-toolbar');
  if (toolbarEl) {
    toolbarEl.setAttribute('aria-label', t('windowActionsLabel'));
  }
  syncThemeUI();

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
    if (typeof Event === 'function' && typeof input.dispatchEvent === 'function') {
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

type ToolbarActionType =
  | 'CENTER_WINDOW'
  | 'RESET_ZOOM'
  | 'ROTATE_WINDOW'
  | 'UNDO_RESIZE'
  | 'MAXIMIZE_WINDOW';

async function runToolbarAction(type: ToolbarActionType, toastKey?: I18nKey): Promise<void> {
  try {
    const windowId = await getPopupWindowId();
    const message: RuntimeMessage =
      type === 'UNDO_RESIZE' || type === 'MAXIMIZE_WINDOW'
        ? { type, windowId }
        : { type, screen: getPopupScreenWorkArea(), windowId };
    const dims = await sendBg<CurrentDimensions>(message);
    updateMetricsUI(dims);
    if (toastKey) {
      showToast(t(toastKey));
    }
  } catch (err) {
    showErrorToast(err);
  }
}

function bindEvents(): void {
  $<HTMLButtonElement>('btn-center').addEventListener('click', async () => {
    await runToolbarAction('CENTER_WINDOW', 'centeredToast');
  });

  $<HTMLButtonElement>('zoom-pill').addEventListener('click', async () => {
    await runToolbarAction('RESET_ZOOM', 'zoomResetToast');
  });

  $<HTMLButtonElement>('overflow-pill').addEventListener('click', async () => {
    try {
      const wasHighlightActive = resolveOverflowState(currentDims).isHighlightActive;
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'TOGGLE_OVERFLOW_HIGHLIGHT',
        screen: getPopupScreenWorkArea(),
        windowId,
      });
      updateMetricsUI(dims);
      const next = resolveOverflowState(dims);
      if (next.isHighlightActive) {
        showToast(formatOverflowActiveToast(next.matchCount));
      } else if (wasHighlightActive) {
        showToast(t('overflowHighlightOffToast'));
      } else if (next.hasOverflow) {
        showToast(t('overflowHighlightEmptyToast'));
      } else if (next.pageStatus === 'ready') {
        showToast(t('overflowNoneToast'));
      }
    } catch (err) {
      showErrorToast(err);
    }
  });

  $<HTMLButtonElement>('btn-rotate').addEventListener('click', async () => {
    await runToolbarAction('ROTATE_WINDOW', 'rotatedToast');
  });

  $<HTMLButtonElement>('btn-undo').addEventListener('click', async () => {
    await runToolbarAction('UNDO_RESIZE', 'undoneToast');
  });

  $<HTMLButtonElement>('btn-maximize').addEventListener('click', async () => {
    await runToolbarAction('MAXIMIZE_WINDOW');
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

  const themeToggleBtn = document.getElementById('btn-theme-toggle');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', async () => {
      const prevSettings = settings;
      const nextTheme = toggleThemeSetting(currentEffectiveTheme);
      settings = { ...settings, theme: nextTheme };
      syncThemeUI();
      try {
        const res = await mutateSettings((current) => ({ ...current, theme: nextTheme }));
        settings = res.settings;
        syncThemeUI();
        if (res.usedFallback) {
          showToast(t('syncFallbackNotice'));
        }
      } catch (err) {
        settings = prevSettings;
        syncThemeUI();
        showErrorToast(err);
      }
    });
  }

  for (const segBtn of document.querySelectorAll<HTMLButtonElement>('.seg-btn')) {
    segBtn.addEventListener('click', () => {
      customTarget = (segBtn.dataset.target as ResizeTarget) || 'viewport';
      syncSegmentedTargetState();
      if (currentDims) updateMetricsUI(currentDims);
    });
  }

  const wInput = $<HTMLInputElement>('input-width');
  const hInput = $<HTMLInputElement>('input-height');
  const customFormError = createDimensionFormErrorController({
    errorId: 'custom-form-error',
    widthInputId: 'input-width',
    heightInputId: 'input-height',
    minSize: MIN_WINDOW_SIZE,
  });
  bindStepKeys(wInput);
  bindStepKeys(hInput);

  wInput.addEventListener('input', customFormError.clear);
  hInput.addEventListener('input', customFormError.clear);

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
      customFormError.show(t('invalidSize'));
      return;
    }
    customFormError.clear();
    try {
      const windowId = await getPopupWindowId();
      const dims = await sendBg<CurrentDimensions>({
        type: 'APPLY_RESIZE',
        payload: {
          width: parsed.width,
          height: parsed.height,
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
    const parsed = parseDimensionInputs(wInput.value, hInput.value);
    if (!parsed) {
      customFormError.show(t('invalidSize'));
      return;
    }
    customFormError.clear();
    await saveNewPreset(parsed.width, parsed.height, customTarget);
  });
}

export async function init(): Promise<void> {
  const appDataPromise = loadAppData();
  const commandsPromise = loadBrowserCommandShortcuts();
  const dimsPromise = fetchCurrentDimensions().catch(() => null);

  const [data, commands] = await Promise.all([appDataPromise, commandsPromise]);
  presets = data.presets;
  settings = data.settings;
  browserCommands = commands;
  t = createTranslator(settings.language);
  applyDocumentLanguage(settings.language);

  applyStaticLabels();
  bindEvents();
  renderPresets();

  watchSystemTheme(
    () => settings?.theme ?? 'system',
    () => {
      syncThemeUI();
    }
  );

  const dims = await dimsPromise;
  if (dims) {
    updateMetricsUI(dims);
  } else {
    renderLoadDimensionsErrorBanner();
  }
}

if (typeof document !== 'undefined' && document.getElementById('preset-list')) {
  void init();
}
