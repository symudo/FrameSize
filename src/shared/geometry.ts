import type {
  BreakpointPreset,
  FrameOverhead,
  ResizeTarget,
  ScreenWorkArea,
  SystemDisplayLike,
  WindowAlignment,
} from './types';

export const MIN_WINDOW_SIZE = 200;
const MAX_REASONABLE_OVERHEAD_X = 240;
const MAX_REASONABLE_OVERHEAD_Y = 360;
const MIN_AUTO_ZOOM = 0.25;

/**
 * 计算浏览器窗口外框（工具栏、标签栏、边框）相对网页可视区的逻辑像素开销。
 */
export function computeFrameOverhead(
  windowWidth: number,
  windowHeight: number,
  innerWidth: number,
  innerHeight: number,
  zoom = 1
): FrameOverhead {
  const safeZoom = zoom > 0.1 && zoom < 10 ? zoom : 1;
  const effectiveViewportW = Math.round(innerWidth * safeZoom);
  const effectiveViewportH = Math.round(innerHeight * safeZoom);

  const rawDx = windowWidth - effectiveViewportW;
  const rawDy = windowHeight - effectiveViewportH;

  return {
    dx: Math.max(0, Math.min(MAX_REASONABLE_OVERHEAD_X, Math.round(rawDx))),
    dy: Math.max(0, Math.min(MAX_REASONABLE_OVERHEAD_Y, Math.round(rawDy))),
  };
}

/**
 * 根据目标模式（viewport/window）、页面缩放倍率与当前窗口尺寸计算最终传给 windows.update 的宽高。
 */
export function computeTargetWindowSize(
  desiredWidth: number | null,
  desiredHeight: number | null,
  target: ResizeTarget,
  currentWindow: { width: number; height: number },
  overhead: FrameOverhead,
  zoom = 1
): { width: number; height: number } {
  const safeZoom = target === 'viewport' && zoom > 0.1 && zoom < 10 ? zoom : 1;
  const dx = target === 'viewport' ? overhead.dx : 0;
  const dy = target === 'viewport' ? overhead.dy : 0;

  const width =
    desiredWidth !== null && Number.isFinite(desiredWidth) && desiredWidth > 0
      ? Math.max(MIN_WINDOW_SIZE, Math.round(desiredWidth * safeZoom + dx))
      : Math.max(MIN_WINDOW_SIZE, Math.round(currentWindow.width));

  const height =
    desiredHeight !== null && Number.isFinite(desiredHeight) && desiredHeight > 0
      ? Math.max(MIN_WINDOW_SIZE, Math.round(desiredHeight * safeZoom + dy))
      : Math.max(MIN_WINDOW_SIZE, Math.round(currentWindow.height));

  return { width, height };
}

/**
 * 当目标 Viewport 逻辑尺寸超出当前屏幕可用工作区时，
 * 计算恰好能完整装入屏幕的页面缩放倍率（向下取整到 0.01，确保不溢出屏幕）。
 */
export function computeAutoZoomForViewport(
  desiredWidth: number | null,
  desiredHeight: number | null,
  workArea: ScreenWorkArea | undefined,
  overhead: FrameOverhead
): number | null {
  if (!workArea || workArea.availWidth <= 0 || workArea.availHeight <= 0) {
    return null;
  }

  const maxContentW = Math.max(MIN_WINDOW_SIZE, workArea.availWidth - overhead.dx);
  const maxContentH = Math.max(MIN_WINDOW_SIZE, workArea.availHeight - overhead.dy);

  let ratioW = 1;
  let ratioH = 1;
  if (desiredWidth !== null && desiredWidth > maxContentW) {
    ratioW = maxContentW / desiredWidth;
  }
  if (desiredHeight !== null && desiredHeight > maxContentH) {
    ratioH = maxContentH / desiredHeight;
  }

  const raw = Math.min(ratioW, ratioH);
  if (raw >= 0.999) {
    return null;
  }

  const floored = Math.floor(raw * 100) / 100;
  return Math.max(MIN_AUTO_ZOOM, Math.min(0.99, floored));
}

