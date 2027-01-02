import { DEFAULT_PRESETS } from '../shared/defaults';
import { $, createToastController } from '../shared/dom';
import { ext, getShortcutsPageUrl, isFirefox } from '../shared/ext';
import { MIN_WINDOW_SIZE, normalizeShortcutFromEvent } from '../shared/geometry';
import { applyDocumentLanguage, createTranslator, type I18nKey } from '../shared/i18n';
import { createDeviceIcon, createUiIcon, setIconContent, type UiIconName } from '../shared/icons';
import {
  applyTheme,
  toggleThemeSetting,
  watchSystemTheme,
  type EffectiveTheme,
} from '../shared/theme';
import { reorderItems } from '../shared/reorder';
import {
  countShortcutConflicts,
  DEFAULT_BROWSER_COMMANDS,
  diagnosePresetShortcuts,
  evaluateDraftShortcut,
  formatShortcutDiagnosticTooltip,
  getBrowserCommandDisplayName,
  getShortcutKey,
  loadBrowserCommandShortcuts,
  type BrowserCommandShortcut,
} from '../shared/shortcuts';
import {
  getFocusableElements,
  getTabTrapTarget,
  resolveRestoreFocusTarget,
} from './modalFocus';
import {
  formatPresetDimensions,
  generatePresetId,
  parseDimensionInputs,
} from '../shared/presets';
import {
  buildExportBundle,
  enableCloudSyncLatest,
  loadAppData,
  mutatePresets,
  mutateSettings,
  parseImportedConfig,
  replaceAppData,
  STORAGE_KEYS,
} from '../shared/storage';
import type {
  BreakpointPreset,
  DeviceType,
  LanguageSetting,
  Preset,
  ResizeTarget,
  Settings,
  ThemeSetting,
  TooltipDisplayMode,
  TooltipPosition,
  WindowAlignment,
} from '../shared/types';

let presets: Preset[] = [];
let settings!: Settings;
let t: (key: I18nKey) => string = createTranslator('auto');
let editingPresetId: string | null = null;
let lastModalTrigger: HTMLElement | null = null;
let lastModalPresetId: string | null = null;
let selectedIcon: DeviceType = 'desktop';
let dragSourceId: string | null = null;
let pendingStorageReload = false;
let reloadSeq = 0;
let activeWriteCount = 0;
let browserCommands: BrowserCommandShortcut[] = DEFAULT_BROWSER_COMMANDS.map((cmd) => ({ ...cmd }));
let pendingReassignShortcutKey: string | null = null;
let isRefreshingCommands = false;
let currentEffectiveTheme: EffectiveTheme = 'light';
let activeTabName = 'presets';

const showToast = createToastController('toast', 2400);

function getHeaderTitleForTab(tabName: string): string {
  switch (tabName) {
    case 'tooltip':
      return t('tooltipSectionTitle');
    case 'general':
      return t('generalSectionTitle');
    case 'backup':
      return t('backupSectionTitle');
    default:
      return t('navPresets');
  }
}

function syncHeaderbarTitle(): void {
  const titleEl = document.getElementById('headerbar-title');
  if (titleEl) {
    titleEl.textContent = getHeaderTitleForTab(activeTabName);
  }
  const subtitleEl = document.getElementById('headerbar-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = 'FrameSize';
  }
}

function syncThemeUI(): void {
  currentEffectiveTheme = applyTheme(settings?.theme ?? 'system');
  const toggleBtn = document.getElementById('btn-theme-toggle') as HTMLButtonElement | null;
  if (toggleBtn) {
    const isDark = currentEffectiveTheme === 'dark';
    setIconContent(toggleBtn, createUiIcon(isDark ? 'sun' : 'moon'));
    const label = isDark ? t('toggleThemeToLight') : t('toggleThemeToDark');
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.title = label;
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.theme-seg-btn')) {
    const mode = btn.dataset.themeMode as ThemeSetting | undefined;
    const isActive = mode === (settings?.theme ?? 'system');
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }
}

function renderSettingRowIcons(): void {
  for (const slot of document.querySelectorAll<HTMLElement>('.setting-icon[data-row-icon]')) {
    const iconName = slot.dataset.rowIcon as UiIconName | undefined;
    if (iconName) {
      setIconContent(slot, createUiIcon(iconName));
    }
  }
}

function isPresetModalOpen(): boolean {
  return (
    editingPresetId !== null || !$<HTMLDivElement>('preset-modal').classList.contains('hidden')
  );
}

function getAlignmentLabel(a: WindowAlignment): string {
  switch (a) {
    case 'center':
      return t('alignCenter');
    case 'top-left':
      return t('alignTopLeft');
    case 'top-right':
      return t('alignTopRight');
    case 'bottom-left':
      return t('alignBottomLeft');
    case 'bottom-right':
      return t('alignBottomRight');
    case 'custom':
      return t('alignCustom');
    default:
      return t('alignKeep');
  }
}

function populateSelect(
  el: HTMLSelectElement,
  options: Array<{ value: string; label: string }>,
  current: string
): void {
  el.textContent = '';
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    el.appendChild(o);
  }
  el.value = current;
}

