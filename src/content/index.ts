import { DEFAULT_SETTINGS } from '../shared/defaults';
import { getWindowScreenWorkArea } from '../shared/dom';
import { ext } from '../shared/ext';
import { getBreakpointBadge, normalizeShortcutFromEvent } from '../shared/geometry';
import { createUiIcon } from '../shared/icons';
import {
  loadAppData,
  sanitizePresets,
  sanitizeSettings,
  STORAGE_KEYS,
} from '../shared/storage';
import type { Preset, RuntimeMessage, Settings, ViewportMetrics } from '../shared/types';
import {
  createOverflowHighlighter,
  measureHorizontalOverflowPx,
  TOOLTIP_HOST_ID,
} from './overflow';
import { createViewportOverlay, extractOverlaySettings } from './overlay';

export interface ContentStorageState {
  getSettings: () => Settings;
  setSettings: (next: Settings) => void;
  setPresets: (next: Preset[]) => void;
  refreshState: () => Promise<void> | void;
  hasSyncStorage: () => boolean;
  isHydrated?: () => boolean;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function createContentStorageChangeHandler(state: ContentStorageState) {
  return (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    const settingsChange = changes[STORAGE_KEYS.SETTINGS];
    const presetsChange = changes[STORAGE_KEYS.PRESETS];

    if (state.isHydrated && !state.isHydrated()) {
      const isRelevantChange =
        (areaName === 'local' &&
          Boolean(changes[STORAGE_KEYS.SYNC_PREF] || settingsChange || presetsChange)) ||
        (areaName === 'sync' && Boolean(settingsChange || presetsChange));
      if (isRelevantChange) {
        void state.refreshState();
      }
      return;
    }

    const currentSettings = state.getSettings();

    if (areaName === 'local' && changes[STORAGE_KEYS.SYNC_PREF]) {
      const rawSyncPref = changes[STORAGE_KEYS.SYNC_PREF].newValue;
      const nextSyncEnabled =
        typeof rawSyncPref === 'boolean' ? rawSyncPref : DEFAULT_SETTINGS.syncEnabled;
      if (nextSyncEnabled !== currentSettings.syncEnabled) {
        if (settingsChange && isPlainObject(settingsChange.newValue)) {
          const nextSettings = sanitizeSettings(settingsChange.newValue);
          nextSettings.syncEnabled = nextSyncEnabled;
          state.setSettings(nextSettings);
        } else {
          state.setSettings({ ...currentSettings, syncEnabled: nextSyncEnabled });
        }
        if (presetsChange && Array.isArray(presetsChange.newValue)) {
          state.setPresets(sanitizePresets(presetsChange.newValue));
        }
        void state.refreshState();
        return;
      }
    }

    const activeSyncEnabled = state.getSettings().syncEnabled;
    const authoritativeArea = activeSyncEnabled && state.hasSyncStorage() ? 'sync' : 'local';
    if (areaName !== authoritativeArea) {
      return;
    }

    const hasInvalidSettings = settingsChange !== undefined && !isPlainObject(settingsChange.newValue);
    const hasInvalidPresets = presetsChange !== undefined && !Array.isArray(presetsChange.newValue);
    if (hasInvalidSettings || hasInvalidPresets) {
      void state.refreshState();
      return;
    }

    if (settingsChange) {
      const nextSettings = sanitizeSettings(settingsChange.newValue);
      nextSettings.syncEnabled = activeSyncEnabled;
      state.setSettings(nextSettings);
    }

    if (presetsChange) {
      state.setPresets(sanitizePresets(presetsChange.newValue));
    }
  };
}

// 仅在顶层窗口运行，避免在 iframe 中重复渲染 Tooltip 或重复响应快捷键
const winGuard =
  typeof window !== 'undefined'
    ? (window as unknown as { __framesizeContentLoaded?: boolean })
    : null;
if (
  typeof window !== 'undefined' &&
  winGuard &&
  window === window.top &&
  !winGuard.__framesizeContentLoaded
) {
  winGuard.__framesizeContentLoaded = true;

  let settings: Settings = { ...DEFAULT_SETTINGS };
  let presets: Preset[] = [];
  let settingsVersion = 0;
  let presetsVersion = 0;
  let hasHydrated = false;
  let hostEl: HTMLDivElement | null = null;
  let tooltipEl: HTMLDivElement | null = null;
  let vpItemEl: HTMLSpanElement | null = null;
  let vpValEl: HTMLSpanElement | null = null;
  let bpEl: HTMLSpanElement | null = null;
  let sepEl: HTMLSpanElement | null = null;
  let winItemEl: HTMLSpanElement | null = null;
  let winValEl: HTMLSpanElement | null = null;
  let overflowEl: HTMLSpanElement | null = null;
  let overflowValEl: HTMLSpanElement | null = null;
  let hideTimer: number | null = null;
  let showRafId: number | null = null;
  let lastInnerW = window.innerWidth;
  let lastInnerH = window.innerHeight;
  let isReady = false;
  const overflowHighlighter = createOverflowHighlighter();
  const viewportOverlay = createViewportOverlay({
    settings: extractOverlaySettings(settings),
  });

  const getMetrics = (): ViewportMetrics => {
    const horizontalOverflowPx = measureHorizontalOverflowPx();
    if (horizontalOverflowPx <= 0 && overflowHighlighter.isActive()) {
      overflowHighlighter.clear();
    }
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      screen: getWindowScreenWorkArea(window.outerWidth, window.outerHeight),
      horizontalOverflowPx,
      overflowHighlightActive: overflowHighlighter.isActive(),
      rulersActive: viewportOverlay.isRulersActive(),
      gridActive: viewportOverlay.isGridActive(),
    };
  };