/**
 * 从 chrome.system.display.getInfo() 返回的多显示器列表中，
 * 按窗口中心点或最大交集面积精准匹配当前浏览器窗口所在显示器的真实逻辑工作区。
 */
export function resolveDisplayWorkAreaForWindow(
  displays: readonly SystemDisplayLike[],
  win: { left?: number; top?: number; width?: number; height?: number }
): ScreenWorkArea | null {
  const enabled = displays.filter((d) => d && d.isEnabled !== false && d.workArea?.width > 0 && d.workArea?.height > 0);
  if (enabled.length === 0) return null;

  let chosen: SystemDisplayLike | undefined;

  if (
    typeof win.left === 'number' &&
    typeof win.top === 'number' &&
    typeof win.width === 'number' &&
    typeof win.height === 'number'
  ) {
    const cx = win.left + win.width / 2;
    const cy = win.top + win.height / 2;

    // 1. 优先命中窗口中心点所在的显示器
    chosen = enabled.find(
      (d) =>
        cx >= d.bounds.left &&
        cx < d.bounds.left + d.bounds.width &&
        cy >= d.bounds.top &&
        cy < d.bounds.top + d.bounds.height
    );

    // 2. 若中心点越界，按窗口与显示器的最大交集面积匹配
    if (!chosen) {
      let maxArea = 0;
      for (const d of enabled) {
        const ix = Math.max(
          0,
          Math.min(win.left + win.width, d.bounds.left + d.bounds.width) - Math.max(win.left, d.bounds.left)
        );
        const iy = Math.max(
          0,
          Math.min(win.top + win.height, d.bounds.top + d.bounds.height) - Math.max(win.top, d.bounds.top)
        );
        const area = ix * iy;
        if (area > maxArea) {
          maxArea = area;
          chosen = d;
        }
      }
    }
  }

  // 3. 兜底主显示器
  if (!chosen) {
    chosen = enabled.find((d) => d.isPrimary) ?? enabled[0];
  }

  return {
    availLeft: Math.round(chosen.workArea.left),
    availTop: Math.round(chosen.workArea.top),
    availWidth: Math.round(chosen.workArea.width),
    availHeight: Math.round(chosen.workArea.height),
    systemDpr:
      typeof chosen.displayZoomFactor === 'number' && chosen.displayZoomFactor > 0
        ? chosen.displayZoomFactor
        : undefined,
  };
}

/**
 * 校验 ScreenWorkArea 是否可信（防止网页防指纹或未完成布局时返回 0 或过小的伪装工作区）。
 */
export function isValidWorkArea(area?: ScreenWorkArea): area is ScreenWorkArea {
  return Boolean(
    area &&
      Number.isFinite(area.availLeft) &&
      Number.isFinite(area.availTop) &&
      Number.isFinite(area.availWidth) &&
      Number.isFinite(area.availHeight) &&
      area.availWidth >= 320 &&
      area.availHeight >= 240
  );
}

/**
 * 根据对齐方式与当前屏幕可用工作区计算窗口 (left, top)。
 * 返回 null 表示保持当前位置不移动。
 */
export function computeWindowPosition(
  alignment: WindowAlignment | undefined,
  targetWidth: number,
  targetHeight: number,
  workArea?: ScreenWorkArea,
  customPos?: { left?: number; top?: number }
): { left: number; top: number } | null {
  if (!alignment || alignment === 'keep') {
    return null;
  }

  if (alignment === 'custom') {
    const left = typeof customPos?.left === 'number' && Number.isFinite(customPos.left)
      ? Math.round(customPos.left)
      : workArea?.availLeft ?? 0;
    const top = typeof customPos?.top === 'number' && Number.isFinite(customPos.top)
      ? Math.round(customPos.top)
      : workArea?.availTop ?? 0;
    return { left, top };
  }

  if (!isValidWorkArea(workArea)) {
    return null;
  }

  const { availLeft, availTop, availWidth, availHeight } = workArea;
  const effW = Math.min(targetWidth, availWidth);
  const effH = Math.min(targetHeight, availHeight);
  let left = availLeft;
  let top = availTop;

  switch (alignment) {
    case 'center':
      left = availLeft + Math.round((availWidth - effW) / 2);
      top = availTop + Math.round((availHeight - effH) / 2);
      break;
    case 'top-left':
      left = availLeft;
      top = availTop;
      break;
    case 'top-right':
      left = availLeft + availWidth - effW;
      top = availTop;
      break;
    case 'bottom-left':
      left = availLeft;
      top = availTop + availHeight - effH;
      break;
    case 'bottom-right':
      left = availLeft + availWidth - effW;
      top = availTop + availHeight - effH;
      break;
  }

  const clampedTop = Math.max(availTop, top);
  const clampedLeft = Math.max(availLeft, left);
  return { left: Math.round(clampedLeft), top: Math.round(clampedTop) };
}