function renderI18n(): void {
  applyDocumentLanguage(settings.language);
  setIconContent($<HTMLSpanElement>('brand-icon'), createUiIcon('logo'));
  const ver = ext.runtime?.getManifest?.()?.version;
  if (ver) {
    $<HTMLDivElement>('brand-ver').textContent = `v${ver}`;
  }

  $<HTMLButtonElement>('nav-presets').textContent = t('navPresets');
  $<HTMLButtonElement>('nav-tooltip').textContent = t('navTooltip');
  $<HTMLButtonElement>('nav-general').textContent = t('navGeneral');
  $<HTMLButtonElement>('nav-backup').textContent = t('navBackup');
  syncHeaderbarTitle();
  renderSettingRowIcons();

  $<HTMLHeadingElement>('heading-presets').textContent = t('navPresets');
  $<HTMLParagraphElement>('subtitle-drag').textContent = t('dragToReorder');
  $<HTMLButtonElement>('btn-reset-defaults').textContent = t('resetDefaults');
  $<HTMLButtonElement>('btn-add-preset').textContent = `+ ${t('addPreset')}`;
  $<HTMLSpanElement>('presets-shortcuts-banner-text').textContent = t(
    'presetsShortcutsDisabledBanner'
  );
  $<HTMLButtonElement>('btn-goto-general-shortcuts').textContent = t('goToGeneralSettings');

  // Tooltip section
  $<HTMLHeadingElement>('heading-tooltip').textContent = t('tooltipSectionTitle');
  $<HTMLLabelElement>('lbl-tooltip-enabled').textContent = t('tooltipEnabledLabel');
  $<HTMLDivElement>('desc-tooltip-enabled').textContent = t('tooltipEnabledDesc');
  $<HTMLLabelElement>('lbl-tooltip-display').textContent = t('tooltipDisplayLabel');
  $<HTMLLabelElement>('lbl-breakpoint').textContent = t('breakpointLabel');
  $<HTMLDivElement>('lbl-tooltip-position').textContent = t('tooltipPositionLabel');
  $<HTMLLabelElement>('lbl-tooltip-duration').textContent = t('tooltipDurationLabel');

  populateSelect(
    $<HTMLSelectElement>('opt-tooltip-display'),
    [
      { value: 'both', label: t('displayBoth') },
      { value: 'viewport', label: t('displayViewport') },
      { value: 'window', label: t('displayWindow') },
    ],
    settings.tooltipDisplay
  );

  populateSelect(
    $<HTMLSelectElement>('opt-breakpoint'),
    [
      { value: 'tailwind', label: t('bpTailwind') },
      { value: 'bootstrap', label: t('bpBootstrap') },
      { value: 'off', label: t('bpOff') },
    ],
    settings.breakpointPreset
  );

  const posLabels: Record<TooltipPosition, string> = {
    'top-left': t('posTopLeft'),
    'top-right': t('posTopRight'),
    'bottom-left': t('posBottomLeft'),
    'bottom-right': t('posBottomRight'),
  };
  for (const cell of document.querySelectorAll<HTMLButtonElement>('.pos-cell')) {
    const p = cell.dataset.pos as TooltipPosition;
    const isSelected = settings.tooltipPosition === p;
    cell.textContent = posLabels[p];
    cell.classList.toggle('active', isSelected);
    cell.setAttribute('aria-pressed', String(isSelected));
  }

  // General section
  $<HTMLHeadingElement>('heading-general').textContent = t('generalSectionTitle');
  const lblTheme = document.getElementById('lbl-theme');
  if (lblTheme) lblTheme.textContent = t('themeLabel');
  const descTheme = document.getElementById('desc-theme');
  if (descTheme) descTheme.textContent = t('themeDesc');
  const optThemeSystem = document.getElementById('opt-theme-system');
  if (optThemeSystem) optThemeSystem.textContent = t('themeSystem');
  const optThemeLight = document.getElementById('opt-theme-light');
  if (optThemeLight) optThemeLight.textContent = t('themeLight');
  const optThemeDark = document.getElementById('opt-theme-dark');
  if (optThemeDark) optThemeDark.textContent = t('themeDark');
  $<HTMLLabelElement>('lbl-close-popup').textContent = t('closePopupLabel');
  $<HTMLDivElement>('desc-close-popup').textContent = t('closePopupDesc');
  $<HTMLLabelElement>('lbl-sync-enabled').textContent = t('syncEnabledLabel');
  $<HTMLDivElement>('desc-sync-enabled').textContent = t('syncEnabledDesc');
  $<HTMLLabelElement>('lbl-page-shortcuts').textContent = t('pageShortcutsLabel');
  $<HTMLDivElement>('desc-page-shortcuts').textContent = t('pageShortcutsDesc');
  $<HTMLLabelElement>('lbl-auto-zoom').textContent = t('autoZoomLabel');
  $<HTMLDivElement>('desc-auto-zoom').textContent = t('autoZoomDesc');
  $<HTMLLabelElement>('lbl-language').textContent = t('languageLabel');
  $<HTMLHeadingElement>('lbl-global-shortcuts').textContent = t('globalShortcutsTitle');
  $<HTMLParagraphElement>('desc-global-shortcuts').textContent = t('globalShortcutsDesc');
  $<HTMLElement>('shortcuts-url').textContent = getShortcutsPageUrl();
  const openShortcutsBtn = $<HTMLButtonElement>('btn-open-shortcuts');
  openShortcutsBtn.textContent = t('openShortcutsPage');
  openShortcutsBtn.classList.toggle('hidden', isFirefox);
  $<HTMLButtonElement>('btn-copy-url').textContent = t('copyPath');

  populateSelect(
    $<HTMLSelectElement>('opt-language'),
    [
      { value: 'auto', label: t('langAuto') },
      { value: 'zh', label: t('langZh') },
      { value: 'en', label: t('langEn') },
    ],
    settings.language
  );

  // Backup section
  $<HTMLHeadingElement>('heading-backup').textContent = t('backupSectionTitle');
  $<HTMLHeadingElement>('lbl-export-title').textContent = t('exportTitle');
  $<HTMLParagraphElement>('desc-export').textContent = t('exportDesc');
  $<HTMLButtonElement>('btn-export').textContent = t('exportBtn');
  $<HTMLHeadingElement>('lbl-import-title').textContent = t('importTitle');
  $<HTMLParagraphElement>('desc-import').textContent = t('importDesc');
  const importModeLegend = document.getElementById('lbl-import-mode');
  if (importModeLegend) {
    importModeLegend.textContent = t('importModeLabel');
  }
  $<HTMLSpanElement>('lbl-import-replace').textContent = t('importModeReplace');
  $<HTMLSpanElement>('lbl-import-merge').textContent = t('importModeMerge');
  $<HTMLButtonElement>('btn-import').textContent = t('importBtn');

  // Modal static labels
  $<HTMLLabelElement>('lbl-f-title').textContent = t('presetTitle');
  $<HTMLInputElement>('f-title').placeholder = t('presetTitlePlaceholder');
  $<HTMLLabelElement>('lbl-f-width').textContent = t('presetWidth');
  $<HTMLLabelElement>('lbl-f-height').textContent = t('presetHeight');
  $<HTMLParagraphElement>('lbl-f-blank-hint').textContent = t('keepBlankHint');
  $<HTMLLabelElement>('lbl-f-target').textContent = t('presetTarget');
  $<HTMLLabelElement>('lbl-f-alignment').textContent = t('presetAlignment');
  $<HTMLLabelElement>('lbl-f-left').textContent = t('posLeft');
  $<HTMLLabelElement>('lbl-f-top').textContent = t('posTop');
  $<HTMLElement>('lbl-f-icon').textContent = t('presetIcon');
  $<HTMLLabelElement>('lbl-f-shortcut').textContent = t('presetShortcut');
  $<HTMLInputElement>('f-shortcut').placeholder = t('shortcutPlaceholder');
  $<HTMLButtonElement>('btn-clear-shortcut').textContent = t('shortcutClear');
  $<HTMLButtonElement>('btn-cancel-modal').textContent = t('cancel');
  $<HTMLButtonElement>('btn-save-modal').textContent = t('save');

  const modalOpen = isPresetModalOpen();
  const targetSelect = $<HTMLSelectElement>('f-target');
  const alignmentSelect = $<HTMLSelectElement>('f-alignment');
  const currentTarget = modalOpen && targetSelect.value ? targetSelect.value : 'viewport';
  const currentAlignment = modalOpen && alignmentSelect.value ? alignmentSelect.value : 'center';

  populateSelect(
    targetSelect,
    [
      { value: 'viewport', label: t('targetViewport') },
      { value: 'window', label: t('targetWindow') },
    ],
    currentTarget
  );

  populateSelect(
    alignmentSelect,
    [
      { value: 'keep', label: t('alignKeep') },
      { value: 'center', label: t('alignCenter') },
      { value: 'top-left', label: t('alignTopLeft') },
      { value: 'top-right', label: t('alignTopRight') },
      { value: 'bottom-left', label: t('alignBottomLeft') },
      { value: 'bottom-right', label: t('alignBottomRight') },
      { value: 'custom', label: t('alignCustom') },
    ],
    currentAlignment
  );

  renderIconPicker();
  if (!$<HTMLDivElement>('preset-modal').classList.contains('hidden')) {
    renderModalShortcutStatus();
    const presetFormError = document.getElementById('preset-form-error');
    if (presetFormError && !presetFormError.classList.contains('hidden')) {
      presetFormError.textContent = t('invalidSize');
    }
  }
}

