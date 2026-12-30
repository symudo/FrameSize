import {
  CATALOG_CATEGORIES,
  createPresetFromCatalogDevice,
  DEVICE_CATALOG,
  filterCatalogDevices,
  isCatalogDeviceAdded,
  type CatalogCategory,
  type CatalogDevice,
} from '../shared/catalog';
import { DEFAULT_PRESETS } from '../shared/defaults';
import { ext, getShortcutsPageUrl, isFirefox } from '../shared/ext';
import { normalizeShortcutFromEvent } from '../shared/geometry';
import { createTranslator, type I18nKey } from '../shared/i18n';
import { createDeviceIcon, createUiIcon, setIconContent } from '../shared/icons';
import {
  buildExportBundle,
  loadAppData,
  parseImportedConfig,
  savePresets,
  saveSettings,
} from '../shared/storage';
import type {
  BreakpointPreset,
  DeviceType,
  LanguageSetting,
  Preset,
  ResizeTarget,
  Settings,
  TooltipDisplayMode,
  TooltipPosition,
  WindowAlignment,
} from '../shared/types';

let presets: Preset[] = [];
let settings!: Settings;
let t: (key: I18nKey) => string = createTranslator('auto');
let editingPresetId: string | null = null;
let selectedIcon: DeviceType = 'desktop';
let dragSourceId: string | null = null;
let toastTimer: number | null = null;
let catalogQuery = '';
let catalogCategory: CatalogCategory = 'all';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function showToast(text: string): void {
  const el = $<HTMLDivElement>('toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove('show');
    toastTimer = null;
  }, 2400);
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
  setIconContent($<HTMLSpanElement>('brand-icon'), createUiIcon('logo'));
  const ver = ext.runtime?.getManifest?.()?.version;
  if (ver) {
    $<HTMLDivElement>('brand-ver').textContent = `v${ver}`;
  }

  $<HTMLButtonElement>('nav-presets').textContent = t('navPresets');
  $<HTMLButtonElement>('nav-tooltip').textContent = t('navTooltip');
  $<HTMLButtonElement>('nav-general').textContent = t('navGeneral');
  $<HTMLButtonElement>('nav-backup').textContent = t('navBackup');

  $<HTMLHeadingElement>('heading-presets').textContent = t('navPresets');
  $<HTMLParagraphElement>('subtitle-drag').textContent = t('dragToReorder');
  $<HTMLButtonElement>('btn-reset-defaults').textContent = t('resetDefaults');
  const browseCatalogBtn = $<HTMLButtonElement>('btn-browse-catalog');
  const browseLabel = document.createElement('span');
  browseLabel.textContent = t('browseCatalog');
  browseCatalogBtn.replaceChildren(createUiIcon('catalog'), browseLabel);
  $<HTMLButtonElement>('btn-add-preset').textContent = `+ ${t('addPreset')}`;

  // Tooltip section
  $<HTMLHeadingElement>('heading-tooltip').textContent = t('tooltipSectionTitle');
  $<HTMLDivElement>('lbl-tooltip-enabled').textContent = t('tooltipEnabledLabel');
  $<HTMLDivElement>('desc-tooltip-enabled').textContent = t('tooltipEnabledDesc');
  $<HTMLDivElement>('lbl-tooltip-display').textContent = t('tooltipDisplayLabel');
  $<HTMLDivElement>('lbl-breakpoint').textContent = t('breakpointLabel');
  $<HTMLDivElement>('lbl-tooltip-position').textContent = t('tooltipPositionLabel');
  $<HTMLDivElement>('lbl-tooltip-duration').textContent = t('tooltipDurationLabel');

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
    cell.textContent = posLabels[p];
    cell.classList.toggle('active', settings.tooltipPosition === p);
  }

  // General section
  $<HTMLHeadingElement>('heading-general').textContent = t('generalSectionTitle');
  $<HTMLDivElement>('lbl-close-popup').textContent = t('closePopupLabel');
  $<HTMLDivElement>('desc-close-popup').textContent = t('closePopupDesc');
  $<HTMLDivElement>('lbl-sync-enabled').textContent = t('syncEnabledLabel');
  $<HTMLDivElement>('desc-sync-enabled').textContent = t('syncEnabledDesc');
  $<HTMLDivElement>('lbl-page-shortcuts').textContent = t('pageShortcutsLabel');
  $<HTMLDivElement>('desc-page-shortcuts').textContent = t('pageShortcutsDesc');
  $<HTMLDivElement>('lbl-auto-zoom').textContent = t('autoZoomLabel');
  $<HTMLDivElement>('desc-auto-zoom').textContent = t('autoZoomDesc');
  $<HTMLDivElement>('lbl-language').textContent = t('languageLabel');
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
  $<HTMLLabelElement>('lbl-f-icon').textContent = t('presetIcon');
  $<HTMLLabelElement>('lbl-f-shortcut').textContent = t('presetShortcut');
  $<HTMLInputElement>('f-shortcut').placeholder = t('shortcutPlaceholder');
  $<HTMLButtonElement>('btn-clear-shortcut').textContent = t('shortcutClear');
  $<HTMLButtonElement>('btn-cancel-modal').textContent = t('cancel');
  $<HTMLButtonElement>('btn-save-modal').textContent = t('save');

  populateSelect(
    $<HTMLSelectElement>('f-target'),
    [
      { value: 'viewport', label: t('targetViewport') },
      { value: 'window', label: t('targetWindow') },
    ],
    'viewport'
  );

  populateSelect(
    $<HTMLSelectElement>('f-alignment'),
    [
      { value: 'keep', label: t('alignKeep') },
      { value: 'center', label: t('alignCenter') },
      { value: 'top-left', label: t('alignTopLeft') },
      { value: 'top-right', label: t('alignTopRight') },
      { value: 'bottom-left', label: t('alignBottomLeft') },
      { value: 'bottom-right', label: t('alignBottomRight') },
      { value: 'custom', label: t('alignCustom') },
    ],
    'center'
  );

  renderIconPicker();

  // Catalog modal static labels
  $<HTMLHeadingElement>('catalog-modal-title').textContent = t('catalogTitle');
  $<HTMLParagraphElement>('catalog-modal-subtitle').textContent = t('catalogSubtitle');
  $<HTMLInputElement>('catalog-search').placeholder = t('catalogSearchPlaceholder');
  setIconContent($<HTMLSpanElement>('catalog-search-icon'), createUiIcon('search'));

  const closeCatalogBtn = $<HTMLButtonElement>('btn-close-catalog');
  closeCatalogBtn.title = t('close');
  closeCatalogBtn.setAttribute('aria-label', t('close'));
  setIconContent(closeCatalogBtn, createUiIcon('close'));

  const clearCatalogSearchBtn = $<HTMLButtonElement>('btn-clear-catalog-search');
  clearCatalogSearchBtn.title = t('clearSearch');
  clearCatalogSearchBtn.setAttribute('aria-label', t('clearSearch'));
  setIconContent(clearCatalogSearchBtn, createUiIcon('close'));

  renderCatalogCategories();
  renderCatalogList();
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