/**
 * 将键盘事件规范化为统一的快捷键字符串，例如 "Alt+Shift+1"、"Ctrl+Shift+K"。
 */
export function normalizeShortcutFromEvent(ev: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
  code?: string;
}): string | null {
  const key = ev.key;
  if (!key || ['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Unidentified'].includes(key)) {
    return null;
  }

  const parts: string[] = [];
  if (ev.ctrlKey) parts.push('Ctrl');
  if (ev.metaKey) parts.push('Meta');
  if (ev.altKey) parts.push('Alt');
  if (ev.shiftKey) parts.push('Shift');

  const isFnKey = /^F([1-9]|1[0-2])$/i.test(key);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === 'Shift' && !isFnKey)) {
    return null;
  }

  let mainKey = key;
  if (ev.code && /^Digit[0-9]$/.test(ev.code)) {
    mainKey = ev.code.slice(5);
  } else if (ev.code && /^Key[A-Z]$/.test(ev.code)) {
    mainKey = ev.code.slice(3);
  } else if (mainKey === ' ') {
    mainKey = 'Space';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

type CanonicalModifier = 'Ctrl' | 'Meta' | 'Alt' | 'Shift';

const CANONICAL_MODIFIER_ORDER: readonly CanonicalModifier[] = ['Ctrl', 'Meta', 'Alt', 'Shift'];

const MODIFIER_GLYPH_MAP: Record<string, CanonicalModifier> = {
  '⌃': 'Ctrl',
  '⌘': 'Meta',
  '⌥': 'Alt',
  '⇧': 'Shift',
};

const MODIFIER_ALIAS_MAP: Record<string, CanonicalModifier> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  macctrl: 'Ctrl',
  '⌃': 'Ctrl',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  super: 'Meta',
  '⌘': 'Meta',
  alt: 'Alt',
  opt: 'Alt',
  option: 'Alt',
  '⌥': 'Alt',
  shift: 'Shift',
  '⇧': 'Shift',
};

const KEY_GLYPH_MAP: Record<string, string> = {
  '␣': 'Space',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '↩': 'Enter',
  '⏎': 'Enter',
  '↵': 'Enter',
  '⇥': 'Tab',
  '⌫': 'Backspace',
  '⌦': 'Delete',
  '⎋': 'Escape',
  '↖': 'Home',
  '↘': 'End',
  '⇞': 'PageUp',
  '⇟': 'PageDown',
};

const NAMED_KEY_MAP: Record<string, string> = {
  space: 'Space',
  spacebar: 'Space',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  escape: 'Escape',
  esc: 'Escape',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pgup: 'PageUp',
  pagedown: 'PageDown',
  pgdown: 'PageDown',
  pgdn: 'PageDown',
  insert: 'Insert',
  ins: 'Insert',
  comma: ',',
  period: '.',
  minus: '-',
  equal: '=',
  equals: '=',
  plus: '+',
  medianexttrack: 'MediaNextTrack',
  mediaplaypause: 'MediaPlayPause',
  mediaprevtrack: 'MediaPrevTrack',
  mediastop: 'MediaStop',
};