function renderIconPicker(): void {
  const picker = $<HTMLDivElement>('icon-picker');
  picker.textContent = '';
  const items: Array<{ type: DeviceType; label: string }> = [
    { type: 'mobile', label: t('iconMobile') },
    { type: 'tablet', label: t('iconTablet') },
    { type: 'laptop', label: t('iconLaptop') },
    { type: 'desktop', label: t('iconDesktop') },
  ];

  for (const item of items) {
    const isSelected = selectedIcon === item.type;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `icon-opt${isSelected ? ' active' : ''}`;
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.dataset.icon = item.type;
    const span = document.createElement('span');
    span.textContent = item.label;
    btn.append(createDeviceIcon(item.type), span);
    btn.addEventListener('click', () => {
      selectedIcon = item.type;
      renderIconPicker();
      picker.querySelector<HTMLButtonElement>(`.icon-opt[data-icon="${item.type}"]`)?.focus();
    });
    picker.appendChild(btn);
  }
}

function syncSettingsControls(): void {
  $<HTMLInputElement>('opt-tooltip-enabled').checked = settings.tooltipEnabled;
  $<HTMLSelectElement>('opt-tooltip-display').value = settings.tooltipDisplay;
  $<HTMLSelectElement>('opt-breakpoint').value = settings.breakpointPreset;
  $<HTMLInputElement>('opt-tooltip-duration').value = String(settings.tooltipDuration);
  $<HTMLSpanElement>('val-tooltip-duration').textContent =
    `${(settings.tooltipDuration / 1000).toFixed(2).replace(/\.?0+$/, '')} ${t('seconds')}`;

  $<HTMLInputElement>('opt-close-popup').checked = settings.closePopupOnResize;
  $<HTMLInputElement>('opt-sync-enabled').checked = settings.syncEnabled;
  $<HTMLInputElement>('opt-page-shortcuts').checked = settings.enablePageShortcuts;
  $<HTMLInputElement>('opt-auto-zoom').checked = settings.autoZoomOversized;
  $<HTMLSelectElement>('opt-language').value = settings.language;
  syncThemeUI();

  for (const cell of document.querySelectorAll<HTMLButtonElement>('.pos-cell')) {
    const isSelected = cell.dataset.pos === settings.tooltipPosition;
    cell.classList.toggle('active', isSelected);
    cell.setAttribute('aria-pressed', String(isSelected));
  }
}

function canReloadNow(): boolean {
  return activeWriteCount === 0 && !isReordering && dragSourceId === null;
}

async function reloadFromStorage(): Promise<void> {
  if (!canReloadNow()) {
    pendingStorageReload = true;
    return;
  }

  const seq = ++reloadSeq;
  let data: { presets: Preset[]; settings: Settings };
  try {
    data = await loadAppData();
  } catch {
    return;
  }

  if (seq !== reloadSeq) return;
  if (!canReloadNow()) {
    pendingStorageReload = true;
    return;
  }

  const prevLanguage = settings?.language;
  const prevPageShortcuts = settings?.enablePageShortcuts;
  const presetsChanged = JSON.stringify(presets) !== JSON.stringify(data.presets);
  const languageChanged = prevLanguage !== data.settings.language;
  const pageShortcutsChanged = prevPageShortcuts !== data.settings.enablePageShortcuts;

  presets = data.presets;
  settings = data.settings;

  if (languageChanged) {
    t = createTranslator(settings.language);
    renderI18n();
  }

  syncSettingsControls();
  if (presetsChanged || languageChanged || pageShortcutsChanged) {
    renderPresetTable();
  }
  if (
    (presetsChanged || pageShortcutsChanged) &&
    !languageChanged &&
    !$<HTMLDivElement>('preset-modal').classList.contains('hidden')
  ) {
    renderModalShortcutStatus();
  }
}

function flushPendingStorageReload(): void {
  if (pendingStorageReload && canReloadNow()) {
    pendingStorageReload = false;
    void reloadFromStorage();
  }
}

function shouldReloadForStorageChange(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  areaName: string
): boolean {
  const hasRelevantKey = Boolean(
    changes[STORAGE_KEYS.PRESETS] ||
      changes[STORAGE_KEYS.SETTINGS] ||
      changes[STORAGE_KEYS.SYNC_PREF]
  );
  if (!hasRelevantKey) return false;
  if (areaName !== 'local' && areaName !== 'sync') return false;

  const syncActive = Boolean(settings?.syncEnabled && ext.storage?.sync);
  if (areaName === 'local') {
    const syncPrefChange = changes[STORAGE_KEYS.SYNC_PREF];
    const syncPrefChanged =
      syncPrefChange !== undefined && syncPrefChange.oldValue !== syncPrefChange.newValue;
    return !syncActive || syncPrefChanged;
  }
  return syncActive;
}

function isChangeAlreadyReflected(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>
): boolean {
  if (!settings) return false;
  if (
    STORAGE_KEYS.SYNC_PREF in changes &&
    changes[STORAGE_KEYS.SYNC_PREF]?.newValue !== settings.syncEnabled
  ) {
    return false;
  }
  if (
    STORAGE_KEYS.SETTINGS in changes &&
    JSON.stringify(changes[STORAGE_KEYS.SETTINGS]?.newValue) !== JSON.stringify(settings)
  ) {
    return false;
  }
  if (
    STORAGE_KEYS.PRESETS in changes &&
    JSON.stringify(changes[STORAGE_KEYS.PRESETS]?.newValue) !== JSON.stringify(presets)
  ) {
    return false;
  }
  return true;
}

async function runTrackedWrite<T>(task: () => Promise<T>): Promise<T> {
  reloadSeq += 1;
  activeWriteCount += 1;
  try {
    return await task();
  } finally {
    activeWriteCount -= 1;
    flushPendingStorageReload();
  }
}

async function resyncAfterWriteFailure(): Promise<void> {
  const seq = ++reloadSeq;
  try {
    const data = await loadAppData();
    if (seq !== reloadSeq) return;
    const languageChanged = settings?.language !== data.settings.language;
    presets = data.presets;
    settings = data.settings;
    if (languageChanged) {
      t = createTranslator(settings.language);
      renderI18n();
    }
  } catch {
    // Keep last known in-memory state if reload also fails
  }
  syncSettingsControls();
  renderPresetTable();
}