function renderCatalogCategories(): void {
  const container = $<HTMLDivElement>('catalog-categories');
  container.textContent = '';

  for (const cat of CATALOG_CATEGORIES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-chip${catalogCategory === cat ? ' active' : ''}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(catalogCategory === cat));
    btn.dataset.category = cat;
    btn.textContent = getCategoryLabel(cat);
    btn.addEventListener('click', () => {
      catalogCategory = cat;
      renderCatalogCategories();
      renderCatalogList();
    });
    container.appendChild(btn);
  }
}

function renderCatalogList(): void {
  const list = $<HTMLUListElement>('catalog-list');
  const countEl = $<HTMLSpanElement>('catalog-count');
  const clearBtn = $<HTMLButtonElement>('btn-clear-catalog-search');

  clearBtn.classList.toggle('hidden', catalogQuery.length === 0);

  const filtered = filterCatalogDevices(DEVICE_CATALOG, catalogQuery, catalogCategory);
  countEl.textContent = `${filtered.length} ${t('catalogCountSuffix')}`;
  list.textContent = '';

  if (filtered.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'catalog-empty';

    const msg = document.createElement('p');
    msg.textContent = t('catalogEmpty');

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-secondary btn-sm';
    resetBtn.textContent = t('clearFilters');
    resetBtn.addEventListener('click', () => {
      catalogQuery = '';
      catalogCategory = 'all';
      $<HTMLInputElement>('catalog-search').value = '';
      renderCatalogCategories();
      renderCatalogList();
      $<HTMLInputElement>('catalog-search').focus();
    });

    empty.append(msg, resetBtn);
    list.appendChild(empty);
    return;
  }

  for (const device of filtered) {
    const li = document.createElement('li');
    li.className = 'catalog-row';

    const iconWrap = document.createElement('span');
    iconWrap.className = 'row-icon';
    setIconContent(iconWrap, createDeviceIcon(device.icon));

    const main = document.createElement('div');
    main.className = 'catalog-row-main';

    const title = document.createElement('div');
    title.className = 'catalog-row-title';
    title.textContent = device.title;
    title.title = device.title;

    const meta = document.createElement('div');
    meta.className = 'catalog-row-meta';

    const dims = document.createElement('span');
    dims.textContent = `${device.width} × ${device.height}`;
    meta.appendChild(dims);

    const badge = document.createElement('span');
    badge.className = `badge ${device.target === 'viewport' ? 'badge-vp' : 'badge-win'}`;
    badge.textContent = device.target === 'viewport' ? 'Viewport' : 'Window';
    meta.appendChild(badge);

    const brand = document.createElement('span');
    brand.className = 'catalog-brand';
    brand.textContent = device.brand;
    meta.appendChild(brand);

    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'catalog-row-actions';

    const customizeBtn = document.createElement('button');
    customizeBtn.type = 'button';
    customizeBtn.className = 'btn-secondary btn-sm';
    customizeBtn.textContent = t('catalogCustomize');
    customizeBtn.addEventListener('click', () => {
      closeCatalogModal();
      openPresetModal(createPresetFromCatalogDevice(device, presets), true);
    });
    actions.appendChild(customizeBtn);

    const added = isCatalogDeviceAdded(device, presets);
    if (added) {
      const addedBtn = document.createElement('button');
      addedBtn.type = 'button';
      addedBtn.className = 'btn-added';
      addedBtn.disabled = true;
      const addedLabel = document.createElement('span');
      addedLabel.textContent = t('catalogAdded');
      addedBtn.append(createUiIcon('check'), addedLabel);
      actions.appendChild(addedBtn);
    } else {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn-primary btn-sm';
      addBtn.textContent = `+ ${t('catalogAdd')}`;
      addBtn.addEventListener('click', async () => {
        await addCatalogDevice(device);
      });
      actions.appendChild(addBtn);
    }

    li.append(iconWrap, main, actions);
    list.appendChild(li);
  }
}