  const ensureTooltipDom = (): HTMLDivElement => {
    if (tooltipEl && hostEl && document.documentElement.contains(hostEl)) {
      return tooltipEl;
    }

    document.getElementById(TOOLTIP_HOST_ID)?.remove();

    hostEl = document.createElement('div');
    hostEl.id = TOOLTIP_HOST_ID;
    hostEl.style.all = 'initial';
    hostEl.style.position = 'fixed';
    hostEl.style.zIndex = '2147483647';
    hostEl.style.pointerEvents = 'none';

    const shadow = hostEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        --fs-warn-bg: rgba(245, 158, 11, 0.15);
        --fs-warn-fg: #fcd34d;
        --fs-warn-border: rgba(251, 191, 36, 0.32);
      }
      .fs-tip {
        position: fixed;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 13px;
        border-radius: 10px;
        background: rgba(15, 17, 23, 0.86);
        color: #f8fafc;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28), 0 1px 3px rgba(0, 0, 0, 0.2);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        font-size: 12px;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.01em;
        opacity: 0;
        transform: translateY(6px) scale(0.97);
        transition: opacity 150ms ease, transform 150ms ease;
        user-select: none;
        pointer-events: none;
      }
      .fs-tip.visible {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
      .fs-tip.pos-bottom-right { right: 16px; bottom: 16px; }
      .fs-tip.pos-bottom-left { left: 16px; bottom: 16px; }
      .fs-tip.pos-top-right { right: 16px; top: 16px; }
      .fs-tip.pos-top-left { left: 16px; top: 16px; }
      .fs-item {
        display: flex;
        align-items: baseline;
        gap: 5px;
      }
      .fs-label {
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: #94a3b8;
      }
      .fs-val {
        font-size: 13px;
        font-weight: 600;
        color: #ffffff;
      }
      .fs-val.primary {
        color: #818cf8;
      }
      .fs-bp {
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(129, 140, 248, 0.22);
        color: #c7d2fe;
        font-size: 10px;
        font-weight: 700;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        letter-spacing: 0.02em;
      }
      .fs-sep {
        width: 1px;
        height: 14px;
        background: rgba(255, 255, 255, 0.16);
      }
      .fs-overflow {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--fs-warn-bg);
        border: 1px solid var(--fs-warn-border);
        color: var(--fs-warn-fg);
        font-size: 10px;
        font-weight: 700;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        letter-spacing: 0.02em;
        white-space: nowrap;
      }
      .fs-overflow svg {
        width: 11px;
        height: 11px;
        flex-shrink: 0;
      }
    `;

    tooltipEl = document.createElement('div');
    tooltipEl.className = `fs-tip pos-${settings.tooltipPosition}`;

    vpItemEl = document.createElement('span');
    vpItemEl.className = 'fs-item';
    const vpLabel = document.createElement('span');
    vpLabel.className = 'fs-label';
    vpLabel.textContent = 'VP';
    vpValEl = document.createElement('span');
    vpValEl.className = 'fs-val primary';
    bpEl = document.createElement('span');
    bpEl.className = 'fs-bp';
    vpItemEl.append(vpLabel, vpValEl, bpEl);

    sepEl = document.createElement('span');
    sepEl.className = 'fs-sep';

    winItemEl = document.createElement('span');
    winItemEl.className = 'fs-item';
    const winLabel = document.createElement('span');
    winLabel.className = 'fs-label';
    winLabel.textContent = 'WIN';
    winValEl = document.createElement('span');
    winValEl.className = 'fs-val';
    winItemEl.append(winLabel, winValEl);

    overflowEl = document.createElement('span');
    overflowEl.className = 'fs-overflow';
    overflowEl.style.display = 'none';
    const overflowIcon = createUiIcon('warning');
    overflowValEl = document.createElement('span');
    overflowEl.append(overflowIcon, overflowValEl);

    tooltipEl.append(vpItemEl, sepEl, winItemEl, overflowEl);

    shadow.appendChild(style);
    shadow.appendChild(tooltipEl);
    document.documentElement.appendChild(hostEl);
    return tooltipEl;
  };

  const cancelPendingShowFrame = () => {
    if (showRafId !== null) {
      cancelAnimationFrame(showRafId);
      showRafId = null;
    }
  };

  const hideTooltipNow = () => {
    cancelPendingShowFrame();
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    tooltipEl?.classList.remove('visible');
  };

  const showTooltip = (overrideWinW?: number, overrideWinH?: number) => {
    if (!settings.tooltipEnabled || document.hidden) return;
    const el = ensureTooltipDom();
    el.className = `fs-tip pos-${settings.tooltipPosition}`;

    const vpW = window.innerWidth;
    const vpH = window.innerHeight;
    const winW = overrideWinW ?? window.outerWidth;
    const winH = overrideWinH ?? window.outerHeight;

    if (vpValEl) vpValEl.textContent = `${vpW} × ${vpH}`;
    if (bpEl) {
      const bp = getBreakpointBadge(vpW, settings.breakpointPreset);
      bpEl.textContent = bp ?? '';
      bpEl.style.display = bp ? 'inline-block' : 'none';
    }
    if (winValEl) {
      winValEl.textContent = `${winW} × ${winH}`;
      winValEl.className = settings.tooltipDisplay === 'window' ? 'fs-val primary' : 'fs-val';
    }

    const showVp = settings.tooltipDisplay !== 'window';
    const showWin = settings.tooltipDisplay !== 'viewport';
    if (vpItemEl) vpItemEl.style.display = showVp ? 'flex' : 'none';
    if (sepEl) sepEl.style.display = showVp && showWin ? 'block' : 'none';
    if (winItemEl) winItemEl.style.display = showWin ? 'flex' : 'none';

    const overflowPx = measureHorizontalOverflowPx();
    overflowHighlighter.scheduleSync();
    if (overflowEl && overflowValEl) {
      overflowValEl.textContent = overflowPx > 0 ? `+${overflowPx}px` : '';
      overflowEl.style.display = overflowPx > 0 ? 'inline-flex' : 'none';
    }

    cancelPendingShowFrame();
    showRafId = requestAnimationFrame(() => {
      showRafId = null;
      if (document.hidden) return;
      el.classList.add('visible');
    });

    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
    }
    hideTimer = window.setTimeout(() => {
      cancelPendingShowFrame();
      el.classList.remove('visible');
      hideTimer = null;
    }, settings.tooltipDuration);
  };

  const refreshState = async () => {
    const targetSettingsVersion = ++settingsVersion;
    const targetPresetsVersion = ++presetsVersion;
    try {
      const data = await loadAppData();
      if (targetSettingsVersion === settingsVersion) {
        settings = data.settings;
        hasHydrated = true;
        viewportOverlay.updateSettings(extractOverlaySettings(settings));
      }
      if (targetPresetsVersion === presetsVersion) {
        presets = data.presets;
      }
    } catch {
      overflowHighlighter.clear();
    }
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return target.isContentEditable;
  };

  void refreshState().then(() => {
    lastInnerW = window.innerWidth;
    lastInnerH = window.innerHeight;
    isReady = true;
  });

  const onVisualViewportResize = () => {
    if (document.hidden) return;
    viewportOverlay.scheduleRender();
  };

  window.addEventListener(
    'resize',
    () => {
      if (!document.hidden) {
        viewportOverlay.scheduleRender();
      }
      if (!isReady) return;
      if (window.innerWidth === lastInnerW && window.innerHeight === lastInnerH) return;
      lastInnerW = window.innerWidth;
      lastInnerH = window.innerHeight;
      if (document.hidden) return;
      if (!settings.tooltipEnabled) {
        overflowHighlighter.scheduleSync();
      }
      showTooltip();
    },
    { passive: true }
  );

  window.visualViewport?.addEventListener?.('resize', onVisualViewportResize, { passive: true });

  window.addEventListener('pagehide', () => {
    overflowHighlighter.clear();
    viewportOverlay.destroy();
    window.visualViewport?.removeEventListener?.('resize', onVisualViewportResize);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    hideTooltipNow();
  });

  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (!settings.enablePageShortcuts || presets.length === 0) return;
    if (isEditableTarget(ev.target)) return;

    const combo = normalizeShortcutFromEvent(ev);
    if (!combo) return;

    const matched = presets.find((p) => p.shortcut && p.shortcut.toLowerCase() === combo.toLowerCase());
    if (!matched) return;

    ev.preventDefault();
    ev.stopPropagation();
    void ext.runtime.sendMessage({
      type: 'APPLY_PRESET',
      presetId: matched.id,
      screen: getWindowScreenWorkArea(window.outerWidth, window.outerHeight),
    } satisfies RuntimeMessage);
  });

  ext.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;
    if (message.type === 'QUERY_PAGE_METRICS') {
      sendResponse(getMetrics());
      return false;
    }
    if (message.type === 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT') {
      overflowHighlighter.toggle();
      sendResponse(getMetrics());
      return false;
    }
    if (message.type === 'TOGGLE_PAGE_RULERS') {
      viewportOverlay.toggleRulers();
      sendResponse(getMetrics());
      return false;
    }
    if (message.type === 'TOGGLE_PAGE_GRID') {
      viewportOverlay.toggleGrid();
      sendResponse(getMetrics());
      return false;
    }
    if (message.type === 'SHOW_TOOLTIP_HINT') {
      lastInnerW = window.innerWidth;
      lastInnerH = window.innerHeight;
      viewportOverlay.scheduleRender();
      if (!settings.tooltipEnabled) {
        overflowHighlighter.scheduleSync();
      }
      showTooltip(message.windowWidth, message.windowHeight);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  if (ext.storage?.onChanged) {
    ext.storage.onChanged.addListener(
      createContentStorageChangeHandler({
        getSettings: () => settings,
        setSettings: (next) => {
          settingsVersion += 1;
          settings = next;
          viewportOverlay.updateSettings(extractOverlaySettings(next));
        },
        setPresets: (next) => {
          presetsVersion += 1;
          presets = next;
        },
        refreshState,
        hasSyncStorage: () => Boolean(ext.storage?.sync),
        isHydrated: () => hasHydrated,
      })
    );
  }
}