async function persistPresets(
  updater: (current: Preset[]) => Preset[]
): Promise<{ ok: boolean; usedFallback: boolean }> {
  try {
    const res = await runTrackedWrite(async () => {
      const out = await mutatePresets(updater);
      presets = out.presets;
      if (out.usedFallback) {
        settings = { ...settings, syncEnabled: false };
      }
      return out;
    });
    if (res.usedFallback) {
      syncSettingsControls();
      showToast(t('syncFallbackNotice'));
    }
    return { ok: true, usedFallback: res.usedFallback };
  } catch (err) {
    console.error('[FrameSize]', err);
    await resyncAfterWriteFailure();
    showToast(t('saveFailedNotice'));
    return { ok: false, usedFallback: false };
  }
}

async function persistSettings(
  updater: (current: Settings) => Settings,
  showMsg = true
): Promise<{ ok: boolean; usedFallback: boolean }> {
  try {
    const res = await runTrackedWrite(async () => {
      const out = await mutateSettings(updater);
      const languageChanged = settings.language !== out.settings.language;
      settings = out.settings;
      return { ...out, languageChanged };
    });
    if (res.languageChanged) {
      t = createTranslator(settings.language);
      renderI18n();
      renderPresetTable();
    }
    syncSettingsControls();
    if (res.usedFallback) {
      showToast(t('syncFallbackNotice'));
    } else if (showMsg) {
      showToast(t('settingsSaved'));
    }
    return { ok: true, usedFallback: res.usedFallback };
  } catch (err) {
    console.error('[FrameSize]', err);
    await resyncAfterWriteFailure();
    showToast(t('saveFailedNotice'));
    return { ok: false, usedFallback: false };
  }
}

type RowFocusControl = 'row' | 'move-up' | 'move-down' | 'edit' | 'delete';

function announceReorder(title: string, newIndex: number, total: number): void {
  const status = document.getElementById('reorder-status');
  if (!status) return;
  status.textContent = t('presetMovedAnnouncement')
    .replace('{title}', title)
    .replace('{pos}', String(newIndex + 1))
    .replace('{total}', String(total));
}

let isReordering = false;

async function movePresetTo(
  fromIdx: number,
  toIdx: number,
  focusTarget?: { presetId: string; control: RowFocusControl }
): Promise<void> {
  if (isReordering) return;
  const movedPreset = presets[fromIdx];
  const targetPreset = presets[toIdx];
  if (!movedPreset || !targetPreset || fromIdx === toIdx) return;

  isReordering = true;
  try {
    const res = await persistPresets((current) => {
      const currentFromIdx = current.findIndex((p) => p.id === movedPreset.id);
      if (currentFromIdx < 0) return current;
      const currentTargetIdx = current.findIndex((p) => p.id === targetPreset.id);
      const resolvedToIdx =
        currentTargetIdx >= 0
          ? currentTargetIdx
          : Math.max(0, Math.min(toIdx, current.length - 1));
      return reorderItems(current, currentFromIdx, resolvedToIdx) ?? current;
    });
    if (!res.ok) return;

    renderPresetTable();
    const finalIdx = presets.findIndex((p) => p.id === movedPreset.id);
    if (finalIdx >= 0) {
      announceReorder(presets[finalIdx].title, finalIdx, presets.length);
    }

    if (focusTarget) {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(focusTarget.presetId)
          : focusTarget.presetId.replace(/"/g, '\\"');
      const row = document.querySelector<HTMLLIElement>(
        `#preset-table .preset-row[data-id="${escapedId}"]`
      );
      if (!row) return;
      if (focusTarget.control === 'row') {
        row.focus();
        return;
      }
      const preferred = row.querySelector<HTMLButtonElement>(
        `button[data-action="${focusTarget.control}"]`
      );
      if (preferred && !preferred.disabled) {
        preferred.focus();
        return;
      }
      const fallbackAction =
        focusTarget.control === 'move-up'
          ? 'move-down'
          : focusTarget.control === 'move-down'
            ? 'move-up'
            : null;
      const fallback = fallbackAction
        ? row.querySelector<HTMLButtonElement>(`button[data-action="${fallbackAction}"]`)
        : null;
      if (fallback && !fallback.disabled) {
        fallback.focus();
      } else {
        row.focus();
      }
    }
  } finally {
    isReordering = false;
    flushPendingStorageReload();
  }
}

function renderPresetTable(): void {
  const list = $<HTMLUListElement>('preset-table');
  list.textContent = '';

  const shortcutDiagnostics = diagnosePresetShortcuts(presets, {
    enablePageShortcuts: settings.enablePageShortcuts,
    commands: browserCommands,
  });
  const hasAnyShortcut = presets.some((p) => Boolean(getShortcutKey(p.shortcut)));
  $<HTMLDivElement>('presets-shortcuts-banner').classList.toggle(
    'hidden',
    settings.enablePageShortcuts || !hasAnyShortcut
  );

  for (let idx = 0; idx < presets.length; idx++) {
    const preset = presets[idx];
    const li = document.createElement('li');
    li.className = 'preset-row';
    li.draggable = true;
    li.tabIndex = 0;
    li.dataset.id = preset.id;

    li.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
      ev.preventDefault();
      ev.stopPropagation();

      const currentIdx = presets.findIndex((p) => p.id === preset.id);
      if (currentIdx < 0) return;
      const targetIdx = ev.key === 'ArrowUp' ? currentIdx - 1 : currentIdx + 1;
      if (targetIdx < 0 || targetIdx >= presets.length) return;

      const activeBtn =
        document.activeElement instanceof HTMLButtonElement
          ? (document.activeElement.dataset.action as RowFocusControl | undefined)
          : undefined;
      void movePresetTo(currentIdx, targetIdx, {
        presetId: preset.id,
        control: activeBtn ?? 'row',
      });
    });

    li.addEventListener('dragstart', () => {
      dragSourceId = preset.id;
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      dragSourceId = null;
      li.classList.remove('dragging');
      for (const el of list.querySelectorAll('.drag-over')) {
        el.classList.remove('drag-over');
      }
      flushPendingStorageReload();
    });
    li.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      if (dragSourceId && dragSourceId !== preset.id) {
        li.classList.add('drag-over');
      }
    });
    li.addEventListener('dragleave', () => {
      li.classList.remove('drag-over');
    });
    li.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      li.classList.remove('drag-over');
      if (!dragSourceId || dragSourceId === preset.id) return;
      const fromIdx = presets.findIndex((p) => p.id === dragSourceId);
      const toIdx = presets.findIndex((p) => p.id === preset.id);
      if (fromIdx < 0 || toIdx < 0) return;
      await movePresetTo(fromIdx, toIdx);
    });

    const grip = document.createElement('span');
    grip.className = 'drag-handle';
    grip.setAttribute('aria-hidden', 'true');
    setIconContent(grip, createUiIcon('grip'));

    const icon = document.createElement('span');
    icon.className = 'row-icon';
    setIconContent(icon, createDeviceIcon(preset.icon));

    const main = document.createElement('div');
    main.className = 'row-main';

    const title = document.createElement('div');
    title.className = 'row-title';
    title.textContent = preset.title;

    const sub = document.createElement('div');
    sub.className = 'row-sub';

    const dims = document.createElement('span');
    dims.textContent = formatPresetDimensions(preset.width, preset.height);
    sub.appendChild(dims);

    const badge = document.createElement('span');
    badge.className = `badge ${preset.target === 'viewport' ? 'badge-vp' : 'badge-win'}`;
    badge.textContent = preset.target === 'viewport' ? 'Viewport' : 'Window';
    sub.appendChild(badge);

    const align = document.createElement('span');
    align.textContent =
      preset.alignment === 'custom'
        ? `${getAlignmentLabel('custom')} (${preset.left ?? 0}, ${preset.top ?? 0})`
        : getAlignmentLabel(preset.alignment);
    sub.appendChild(align);

    let shortcutDescId: string | null = null;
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
      sub.appendChild(kbd);
      if (diag && diag.status !== 'active') {
        shortcutDescId = `options-shortcut-desc-${idx}`;
        const desc = document.createElement('span');
        desc.id = shortcutDescId;
        desc.className = 'sr-only';
        desc.textContent = tooltip;
        sub.appendChild(desc);
        li.setAttribute('aria-describedby', shortcutDescId);
      }
    }

    main.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    const moveUpBtn = document.createElement('button');
    moveUpBtn.type = 'button';
    moveUpBtn.className = 'icon-action';
    moveUpBtn.dataset.action = 'move-up';
    moveUpBtn.title = `${t('moveUp')} (Alt+↑)`;
    moveUpBtn.setAttribute('aria-label', `${t('moveUp')}: ${preset.title}`);
    moveUpBtn.disabled = idx === 0;
    setIconContent(moveUpBtn, createUiIcon('arrowUp'));
    moveUpBtn.addEventListener('click', () => {
      const currentIdx = presets.findIndex((p) => p.id === preset.id);
      if (currentIdx > 0) {
        void movePresetTo(currentIdx, currentIdx - 1, {
          presetId: preset.id,
          control: 'move-up',
        });
      }
    });

    const moveDownBtn = document.createElement('button');
    moveDownBtn.type = 'button';
    moveDownBtn.className = 'icon-action';
    moveDownBtn.dataset.action = 'move-down';
    moveDownBtn.title = `${t('moveDown')} (Alt+↓)`;
    moveDownBtn.setAttribute('aria-label', `${t('moveDown')}: ${preset.title}`);
    moveDownBtn.disabled = idx === presets.length - 1;
    setIconContent(moveDownBtn, createUiIcon('arrowDown'));
    moveDownBtn.addEventListener('click', () => {
      const currentIdx = presets.findIndex((p) => p.id === preset.id);
      if (currentIdx >= 0 && currentIdx < presets.length - 1) {
        void movePresetTo(currentIdx, currentIdx + 1, {
          presetId: preset.id,
          control: 'move-down',
        });
      }
    });

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'icon-action';
    editBtn.dataset.action = 'edit';
    editBtn.title = t('edit');
    editBtn.setAttribute('aria-label', `${t('edit')}: ${preset.title}`);
    if (shortcutDescId) {
      editBtn.setAttribute('aria-describedby', shortcutDescId);
    }
    setIconContent(editBtn, createUiIcon('edit'));
    editBtn.addEventListener('click', () => openPresetModal(preset));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-action danger';
    delBtn.dataset.action = 'delete';
    delBtn.title = t('delete');
    delBtn.setAttribute('aria-label', `${t('delete')}: ${preset.title}`);
    setIconContent(delBtn, createUiIcon('trash'));
    delBtn.addEventListener('click', async () => {
      const res = await persistPresets((current) => current.filter((p) => p.id !== preset.id));
      if (res.ok) {
        renderPresetTable();
      }
    });

    actions.append(moveUpBtn, moveDownBtn, editBtn, delBtn);
    li.append(grip, icon, main, actions);
    list.appendChild(li);
  }
}

