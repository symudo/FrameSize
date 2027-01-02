export type DeviceType = 'desktop' | 'laptop' | 'tablet' | 'mobile';
export type ResizeTarget = 'viewport' | 'window';
export type WindowAlignment =
  | 'keep'
  | 'center'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'custom';

export type TooltipPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export type TooltipDisplayMode = 'both' | 'viewport' | 'window';
export type BreakpointPreset = 'tailwind' | 'bootstrap' | 'off';
export type LanguageSetting = 'auto' | 'zh' | 'en';
export type GridMode = 'columns' | 'pixel';

export interface Preset {
  id: string;
  title: string;
  width: number | null;
  height: number | null;
  target: ResizeTarget;
  icon: DeviceType;
  alignment: WindowAlignment;
  left?: number;
  top?: number;
  shortcut?: string;
}

export interface Settings {
  syncEnabled: boolean;
  closePopupOnResize: boolean;
  tooltipEnabled: boolean;
  tooltipDuration: number; // ms
  tooltipPosition: TooltipPosition;
  tooltipDisplay: TooltipDisplayMode;
  breakpointPreset: BreakpointPreset;
  enablePageShortcuts: boolean;
  autoZoomOversized: boolean; // 目标 Viewport 超出当前屏幕可用尺寸时自动降低页面 Zoom 以精准模拟
  language: LanguageSetting;
  gridMode: GridMode;
  gridColumns: number;
  gridGutter: number;
  gridMargin: number;
  gridMaxWidth: number | null;
  gridPixelStep: number;
  gridColor: string;
  gridOpacity: number;
}

export interface ScreenWorkArea {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  systemDpr?: number;
}

interface DisplayBoundsLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SystemDisplayLike {
  isPrimary?: boolean;
  isEnabled?: boolean;
  bounds: DisplayBoundsLike;
  workArea: DisplayBoundsLike;
  displayZoomFactor?: number;
}

export interface ViewportMetrics {
  innerWidth: number;
  innerHeight: number;
  screen: ScreenWorkArea;
  horizontalOverflowPx?: number;
  overflowHighlightActive?: boolean;
  rulersActive?: boolean;
  gridActive?: boolean;
}

export interface FrameOverhead {
  dx: number;
  dy: number;
}

export interface WindowSnapshot {
  width: number;
  height: number;
  left: number;
  top: number;
  state: chrome.windows.windowStateEnum;
  tabId?: number;
  zoom?: number;
}

export type PageStatus = 'ready' | 'needs-reload' | 'restricted';

export interface CurrentDimensions {
  windowId: number;
  windowWidth: number;
  windowHeight: number;
  viewportWidth: number | null;
  viewportHeight: number | null;
  zoom: number;
  autoZoomApplied?: boolean;
  screen?: ScreenWorkArea;
  canUndo: boolean;
  pageStatus: PageStatus;
  isRestrictedPage: boolean;
  horizontalOverflowPx?: number;
  overflowHighlightActive?: boolean;
  rulersActive?: boolean;
  gridActive?: boolean;
}

export interface ResizePayload {
  width: number | null;
  height: number | null;
  target: ResizeTarget;
  alignment?: WindowAlignment;
  left?: number;
  top?: number;
  screen?: ScreenWorkArea;
  popOut?: boolean;
  windowId?: number;
}

export interface ExportBundle {
  schema: 'framesize-v1';
  exportedAt: string;
  presets: Preset[];
  settings: Settings;
}

export type RuntimeMessage =
  | { type: 'GET_CURRENT_DIMENSIONS'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'APPLY_RESIZE'; payload: ResizePayload }
  | {
      type: 'APPLY_PRESET';
      presetId: string;
      screen?: ScreenWorkArea;
      popOut?: boolean;
      windowId?: number;
    }
  | { type: 'ROTATE_WINDOW'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'CENTER_WINDOW'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'RESET_ZOOM'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'TOGGLE_OVERFLOW_HIGHLIGHT'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'TOGGLE_RULERS'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'TOGGLE_GRID'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'RELOAD_ACTIVE_TAB'; screen?: ScreenWorkArea; windowId?: number }
  | { type: 'UNDO_RESIZE'; windowId?: number }
  | { type: 'MAXIMIZE_WINDOW'; windowId?: number }
  | { type: 'QUERY_PAGE_METRICS' }
  | { type: 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT' }
  | { type: 'TOGGLE_PAGE_RULERS' }
  | { type: 'TOGGLE_PAGE_GRID' }
  | { type: 'SHOW_TOOLTIP_HINT'; windowWidth?: number; windowHeight?: number };
