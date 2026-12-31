import { DEFAULT_SETTINGS } from '../shared/defaults';
import { getWindowScreenWorkArea } from '../shared/dom';
import { ext } from '../shared/ext';
import { getBreakpointBadge, normalizeShortcutFromEvent } from '../shared/geometry';
import { loadAppData, STORAGE_KEYS } from '../shared/storage';
import type { Preset, RuntimeMessage, Settings, ViewportMetrics } from '../shared/types';

// 仅在顶层窗口运行，避免在 iframe 中重复渲染 Tooltip 或重复响应快捷键
const winGuard = window as unknown as { __framesizeContentLoaded?: boolean };
if (window === window.top && !winGuard.__framesizeContentLoaded) {
  winGuard.__framesizeContentLoaded = true;
  const TOOLTIP_HOST_ID = 'framesize-tooltip-host';
  const OVERFLOW_STYLE_ID = 'framesize-overflow-highlight-style';
  const OVERFLOW_ATTR = 'data-framesize-overflow';
  const SKIP_OVERFLOW_TAGS = new Set([
    'HTML',
    'HEAD',
    'BODY',
    'SCRIPT',
    'STYLE',
    'LINK',
    'META',
    'TITLE',
    'NOSCRIPT',
  ]);

  let settings: Settings = { ...DEFAULT_SETTINGS };
  let presets: Preset[] = [];
  let hostEl: HTMLDivElement | null = null;
  let tooltipEl: HTMLDivElement | null = null;
  let vpItemEl: HTMLSpanElement | null = null;
  let vpValEl: HTMLSpanElement | null = null;
  let bpEl: HTMLSpanElement | null = null;
  let sepEl: HTMLSpanElement | null = null;
  let winItemEl: HTMLSpanElement | null = null;
  let winValEl: HTMLSpanElement | null = null;
  let overflowEl: HTMLSpanElement | null = null;
  let hideTimer: number | null = null;
  let lastInnerW = window.innerWidth;
  let lastInnerH = window.innerHeight;
  let isReady = false;
  let overflowHighlightActive = false;

  const measureHorizontalOverflowPx = (): number => {
    const docEl = document.documentElement;
    if (!docEl) return 0;
    const delta = Math.max(0, Math.round(docEl.scrollWidth - docEl.clientWidth));
    return delta <= 1 ? 0 : delta;
  };

  const clearOverflowMarks = (): void => {
    document.querySelectorAll(`[${OVERFLOW_ATTR}]`).forEach((el) => {
      el.removeAttribute(OVERFLOW_ATTR);
    });
  };

  const clearOverflowHighlights = (): void => {
    clearOverflowMarks();
    document.getElementById(OVERFLOW_STYLE_ID)?.remove();
    overflowHighlightActive = false;
  };

  const ensureOverflowHighlightStyle = (): void => {
    if (document.getElementById(OVERFLOW_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = OVERFLOW_STYLE_ID;
    style.textContent = `
      [${OVERFLOW_ATTR}="true"] {
        outline: 2px solid #ef4444 !important;
        outline-offset: -2px !important;
        box-shadow: inset 0 0 0 2px rgba(239, 68, 68, 0.35) !important;
      }
    `;
    (document.head ?? document.documentElement)?.appendChild(style);
  };

  const applyOverflowHighlights = (): void => {
    clearOverflowMarks();
    const overflowPx = measureHorizontalOverflowPx();
    if (overflowPx <= 0) {
      clearOverflowHighlights();
      return;
    }

    ensureOverflowHighlightStyle();
    const docEl = document.documentElement;
    const clientWidth = docEl?.clientWidth ?? window.innerWidth;
    const scrollLeft = window.scrollX || docEl?.scrollLeft || 0;
    const root = document.body ?? docEl;

    if (root) {
      const candidates = root.querySelectorAll('*');
      for (const el of candidates) {
        if (
          el.id === TOOLTIP_HOST_ID ||
          el.closest?.(`#${TOOLTIP_HOST_ID}`) ||
          SKIP_OVERFLOW_TAGS.has(el.tagName)
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) continue;
        const absRight = rect.right + scrollLeft;
        const absLeft = rect.left + scrollLeft;
        if (absRight > clientWidth + 1 || absLeft < -1) {
          el.setAttribute(OVERFLOW_ATTR, 'true');
        }
      }
    }

    overflowHighlightActive = true;
  };

  const syncOverflowHighlightsOnResize = (): number => {
    const overflowPx = measureHorizontalOverflowPx();
    if (overflowHighlightActive) {
      if (overflowPx <= 0) {
        clearOverflowHighlights();
      } else {
        applyOverflowHighlights();
      }
    }
    return overflowPx;
  };

  const getMetrics = (): ViewportMetrics => {
    const horizontalOverflowPx = measureHorizontalOverflowPx();
    if (horizontalOverflowPx <= 0 && overflowHighlightActive) {
      clearOverflowHighlights();
    }
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      screen: getWindowScreenWorkArea(window.outerWidth, window.outerHeight),
      horizontalOverflowPx,
      overflowHighlightActive,
    };
  };

  const ensureTooltipDom = (): HTMLDivElement => {
    if (tooltipEl && hostEl && document.documentElement.contains(hostEl)) {
      return tooltipEl;
    }

    document.getElementById('framesize-tooltip-host')?.remove();

    hostEl = document.createElement('div');
    hostEl.id = 'framesize-tooltip-host';
    hostEl.style.all = 'initial';
    hostEl.style.position = 'fixed';
    hostEl.style.zIndex = '2147483647';
    hostEl.style.pointerEvents = 'none';

    const shadow = hostEl.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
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
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(245, 158, 11, 0.24);
        border: 1px solid rgba(251, 191, 36, 0.45);
        color: #fde68a;
        font-size: 10px;
        font-weight: 700;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        letter-spacing: 0.02em;
        white-space: nowrap;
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

    tooltipEl.append(vpItemEl, sepEl, winItemEl, overflowEl);

    shadow.appendChild(style);
    shadow.appendChild(tooltipEl);
    document.documentElement.appendChild(hostEl);
    return tooltipEl;
  };

  const showTooltip = (overrideWinW?: number, overrideWinH?: number) => {
    if (!settings.tooltipEnabled) return;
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

    const overflowPx = syncOverflowHighlightsOnResize();
    if (overflowEl) {
      overflowEl.textContent = overflowPx > 0 ? `⚠ +${overflowPx}px` : '';
      overflowEl.style.display = overflowPx > 0 ? 'inline-block' : 'none';
    }

    requestAnimationFrame(() => {
      el.classList.add('visible');
    });

    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
    }
    hideTimer = window.setTimeout(() => {
      el.classList.remove('visible');
      hideTimer = null;
    }, settings.tooltipDuration);
  };

  const refreshState = async () => {
    try {
      const data = await loadAppData();
      settings = data.settings;
      presets = data.presets;
    } catch {
      // ignore if extension context invalidated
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

  window.addEventListener(
    'resize',
    () => {
      if (!isReady) return;
      if (window.innerWidth === lastInnerW && window.innerHeight === lastInnerH) return;
      lastInnerW = window.innerWidth;
      lastInnerH = window.innerHeight;
      if (!settings.tooltipEnabled) {
        syncOverflowHighlightsOnResize();
      }
      showTooltip();
    },
    { passive: true }
  );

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
      if (overflowHighlightActive) {
        clearOverflowHighlights();
      } else {
        applyOverflowHighlights();
      }
      sendResponse(getMetrics());
      return false;
    }
    if (message.type === 'SHOW_TOOLTIP_HINT') {
      lastInnerW = window.innerWidth;
      lastInnerH = window.innerHeight;
      if (!settings.tooltipEnabled) {
        syncOverflowHighlightsOnResize();
      }
      showTooltip(message.windowWidth, message.windowHeight);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  if (ext.storage?.onChanged) {
    ext.storage.onChanged.addListener((changes) => {
      if (changes[STORAGE_KEYS.SETTINGS] || changes[STORAGE_KEYS.PRESETS]) {
        void refreshState();
      }
    });
  }
}