function areBrowserCommandsEqual(
  a: readonly BrowserCommandShortcut[],
  b: readonly BrowserCommandShortcut[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].name !== b[i].name ||
      a[i].shortcut !== b[i].shortcut ||
      a[i].description !== b[i].description
    ) {
      return false;
    }
  }
  return true;
}

async function refreshBrowserCommands(): Promise<void> {
  if (isRefreshingCommands) return;
  isRefreshingCommands = true;
  try {
    const latest = await loadBrowserCommandShortcuts();
    if (areBrowserCommandsEqual(browserCommands, latest)) return;
    browserCommands = latest;
    renderPresetTable();
    if (!$<HTMLDivElement>('preset-modal').classList.contains('hidden')) {
      renderModalShortcutStatus();
    }
  } finally {
    isRefreshingCommands = false;
  }
}

function renderModalShortcutStatus(restoreFocusTo: 'save' | 'shortcut' = 'shortcut'): void {
  const statusEl = $<HTMLDivElement>('f-shortcut-status');
  const hadFocusInStatus = Boolean(
    document.activeElement &&
      typeof statusEl.contains === 'function' &&
      statusEl.contains(document.activeElement)
  );
  const rawShortcut = $<HTMLInputElement>('f-shortcut').value;
  const evaluation = evaluateDraftShortcut(rawShortcut, presets, {
    editingPresetId,
    enablePageShortcuts: settings.enablePageShortcuts,
    commands: browserCommands,
  });

  try {
    statusEl.replaceChildren();
    statusEl.classList.remove('is-warning', 'is-info', 'is-disabled');

    if (!evaluation.shortcut || !evaluation.normalizedKey) {
      pendingReassignShortcutKey = null;
      statusEl.classList.add('hidden');
      return;
    }

    if (pendingReassignShortcutKey && pendingReassignShortcutKey !== evaluation.normalizedKey) {
      pendingReassignShortcutKey = null;
    }

    if (evaluation.conflict?.kind === 'browser-command') {
      pendingReassignShortcutKey = null;
      const commandLabel = getBrowserCommandDisplayName(evaluation.conflict.command, t);
      const text = document.createElement('span');
      text.className = 'shortcut-status-text';
      text.textContent = t('shortcutModalCommandWarning')
        .replace('{shortcut}', evaluation.shortcut)
        .replace('{command}', commandLabel);
      statusEl.appendChild(text);
      statusEl.classList.add('is-warning');
      statusEl.classList.remove('hidden');
      return;
    }

    if (evaluation.conflict?.kind === 'duplicate-preset') {
      const conflictingTitle = evaluation.conflict.conflictingPresetTitle;
      if (pendingReassignShortcutKey === evaluation.normalizedKey) {
        const text = document.createElement('span');
        text.className = 'shortcut-status-text';
        text.textContent = t('shortcutModalReassignPending')
          .replace('{shortcut}', evaluation.shortcut)
          .replace('{title}', conflictingTitle);
        statusEl.appendChild(text);
        statusEl.classList.add('is-info');
        statusEl.classList.remove('hidden');
        return;
      }

      const text = document.createElement('span');
      text.className = 'shortcut-status-text';
      const warningKey: I18nKey =
        evaluation.duplicatePrecedence === 'active-shadows-other'
          ? 'shortcutModalDuplicateActiveWarning'
          : 'shortcutModalDuplicateWarning';
      text.textContent = t(warningKey)
        .replace(/\{shortcut\}/g, evaluation.shortcut)
        .replace(/\{title\}/g, conflictingTitle);

      const reassignBtn = document.createElement('button');
      reassignBtn.type = 'button';
      reassignBtn.className = 'shortcut-reassign-btn';
      reassignBtn.id = 'btn-reassign-shortcut';
      reassignBtn.textContent = t('shortcutReassignAction');
      const targetKey = evaluation.normalizedKey;
      reassignBtn.addEventListener('click', () => {
        pendingReassignShortcutKey = targetKey;
        renderModalShortcutStatus('save');
        const saveBtn = $<HTMLButtonElement>('btn-save-modal');
        if (document.activeElement !== saveBtn) {
          saveBtn.focus();
        }
      });

      statusEl.append(text, reassignBtn);
      statusEl.classList.add('is-warning');
      statusEl.classList.remove('hidden');
      return;
    }

    if (evaluation.isPageShortcutsDisabled) {
      const text = document.createElement('span');
      text.className = 'shortcut-status-text';
      text.textContent = t('shortcutModalDisabledHint');
      statusEl.appendChild(text);
      statusEl.classList.add('is-disabled');
      statusEl.classList.remove('hidden');
      return;
    }

    statusEl.classList.add('hidden');
  } finally {
    if (
      hadFocusInStatus &&
      (!document.activeElement ||
        typeof statusEl.contains !== 'function' ||
        !statusEl.contains(document.activeElement))
    ) {
      if (restoreFocusTo === 'save') {
        $<HTMLButtonElement>('btn-save-modal').focus();
      } else {
        $<HTMLInputElement>('f-shortcut').focus();
      }
    }
  }
}