async function addCatalogDevice(device: CatalogDevice): Promise<void> {
  if (isCatalogDeviceAdded(device, presets)) {
    renderCatalogList();
    return;
  }
  const newPreset = createPresetFromCatalogDevice(device, presets);
  presets = [...presets, newPreset];
  await persistPresets();
  renderPresetTable();
  renderCatalogList();
  showToast(t('catalogAddedToast'));
}

function openCatalogModal(): void {
  renderCatalogCategories();
  renderCatalogList();
  $<HTMLDivElement>('catalog-modal').classList.remove('hidden');
  $<HTMLInputElement>('catalog-search').focus();
}

function closeCatalogModal(): void {
  $<HTMLDivElement>('catalog-modal').classList.add('hidden');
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
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `icon-opt${selectedIcon === item.type ? ' active' : ''}`;
    const span = document.createElement('span');
    span.textContent = item.label;
    btn.append(createDeviceIcon(item.type), span);
    btn.addEventListener('click', () => {
      selectedIcon = item.type;
      renderIconPicker();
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

  for (const cell of document.querySelectorAll<HTMLButtonElement>('.pos-cell')) {
    cell.classList.toggle('active', cell.dataset.pos === settings.tooltipPosition);
  }
}

async function persistPresets(): Promise<void> {
  const res = await savePresets(presets);
  if (res.usedFallback) {
    showToast(t('syncFallbackNotice'));
  }
}

async function persistSettings(showMsg = true): Promise<void> {
  const res = await saveSettings(settings);
  if (res.usedFallback) {
    showToast(t('syncFallbackNotice'));
  } else if (showMsg) {
    showToast(t('settingsSaved'));
  }
}

function renderPresetTable(): void {
  const list = $<HTMLUListElement>('preset-table');
  list.textContent = '';

  for (const preset of presets) {
    const li = document.createElement('li');
    li.className = 'preset-row';
    li.draggable = true;
    li.dataset.id = preset.id;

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

      const updated = [...presets];
      const [moved] = updated.splice(fromIdx, 1);
      updated.splice(toIdx, 0, moved);
      presets = updated;
      await persistPresets();
      renderPresetTable();
    });

    const grip = document.createElement('span');
    grip.className = 'drag-handle';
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
    dims.textContent = `${preset.width ?? 'Auto'} × ${preset.height ?? 'Auto'}`;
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

    if (preset.shortcut) {
      const kbd = document.createElement('span');
      kbd.className = 'kbd';
      kbd.textContent = preset.shortcut;
      sub.appendChild(kbd);
    }

    main.append(title, sub);

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'icon-action';
    editBtn.title = t('edit');
    setIconContent(editBtn, createUiIcon('edit'));
    editBtn.addEventListener('click', () => openPresetModal(preset));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-action danger';
    delBtn.title = t('delete');
    setIconContent(delBtn, createUiIcon('trash'));
    delBtn.addEventListener('click', async () => {
      presets = presets.filter((p) => p.id !== preset.id);
      await persistPresets();
      renderPresetTable();
    });

    actions.append(editBtn, delBtn);
    li.append(grip, icon, main, actions);
    list.appendChild(li);
  }
}