function normalizeMainKeyToken(rawToken: string): string | undefined {
  const token = rawToken.replace(/[\uFE0E\uFE0F]/g, '').trim();
  if (!token) return undefined;

  const lower = token.toLowerCase();
  if (lower in MODIFIER_ALIAS_MAP || token in MODIFIER_GLYPH_MAP) {
    return undefined;
  }

  if (token in KEY_GLYPH_MAP) {
    return KEY_GLYPH_MAP[token];
  }

  if (/^F([1-9]|1[0-2])$/i.test(token)) {
    return token.toUpperCase();
  }

  if (lower in NAMED_KEY_MAP) {
    return NAMED_KEY_MAP[lower];
  }

  if (token.length === 1 && !/\s/.test(token)) {
    return token.toUpperCase();
  }

  return undefined;
}

export function normalizeShortcutString(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  let modifierTokens: string[] | null = null;
  let mainKeyToken: string | null = null;

  // Support macOS compact Unicode glyph strings (e.g. "⌥⇧R", "⌘⇧1", "⌥⇧␣", "⌘+").
  if (trimmed[0] in MODIFIER_GLYPH_MAP) {
    const glyphs: string[] = [];
    let pos = 0;
    while (pos < trimmed.length) {
      const ch = trimmed[pos];
      if (ch in MODIFIER_GLYPH_MAP) {
        glyphs.push(ch);
        pos += 1;
      } else if (/\s/.test(ch)) {
        pos += 1;
      } else {
        break;
      }
    }
    const rest = trimmed.slice(pos).trim();
    if (!rest) return undefined;
    if (!rest.includes('+') || rest === '+') {
      modifierTokens = glyphs;
      mainKeyToken = rest;
    }
  }

  // Otherwise parse "+"-delimited shortcut strings (including trailing "+" as main key, e.g. "Ctrl++").
  if (modifierTokens === null || mainKeyToken === null) {
    if (!trimmed.includes('+')) return undefined;
    const parts = trimmed.split('+').map((s) => s.trim());
    if (parts.length >= 3 && parts[parts.length - 1] === '' && parts[parts.length - 2] === '') {
      parts.splice(parts.length - 2, 2, '+');
    }
    if (parts.length < 2 || parts.some((p) => !p)) {
      return undefined;
    }
    modifierTokens = parts.slice(0, -1);
    mainKeyToken = parts[parts.length - 1];
  }

  const modifiers = new Set<CanonicalModifier>();
  for (const token of modifierTokens) {
    const mapped = MODIFIER_ALIAS_MAP[token.toLowerCase()];
    if (!mapped) return undefined;
    modifiers.add(mapped);
  }

  const mainKey = normalizeMainKeyToken(mainKeyToken);
  if (!mainKey) return undefined;

  const orderedModifiers = CANONICAL_MODIFIER_ORDER.filter((m) => modifiers.has(m));
  const isFnKey = /^F([1-9]|1[0-2])$/.test(mainKey);
  if (
    orderedModifiers.length === 0 ||
    (orderedModifiers.length === 1 && orderedModifiers[0] === 'Shift' && !isFnKey)
  ) {
    return undefined;
  }

  return [...orderedModifiers, mainKey].join('+');
}

/**
 * 根据 CSS 视口宽度返回主流前端框架断点名称（Tailwind CSS / Bootstrap 5）。
 */
export function getBreakpointBadge(
  viewportWidth: number | null,
  preset: BreakpointPreset
): string | null {
  if (preset === 'off' || viewportWidth === null || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return null;
  }

  if (preset === 'bootstrap') {
    if (viewportWidth >= 1400) return 'xxl';
    if (viewportWidth >= 1200) return 'xl';
    if (viewportWidth >= 992) return 'lg';
    if (viewportWidth >= 768) return 'md';
    if (viewportWidth >= 576) return 'sm';
    return 'xs';
  }

  // Tailwind CSS default breakpoints
  if (viewportWidth >= 1536) return '2xl';
  if (viewportWidth >= 1280) return 'xl';
  if (viewportWidth >= 1024) return 'lg';
  if (viewportWidth >= 768) return 'md';
  if (viewportWidth >= 640) return 'sm';
  return 'xs';
}