function clearPresetFormError(): void {
  const errorEl = document.getElementById('preset-form-error');
  if (errorEl) {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  }
  const widthInput = document.getElementById('f-width');
  const heightInput = document.getElementById('f-height');
  widthInput?.removeAttribute?.('aria-invalid');
  widthInput?.removeAttribute?.('aria-describedby');
  heightInput?.removeAttribute?.('aria-invalid');
  heightInput?.removeAttribute?.('aria-describedby');
}

function showPresetFormError(message: string): void {
  const errorEl = document.getElementById('preset-form-error');
  if (errorEl) {
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  }
  const widthInput = $<HTMLInputElement>('f-width');
  const heightInput = $<HTMLInputElement>('f-height');
  const wTrimmed = widthInput.value.trim();
  const hTrimmed = heightInput.value.trim();
  const wNum = wTrimmed ? Number(wTrimmed) : null;
  const hNum = hTrimmed ? Number(hTrimmed) : null;
  const bothEmpty = wNum === null && hNum === null;
  const wInvalid = bothEmpty || (wNum !== null && (!Number.isFinite(wNum) || wNum < MIN_WINDOW_SIZE));
  const hInvalid = bothEmpty || (hNum !== null && (!Number.isFinite(hNum) || hNum < MIN_WINDOW_SIZE));

  if (wInvalid) {
    widthInput.setAttribute('aria-invalid', 'true');
    widthInput.setAttribute('aria-describedby', 'preset-form-error');
  } else {
    widthInput.removeAttribute?.('aria-invalid');
    widthInput.removeAttribute?.('aria-describedby');
  }
  if (hInvalid) {
    heightInput.setAttribute('aria-invalid', 'true');
    heightInput.setAttribute('aria-describedby', 'preset-form-error');
  } else {
    heightInput.removeAttribute?.('aria-invalid');
    heightInput.removeAttribute?.('aria-describedby');
  }

  const firstInvalid = wInvalid ? widthInput : heightInput;
  if (typeof firstInvalid.focus === 'function') {
    firstInvalid.focus();
  }
}

function openPresetModal(preset?: Preset): void {
  lastModalTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lastModalPresetId = preset ? preset.id : null;
  editingPresetId = preset ? preset.id : null;
  pendingReassignShortcutKey = null;
  clearPresetFormError();
  $<HTMLHeadingElement>('modal-title').textContent = preset ? t('editPreset') : t('addPreset');

  $<HTMLInputElement>('f-title').value = preset?.title ?? '';
  $<HTMLInputElement>('f-width').value =
    preset?.width !== null && preset?.width !== undefined ? String(preset.width) : '';
  $<HTMLInputElement>('f-height').value =
    preset?.height !== null && preset?.height !== undefined ? String(preset.height) : '';
  $<HTMLSelectElement>('f-target').value = preset?.target ?? 'viewport';
  $<HTMLSelectElement>('f-alignment').value = preset?.alignment ?? 'center';
  $<HTMLInputElement>('f-left').value = preset?.left !== undefined ? String(preset.left) : '0';
  $<HTMLInputElement>('f-top').value = preset?.top !== undefined ? String(preset.top) : '0';
  $<HTMLInputElement>('f-shortcut').value = preset?.shortcut ?? '';

  selectedIcon = preset?.icon ?? 'desktop';
  renderIconPicker();
  renderModalShortcutStatus();

  const isCustomPos = ($<HTMLSelectElement>('f-alignment').value as WindowAlignment) === 'custom';
  $<HTMLDivElement>('custom-pos-fields').classList.toggle('hidden', !isCustomPos);

  const layout = document.querySelector<HTMLElement>('.layout');
  if (layout) layout.inert = true;

  $<HTMLDivElement>('preset-modal').classList.remove('hidden');
  $<HTMLInputElement>('f-title').focus();
}

function closePresetModal(): void {
  clearPresetFormError();
  $<HTMLDivElement>('preset-modal').classList.add('hidden');
  const layout = document.querySelector<HTMLElement>('.layout');
  if (layout) layout.inert = false;

  const restoreTarget = resolveRestoreFocusTarget<HTMLElement>({
    trigger: lastModalTrigger,
    editedPresetId: lastModalPresetId,
    findRowEditButton: (presetId) => {
      for (const row of document.querySelectorAll<HTMLLIElement>('.preset-row')) {
        if (row.dataset.id === presetId) {
          return row.querySelector<HTMLButtonElement>('button[data-action="edit"]');
        }
      }
      return null;
    },
    fallback: $<HTMLButtonElement>('btn-add-preset'),
  });

  editingPresetId = null;
  pendingReassignShortcutKey = null;
  lastModalTrigger = null;
  lastModalPresetId = null;
  restoreTarget?.focus();
}

function activateTab(tabName: string): void {
  const validTab = document.querySelector<HTMLButtonElement>(`.nav-item[data-tab="${tabName}"]`);
  if (!validTab) return;
  activeTabName = tabName;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.nav-item')) {
    const isActive = b === validTab;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-selected', String(isActive));
  }
  for (const p of document.querySelectorAll<HTMLElement>('.panel')) {
    p.classList.toggle('active', p.id === `panel-${tabName}`);
  }
  syncHeaderbarTitle();
}