function openPresetModal(preset?: Preset, isNew = false): void {
  editingPresetId = preset && !isNew ? preset.id : null;
  $<HTMLHeadingElement>('modal-title').textContent =
    preset && !isNew ? t('editPreset') : t('addPreset');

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

  const isCustomPos = ($<HTMLSelectElement>('f-alignment').value as WindowAlignment) === 'custom';
  $<HTMLDivElement>('custom-pos-fields').classList.toggle('hidden', !isCustomPos);

  $<HTMLDivElement>('preset-modal').classList.remove('hidden');
  $<HTMLInputElement>('f-title').focus();
}

function closePresetModal(): void {
  $<HTMLDivElement>('preset-modal').classList.add('hidden');
  editingPresetId = null;
}

function activateTab(tabName: string): void {
  const validTab = document.querySelector<HTMLButtonElement>(`.nav-item[data-tab="${tabName}"]`);
  if (!validTab) return;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.nav-item')) {
    b.classList.toggle('active', b === validTab);
  }
  for (const p of document.querySelectorAll<HTMLElement>('.panel')) {
    p.classList.toggle('active', p.id === `panel-${tabName}`);
  }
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

  $<HTMLButtonElement>('btn-browse-catalog').addEventListener('click', () => openCatalogModal());
  $<HTMLButtonElement>('btn-add-preset').addEventListener('click', () => openPresetModal());

  $<HTMLButtonElement>('btn-close-catalog').addEventListener('click', closeCatalogModal);
  $<HTMLDivElement>('catalog-modal').addEventListener('click', (ev) => {
    if (ev.target === $<HTMLDivElement>('catalog-modal')) {
      closeCatalogModal();
    }
  });

  const catalogSearchInput = $<HTMLInputElement>('catalog-search');
  catalogSearchInput.addEventListener('input', () => {
    catalogQuery = catalogSearchInput.value;
    renderCatalogList();
  });

  $<HTMLButtonElement>('btn-clear-catalog-search').addEventListener('click', () => {
    catalogQuery = '';
    catalogSearchInput.value = '';
    renderCatalogList();
    catalogSearchInput.focus();
  });

  document.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    const catalogModal = $<HTMLDivElement>('catalog-modal');
    if (!catalogModal.classList.contains('hidden')) {
      if (catalogQuery.length > 0 && document.activeElement === catalogSearchInput) {
        ev.preventDefault();
        catalogQuery = '';
        catalogSearchInput.value = '';
        renderCatalogList();
        return;
      }
      closeCatalogModal();
      return;
    }
    const presetModal = $<HTMLDivElement>('preset-modal');
    if (!presetModal.classList.contains('hidden')) {
      closePresetModal();
    }
  });

  $<HTMLButtonElement>('btn-reset-defaults').addEventListener('click', async () => {
    if (!window.confirm(t('resetDefaultsConfirm'))) return;
    presets = DEFAULT_PRESETS.map((p) => ({ ...p }));
    await persistPresets();
    renderPresetTable();
    showToast(t('settingsSaved'));
  });

  $<HTMLSelectElement>('f-alignment').addEventListener('change', (ev) => {
    const val = (ev.target as HTMLSelectElement).value as WindowAlignment;
    $<HTMLDivElement>('custom-pos-fields').classList.toggle('hidden', val !== 'custom');
  });

  const shortcutInput = $<HTMLInputElement>('f-shortcut');
  shortcutInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Tab') return;
    ev.preventDefault();
    if (ev.key === 'Backspace' || ev.key === 'Delete' || ev.key === 'Escape') {
      shortcutInput.value = '';
      return;
    }
    const combo = normalizeShortcutFromEvent(ev);
    if (combo) {
      shortcutInput.value = combo;
    }
  });

  $<HTMLButtonElement>('btn-clear-shortcut').addEventListener('click', () => {
    shortcutInput.value = '';
  });

  $<HTMLButtonElement>('btn-cancel-modal').addEventListener('click', closePresetModal);
  $<HTMLDivElement>('preset-modal').addEventListener('click', (ev) => {
    if (ev.target === $<HTMLDivElement>('preset-modal')) {
      closePresetModal();
    }
  });

  $<HTMLFormElement>('preset-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const title = $<HTMLInputElement>('f-title').value.trim();
    const wRaw = $<HTMLInputElement>('f-width').value.trim();
    const hRaw = $<HTMLInputElement>('f-height').value.trim();
    const wNum = wRaw ? Number(wRaw) : null;
    const hNum = hRaw ? Number(hRaw) : null;

    if (wNum === null && hNum === null) {
      showToast(t('invalidSize'));
      return;
    }
    if (
      (wNum !== null && (!Number.isFinite(wNum) || wNum < 200)) ||
      (hNum !== null && (!Number.isFinite(hNum) || hNum < 200))
    ) {
      showToast(t('invalidSize'));
      return;
    }
    const width = wNum !== null ? Math.round(wNum) : null;
    const height = hNum !== null ? Math.round(hNum) : null;

    const alignment = $<HTMLSelectElement>('f-alignment').value as WindowAlignment;
    const leftRaw = $<HTMLInputElement>('f-left').value.trim();
    const topRaw = $<HTMLInputElement>('f-top').value.trim();
    const leftNum = leftRaw ? Number(leftRaw) : NaN;
    const topNum = topRaw ? Number(topRaw) : NaN;
    const shortcut = $<HTMLInputElement>('f-shortcut').value.trim() || undefined;

    const item: Preset = {
      id: editingPresetId ?? `p_${Date.now().toString(36)}`,
      title: title || `${width ?? 'Auto'} × ${height ?? 'Auto'}`,
      width,
      height,
      target: $<HTMLSelectElement>('f-target').value as ResizeTarget,
      icon: selectedIcon,
      alignment,
      left: alignment === 'custom' && Number.isFinite(leftNum) ? Math.round(leftNum) : undefined,
      top: alignment === 'custom' && Number.isFinite(topNum) ? Math.round(topNum) : undefined,
      shortcut,
    };

    if (editingPresetId) {
      presets = presets.map((p) => (p.id === editingPresetId ? item : p));
    } else {
      presets = [...presets, item];
    }

    await persistPresets();
    renderPresetTable();
    closePresetModal();
    showToast(t('settingsSaved'));
  });

  // Tooltip settings
  $<HTMLInputElement>('opt-tooltip-enabled').addEventListener('change', async (ev) => {
    settings.tooltipEnabled = (ev.target as HTMLInputElement).checked;
    await persistSettings();
  });

  $<HTMLSelectElement>('opt-tooltip-display').addEventListener('change', async (ev) => {
    settings.tooltipDisplay = (ev.target as HTMLSelectElement).value as TooltipDisplayMode;
    await persistSettings();
  });

  $<HTMLSelectElement>('opt-breakpoint').addEventListener('change', async (ev) => {
    settings.breakpointPreset = (ev.target as HTMLSelectElement).value as BreakpointPreset;
    await persistSettings();
  });

  for (const cell of document.querySelectorAll<HTMLButtonElement>('.pos-cell')) {
    cell.addEventListener('click', async () => {
      settings.tooltipPosition = cell.dataset.pos as TooltipPosition;
      syncSettingsControls();
      await persistSettings();
    });
  }

  $<HTMLInputElement>('opt-tooltip-duration').addEventListener('input', (ev) => {
    const ms = Number((ev.target as HTMLInputElement).value);
    settings.tooltipDuration = ms;
    $<HTMLSpanElement>('val-tooltip-duration').textContent =
      `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')} ${t('seconds')}`;
  });
  $<HTMLInputElement>('opt-tooltip-duration').addEventListener('change', async () => {
    await persistSettings();
  });

  // General settings
  $<HTMLInputElement>('opt-close-popup').addEventListener('change', async (ev) => {
    settings.closePopupOnResize = (ev.target as HTMLInputElement).checked;
    await persistSettings();
  });

  $<HTMLInputElement>('opt-sync-enabled').addEventListener('change', async (ev) => {
    settings.syncEnabled = (ev.target as HTMLInputElement).checked;
    await persistSettings();
    if (settings.syncEnabled) {
      await persistPresets();
    }
  });

  $<HTMLInputElement>('opt-page-shortcuts').addEventListener('change', async (ev) => {
    settings.enablePageShortcuts = (ev.target as HTMLInputElement).checked;
    await persistSettings();
  });

  $<HTMLInputElement>('opt-auto-zoom').addEventListener('change', async (ev) => {
    settings.autoZoomOversized = (ev.target as HTMLInputElement).checked;
    await persistSettings();
  });

  $<HTMLSelectElement>('opt-language').addEventListener('change', async (ev) => {
    settings.language = (ev.target as HTMLSelectElement).value as LanguageSetting;
    t = createTranslator(settings.language);
    renderI18n();
    syncSettingsControls();
    renderPresetTable();
    await persistSettings();
  });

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
    try {
      const text = await file.text();
      const imported = parseImportedConfig(text);
      const mode =
        document.querySelector<HTMLInputElement>('input[name="import-mode"]:checked')?.value ??
        'replace';

      if (mode === 'merge') {
        const existingIds = new Set(presets.map((p) => p.id));
        const appended = imported.presets.map((p) =>
          existingIds.has(p.id)
            ? {
                ...p,
                id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              }
            : p
        );
        presets = [...presets, ...appended];
      } else {
        presets = imported.presets;
        if (imported.settings) {
          settings = imported.settings;
          t = createTranslator(settings.language);
          await persistSettings(false);
        }
      }

      await persistPresets();
      renderI18n();
      syncSettingsControls();
      renderPresetTable();
      showToast(t('importSuccess'));
    } catch {
      showToast(t('importError'));
    }
  });
}

async function init(): Promise<void> {
  const data = await loadAppData();
  presets = data.presets;
  settings = data.settings;
  t = createTranslator(settings.language);

  renderI18n();
  syncSettingsControls();
  renderPresetTable();
  bindEvents();
  const initialHash = window.location.hash.replace(/^#/, '');
  if (initialHash) {
    activateTab(initialHash);
  }
}

void init();