function bindEvents(): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('.nav-item')) {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      if (targetTab) {
        activateTab(targetTab);
      }
    });
  }

  $<HTMLButtonElement>('btn-add-preset').addEventListener('click', () => openPresetModal());

  $<HTMLButtonElement>('btn-goto-general-shortcuts').addEventListener('click', () => {
    activateTab('general');
    $<HTMLInputElement>('opt-page-shortcuts').focus();
  });

  $<HTMLButtonElement>('btn-reset-defaults').addEventListener('click', async () => {
    if (!window.confirm(t('resetDefaultsConfirm'))) return;
    const res = await persistPresets(() => DEFAULT_PRESETS.map((p) => ({ ...p })));
    if (!res.ok) return;
    renderPresetTable();
    if (!res.usedFallback) {
      showToast(t('settingsSaved'));
    }
  });

  $<HTMLSelectElement>('f-alignment').addEventListener('change', (ev) => {
    const val = (ev.target as HTMLSelectElement).value as WindowAlignment;
    $<HTMLDivElement>('custom-pos-fields').classList.toggle('hidden', val !== 'custom');
  });

  const shortcutInput = $<HTMLInputElement>('f-shortcut');
  shortcutInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab' || ev.key === 'Escape') return;
    ev.preventDefault();
    if (ev.key === 'Backspace' || ev.key === 'Delete') {
      shortcutInput.value = '';
      pendingReassignShortcutKey = null;
      renderModalShortcutStatus();
      return;
    }
    const combo = normalizeShortcutFromEvent(ev);
    if (combo) {
      shortcutInput.value = combo;
      pendingReassignShortcutKey = null;
      renderModalShortcutStatus();
    }
  });

  $<HTMLButtonElement>('btn-clear-shortcut').addEventListener('click', () => {
    shortcutInput.value = '';
    pendingReassignShortcutKey = null;
    renderModalShortcutStatus();
  });

  $<HTMLButtonElement>('btn-cancel-modal').addEventListener('click', closePresetModal);
  const modalBackdrop = $<HTMLDivElement>('preset-modal');
  modalBackdrop.addEventListener('click', (ev) => {
    if (ev.target === modalBackdrop) {
      closePresetModal();
    }
  });

  document.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (modalBackdrop.classList.contains('hidden')) return;

    if (ev.key === 'Escape') {
      ev.preventDefault();
      closePresetModal();
      return;
    }

    if (ev.key === 'Tab') {
      const dialog = modalBackdrop.querySelector<HTMLElement>('.modal');
      if (!dialog) return;
      const focusables = getFocusableElements<HTMLElement>(dialog);
      if (focusables.length === 0) {
        ev.preventDefault();
        return;
      }
      const nextTarget = getTabTrapTarget(focusables, document.activeElement, ev.shiftKey);
      if (nextTarget) {
        ev.preventDefault();
        nextTarget.focus();
      }
    }
  });

  $<HTMLInputElement>('f-width').addEventListener('input', clearPresetFormError);
  $<HTMLInputElement>('f-height').addEventListener('input', clearPresetFormError);

  $<HTMLFormElement>('preset-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const title = $<HTMLInputElement>('f-title').value.trim();
    const parsed = parseDimensionInputs(
      $<HTMLInputElement>('f-width').value,
      $<HTMLInputElement>('f-height').value
    );
    if (!parsed) {
      showPresetFormError(t('invalidSize'));
      return;
    }
    clearPresetFormError();
    const { width, height } = parsed;

    const alignment = $<HTMLSelectElement>('f-alignment').value as WindowAlignment;
    const leftRaw = $<HTMLInputElement>('f-left').value.trim();
    const topRaw = $<HTMLInputElement>('f-top').value.trim();
    const leftNum = leftRaw ? Number(leftRaw) : NaN;
    const topNum = topRaw ? Number(topRaw) : NaN;
    const shortcut = $<HTMLInputElement>('f-shortcut').value.trim() || undefined;

    const item: Preset = {
      id: editingPresetId ?? generatePresetId(),
      title: title || formatPresetDimensions(width, height),
      width,
      height,
      target: $<HTMLSelectElement>('f-target').value as ResizeTarget,
      icon: selectedIcon,
      alignment,
      left: alignment === 'custom' && Number.isFinite(leftNum) ? Math.round(leftNum) : undefined,
      top: alignment === 'custom' && Number.isFinite(topNum) ? Math.round(topNum) : undefined,
      shortcut,
    };

    const submittedShortcutKey = getShortcutKey(shortcut);
    const shouldReassign = Boolean(
      submittedShortcutKey && pendingReassignShortcutKey === submittedShortcutKey
    );
    const targetEditId = editingPresetId;
    const res = await persistPresets((current) => {
      const basePresets = shouldReassign
        ? current.map((p) =>
            p.id !== item.id && getShortcutKey(p.shortcut) === submittedShortcutKey
              ? { ...p, shortcut: undefined }
              : p
          )
        : current;
      if (targetEditId) {
        const exists = basePresets.some((p) => p.id === targetEditId);
        return exists
          ? basePresets.map((p) => (p.id === targetEditId ? item : p))
          : [...basePresets, item];
      }
      return [...basePresets, item];
    });
    if (!res.ok) return;
    renderPresetTable();
    closePresetModal();
    if (!res.usedFallback) {
      showToast(t('settingsSaved'));
    }
  });

  // Tooltip settings
  $<HTMLInputElement>('opt-tooltip-enabled').addEventListener('change', async (ev) => {
    const enabled = (ev.target as HTMLInputElement).checked;
    await persistSettings((current) => ({ ...current, tooltipEnabled: enabled }));
  });

  $<HTMLSelectElement>('opt-tooltip-display').addEventListener('change', async (ev) => {
    const display = (ev.target as HTMLSelectElement).value as TooltipDisplayMode;
    await persistSettings((current) => ({ ...current, tooltipDisplay: display }));
  });

  $<HTMLSelectElement>('opt-breakpoint').addEventListener('change', async (ev) => {
    const breakpoint = (ev.target as HTMLSelectElement).value as BreakpointPreset;
    await persistSettings((current) => ({ ...current, breakpointPreset: breakpoint }));
  });

  for (const cell of document.querySelectorAll<HTMLButtonElement>('.pos-cell')) {
    cell.addEventListener('click', async () => {
      const nextPos = cell.dataset.pos as TooltipPosition;
      await persistSettings((current) => ({ ...current, tooltipPosition: nextPos }));
    });
  }

  $<HTMLInputElement>('opt-tooltip-duration').addEventListener('input', (ev) => {
    const ms = Number((ev.target as HTMLInputElement).value);
    $<HTMLSpanElement>('val-tooltip-duration').textContent =
      `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')} ${t('seconds')}`;
  });
  $<HTMLInputElement>('opt-tooltip-duration').addEventListener('change', async (ev) => {
    const ms = Number((ev.target as HTMLInputElement).value);
    await persistSettings((current) => ({ ...current, tooltipDuration: ms }));
  });

  // General settings
  $<HTMLInputElement>('opt-close-popup').addEventListener('change', async (ev) => {
    const closePopup = (ev.target as HTMLInputElement).checked;
    await persistSettings((current) => ({ ...current, closePopupOnResize: closePopup }));
  });

  $<HTMLInputElement>('opt-sync-enabled').addEventListener('change', async (ev) => {
    const wantSync = (ev.target as HTMLInputElement).checked;
    if (!wantSync) {
      await persistSettings((current) => ({ ...current, syncEnabled: false }));
      return;
    }

    try {
      const res = await runTrackedWrite(async () => {
        const out = await enableCloudSyncLatest();
        const languageChanged = settings.language !== out.settings.language;
        presets = out.presets;
        settings = out.settings;
        return { ...out, languageChanged };
      });
      if (res.languageChanged) {
        t = createTranslator(settings.language);
        renderI18n();
      }
      syncSettingsControls();
      renderPresetTable();
      if (res.usedFallback) {
        showToast(t('syncFallbackNotice'));
        return;
      }
      showToast(t('settingsSaved'));
    } catch (err) {
      console.error('[FrameSize]', err);
      await resyncAfterWriteFailure();
      showToast(t('saveFailedNotice'));
    }
  });

  $<HTMLInputElement>('opt-page-shortcuts').addEventListener('change', async (ev) => {
    const enableShortcuts = (ev.target as HTMLInputElement).checked;
    await persistSettings((current) => ({ ...current, enablePageShortcuts: enableShortcuts }));
    renderPresetTable();
    if (!$<HTMLDivElement>('preset-modal').classList.contains('hidden')) {
      renderModalShortcutStatus();
    }
  });

  $<HTMLInputElement>('opt-auto-zoom').addEventListener('change', async (ev) => {
    const autoZoom = (ev.target as HTMLInputElement).checked;
    await persistSettings((current) => ({ ...current, autoZoomOversized: autoZoom }));
  });

  $<HTMLSelectElement>('opt-language').addEventListener('change', async (ev) => {
    const nextLanguage = (ev.target as HTMLSelectElement).value as LanguageSetting;
    await persistSettings((current) => ({ ...current, language: nextLanguage }));
  });

  const themeToggleBtn = document.getElementById('btn-theme-toggle');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', async () => {
      const nextTheme = toggleThemeSetting(currentEffectiveTheme);
      await persistSettings((current) => ({ ...current, theme: nextTheme }), false);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('.theme-seg-btn')) {
    btn.addEventListener('click', async () => {
      const nextTheme = btn.dataset.themeMode as ThemeSetting | undefined;
      if (!nextTheme || nextTheme === settings.theme) return;
      await persistSettings((current) => ({ ...current, theme: nextTheme }));
    });
  }

  $<HTMLButtonElement>('btn-open-shortcuts').addEventListener('click', () => {
    void ext.tabs.create({ url: getShortcutsPageUrl() });
  });

  $<HTMLButtonElement>('btn-copy-url').addEventListener('click', async () => {
    const url = getShortcutsPageUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast(t('copied'));
    } catch {
      // ignore
    }
  });

  // Backup: Export & Import
  $<HTMLButtonElement>('btn-export').addEventListener('click', () => {
    const bundle = buildExportBundle(presets, settings);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const dateStr = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `framesize-backup-${dateStr}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  const fileInput = $<HTMLInputElement>('file-import');
  $<HTMLButtonElement>('btn-import').addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    let imported: { presets: Preset[]; settings?: Settings };
    try {
      const text = await file.text();
      imported = parseImportedConfig(text);
    } catch {
      showToast(t('importError'));
      return;
    }

    const mode =
      document.querySelector<HTMLInputElement>('input[name="import-mode"]:checked')?.value ??
      'replace';

    try {
      const res = await runTrackedWrite(async () => {
        if (mode === 'merge') {
          const presetsRes = await mutatePresets((current) => {
            const existingIds = new Set(current.map((p) => p.id));
            const appended = imported.presets.map((p) =>
              existingIds.has(p.id)
                ? {
                    ...p,
                    id: generatePresetId(),
                  }
                : p
            );
            return [...current, ...appended];
          });
          presets = presetsRes.presets;
          if (presetsRes.usedFallback) {
            settings = { ...settings, syncEnabled: false };
          }
          return { usedFallback: presetsRes.usedFallback, languageChanged: false };
        }

        const replaceRes = await replaceAppData(imported.presets, imported.settings);
        const languageChanged = Boolean(
          replaceRes.settings && settings.language !== replaceRes.settings.language
        );
        presets = replaceRes.presets;
        if (replaceRes.settings) {
          settings = replaceRes.settings;
        }
        if (replaceRes.usedFallback) {
          settings = { ...settings, syncEnabled: false };
        }
        return { usedFallback: replaceRes.usedFallback, languageChanged };
      });

      if (res.languageChanged) {
        t = createTranslator(settings.language);
        renderI18n();
      }
      syncSettingsControls();
      renderPresetTable();
      if (res.usedFallback) {
        showToast(t('syncFallbackNotice'));
      } else {
        const conflictCount = countShortcutConflicts(presets, browserCommands);
        if (conflictCount > 0) {
          showToast(t('importSuccessWithConflicts').replace('{count}', String(conflictCount)));
        } else {
          showToast(t('importSuccess'));
        }
      }
    } catch (err) {
      console.error('[FrameSize]', err);
      await resyncAfterWriteFailure();
      showToast(t('saveFailedNotice'));
    }
  });
}

export async function init(): Promise<void> {
  const [data, commands] = await Promise.all([loadAppData(), loadBrowserCommandShortcuts()]);
  presets = data.presets;
  settings = data.settings;
  browserCommands = commands;
  t = createTranslator(settings.language);

  renderI18n();
  syncSettingsControls();
  renderPresetTable();
  bindEvents();

  watchSystemTheme(
    () => settings?.theme ?? 'system',
    () => {
      syncThemeUI();
    }
  );

  if (ext.storage?.onChanged) {
    ext.storage.onChanged.addListener((changes, areaName) => {
      if (!shouldReloadForStorageChange(changes, areaName)) return;
      if (activeWriteCount > 0) {
        pendingStorageReload = true;
        return;
      }
      if (isChangeAlreadyReflected(changes)) return;
      void reloadFromStorage();
    });
  }

  const syncTabFromHash = (): void => {
    const hashTab = window.location.hash.replace(/^#(?:tab=)?/, '');
    if (hashTab) {
      activateTab(hashTab);
    }
  };
  syncTabFromHash();
  window.addEventListener('hashchange', syncTabFromHash);
  window.addEventListener('focus', () => {
    void refreshBrowserCommands();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void refreshBrowserCommands();
    }
  });
}

if (typeof document !== 'undefined' && document.getElementById('preset-table')) {
  void init();
}
