import { DEFAULT_SETTINGS } from '../shared/defaults';
import type { Settings } from '../shared/types';

export const OVERLAY_HOST_ID = 'framesize-overlay-host';
export const OVERLAY_Z_INDEX = '2147483646';
export const RULER_SIZE_PX = 20;

const SVG_NS = 'http://www.w3.org/2000/svg';

export type OverlayGridSettings = Pick<
  Settings,
  | 'gridMode'
  | 'gridColumns'
  | 'gridGutter'
  | 'gridMargin'
  | 'gridMaxWidth'
  | 'gridPixelStep'
  | 'gridColor'
  | 'gridOpacity'
>;

export interface ViewportOverlayOptions {
  doc?: Document;
  win?: Window;
  settings?: OverlayGridSettings;
}

export interface ViewportOverlayController {
  isRulersActive: () => boolean;
  isGridActive: () => boolean;
  toggleRulers: () => boolean;
  toggleGrid: () => boolean;
  updateSettings: (next: OverlayGridSettings) => void;
  scheduleRender: () => void;
  renderNow: () => void;
  destroy: () => void;
}

const OVERLAY_STYLE_CSS = `
  :host {
    --fs-ruler-bg: rgba(248, 250, 252, 0.92);
    --fs-ruler-border: rgba(15, 23, 42, 0.22);
    --fs-ruler-major: #0f172a;
    --fs-ruler-medium: #475569;
    --fs-ruler-minor: #94a3b8;
    --fs-ruler-text: #0f172a;
    all: initial;
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
  }
  @media (prefers-color-scheme: dark) {
    :host {
      --fs-ruler-bg: rgba(15, 17, 23, 0.92);
      --fs-ruler-border: rgba(248, 250, 252, 0.22);
      --fs-ruler-major: #f8fafc;
      --fs-ruler-medium: #cbd5e1;
      --fs-ruler-minor: #64748b;
      --fs-ruler-text: #f8fafc;
    }
  }
  .fs-overlay-root {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
  }
  .fs-grid-layer {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
    z-index: 1;
  }
  .fs-grid-columns {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    margin: 0 auto;
    display: grid;
    pointer-events: none;
  }
  .fs-grid-col {
    height: 100%;
    box-sizing: border-box;
    pointer-events: none;
  }
  .fs-grid-pixel {
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .fs-rulers-layer {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
    z-index: 2;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  .fs-ruler-corner {
    position: fixed;
    top: 0;
    left: 0;
    width: ${RULER_SIZE_PX}px;
    height: ${RULER_SIZE_PX}px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--fs-ruler-bg);
    border-right: 1px solid var(--fs-ruler-border);
    border-bottom: 1px solid var(--fs-ruler-border);
    color: var(--fs-ruler-text);
    font-size: 8px;
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.02em;
    pointer-events: none;
    z-index: 3;
  }
  .fs-ruler-top {
    position: fixed;
    top: 0;
    left: 0;
    height: ${RULER_SIZE_PX}px;
    box-sizing: border-box;
    background: var(--fs-ruler-bg);
    border-bottom: 1px solid var(--fs-ruler-border);
    pointer-events: none;
    display: block;
  }
  .fs-ruler-left {
    position: fixed;
    top: 0;
    left: 0;
    width: ${RULER_SIZE_PX}px;
    box-sizing: border-box;
    background: var(--fs-ruler-bg);
    border-right: 1px solid var(--fs-ruler-border);
    pointer-events: none;
    display: block;
  }
  .fs-tick-major {
    stroke: var(--fs-ruler-major);
    stroke-width: 1;
    fill: none;
  }
  .fs-tick-medium {
    stroke: var(--fs-ruler-medium);
    stroke-width: 1;
    fill: none;
  }
  .fs-tick-minor {
    stroke: var(--fs-ruler-minor);
    stroke-width: 1;
    fill: none;
  }
  .fs-ruler-label {
    fill: var(--fs-ruler-text);
    font-size: 9px;
    font-weight: 600;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    user-select: none;
  }
  .hidden {
    display: none;
  }
`;

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : DEFAULT_SETTINGS.gridColor.slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function rgba(rgb: { r: number; g: number; b: number }, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, Number(alpha.toFixed(3))));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamped})`;
}

function createSvgElement(doc: Document, tag: string): Element {
  if (typeof doc.createElementNS === 'function') {
    return doc.createElementNS(SVG_NS, tag);
  }
  return doc.createElement(tag);
}

function buildHorizontalRulerSvg(doc: Document, width: number): Element {
  const safeW = Math.max(0, Math.round(width));
  const svg = createSvgElement(doc, 'svg');
  svg.setAttribute('class', 'fs-ruler-top');
  svg.setAttribute('width', String(safeW));
  svg.setAttribute('height', String(RULER_SIZE_PX));
  svg.setAttribute('viewBox', `0 0 ${safeW} ${RULER_SIZE_PX}`);
  svg.setAttribute('aria-hidden', 'true');

  let majorPath = '';
  let mediumPath = '';
  let minorPath = '';

  for (let x = 0; x <= safeW; x += 10) {
    const pos = x + 0.5;
    if (x % 100 === 0) {
      majorPath += `M${pos} 8V${RULER_SIZE_PX}`;
    } else if (x % 50 === 0) {
      mediumPath += `M${pos} 13V${RULER_SIZE_PX}`;
    } else {
      minorPath += `M${pos} 16V${RULER_SIZE_PX}`;
    }
  }

  if (minorPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-minor');
    p.setAttribute('d', minorPath);
    svg.appendChild(p);
  }
  if (mediumPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-medium');
    p.setAttribute('d', mediumPath);
    svg.appendChild(p);
  }
  if (majorPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-major');
    p.setAttribute('d', majorPath);
    svg.appendChild(p);
  }

  for (let x = 100; x <= safeW; x += 100) {
    const label = createSvgElement(doc, 'text');
    label.setAttribute('class', 'fs-ruler-label');
    label.setAttribute('x', String(x + 3));
    label.setAttribute('y', '10');
    label.textContent = String(x);
    svg.appendChild(label);
  }

  return svg;
}

function buildVerticalRulerSvg(doc: Document, height: number): Element {
  const safeH = Math.max(0, Math.round(height));
  const svg = createSvgElement(doc, 'svg');
  svg.setAttribute('class', 'fs-ruler-left');
  svg.setAttribute('width', String(RULER_SIZE_PX));
  svg.setAttribute('height', String(safeH));
  svg.setAttribute('viewBox', `0 0 ${RULER_SIZE_PX} ${safeH}`);
  svg.setAttribute('aria-hidden', 'true');

  let majorPath = '';
  let mediumPath = '';
  let minorPath = '';

  for (let y = 0; y <= safeH; y += 10) {
    const pos = y + 0.5;
    if (y % 100 === 0) {
      majorPath += `M8 ${pos}H${RULER_SIZE_PX}`;
    } else if (y % 50 === 0) {
      mediumPath += `M13 ${pos}H${RULER_SIZE_PX}`;
    } else {
      minorPath += `M16 ${pos}H${RULER_SIZE_PX}`;
    }
  }

  if (minorPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-minor');
    p.setAttribute('d', minorPath);
    svg.appendChild(p);
  }
  if (mediumPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-medium');
    p.setAttribute('d', mediumPath);
    svg.appendChild(p);
  }
  if (majorPath) {
    const p = createSvgElement(doc, 'path');
    p.setAttribute('class', 'fs-tick-major');
    p.setAttribute('d', majorPath);
    svg.appendChild(p);
  }

  for (let y = 100; y <= safeH; y += 100) {
    const label = createSvgElement(doc, 'text');
    label.setAttribute('class', 'fs-ruler-label');
    label.setAttribute('x', '10');
    label.setAttribute('y', String(y + 3));
    label.setAttribute('text-anchor', 'end');
    label.setAttribute('transform', `rotate(-90 10 ${y + 3})`);
    label.textContent = String(y);
    svg.appendChild(label);
  }

  return svg;
}

export function extractOverlaySettings(settings: Settings): OverlayGridSettings {
  return {
    gridMode: settings.gridMode,
    gridColumns: settings.gridColumns,
    gridGutter: settings.gridGutter,
    gridMargin: settings.gridMargin,
    gridMaxWidth: settings.gridMaxWidth,
    gridPixelStep: settings.gridPixelStep,
    gridColor: settings.gridColor,
    gridOpacity: settings.gridOpacity,
  };
}

export function createViewportOverlay(
  options: ViewportOverlayOptions = {}
): ViewportOverlayController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;

  let settings: OverlayGridSettings = options.settings
    ? { ...options.settings }
    : extractOverlaySettings(DEFAULT_SETTINGS);
  let rulersActive = false;
  let gridActive = false;
  let hostEl: HTMLDivElement | null = null;
  let gridLayerEl: HTMLDivElement | null = null;
  let rulersLayerEl: HTMLDivElement | null = null;
  let rafId: number | null = null;

  const cancelPendingFrame = (): void => {
    if (rafId !== null && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const unmountHost = (): void => {
    cancelPendingFrame();
    hostEl?.remove();
    doc.getElementById(OVERLAY_HOST_ID)?.remove();
    hostEl = null;
    gridLayerEl = null;
    rulersLayerEl = null;
  };

  const ensureOverlayDom = (): boolean => {
    const docEl = doc.documentElement;
    if (!docEl) return false;
    if (hostEl && gridLayerEl && rulersLayerEl && docEl.contains(hostEl)) {
      return true;
    }

    doc.getElementById(OVERLAY_HOST_ID)?.remove();

    hostEl = doc.createElement('div');
    hostEl.id = OVERLAY_HOST_ID;
    hostEl.style.all = 'initial';
    hostEl.style.position = 'fixed';
    hostEl.style.inset = '0';
    hostEl.style.width = '100%';
    hostEl.style.height = '100%';
    hostEl.style.overflow = 'hidden';
    hostEl.style.zIndex = OVERLAY_Z_INDEX;
    hostEl.style.pointerEvents = 'none';

    const shadow = hostEl.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = OVERLAY_STYLE_CSS;

    const root = doc.createElement('div');
    root.className = 'fs-overlay-root';

    gridLayerEl = doc.createElement('div');
    gridLayerEl.className = 'fs-grid-layer hidden';

    rulersLayerEl = doc.createElement('div');
    rulersLayerEl.className = 'fs-rulers-layer hidden';

    root.append(gridLayerEl, rulersLayerEl);
    shadow.appendChild(style);
    shadow.appendChild(root);
    docEl.appendChild(hostEl);
    return true;
  };

  const renderGrid = (): void => {
    if (!gridLayerEl) return;
    if (!gridActive) {
      gridLayerEl.classList.add('hidden');
      gridLayerEl.replaceChildren();
      return;
    }

    gridLayerEl.classList.remove('hidden');
    const rgb = hexToRgb(settings.gridColor);
    const fillColor = rgba(rgb, settings.gridOpacity);
    const edgeColor = rgba(rgb, Math.min(0.85, settings.gridOpacity * 1.8));

    if (settings.gridMode === 'pixel') {
      const step = Math.max(4, Math.round(settings.gridPixelStep));
      const majorStep = step * 4;
      const pixelEl = doc.createElement('div');
      pixelEl.className = 'fs-grid-pixel';
      pixelEl.dataset.gridMode = 'pixel';
      pixelEl.dataset.pixelStep = String(step);
      pixelEl.style.backgroundImage = [
        `linear-gradient(to right, ${fillColor} 1px, transparent 1px)`,
        `linear-gradient(to bottom, ${fillColor} 1px, transparent 1px)`,
        `linear-gradient(to right, ${edgeColor} 1px, transparent 1px)`,
        `linear-gradient(to bottom, ${edgeColor} 1px, transparent 1px)`,
      ].join(', ');
      pixelEl.style.backgroundSize = `${step}px ${step}px, ${step}px ${step}px, ${majorStep}px ${majorStep}px, ${majorStep}px ${majorStep}px`;
      gridLayerEl.replaceChildren(pixelEl);
      return;
    }

    const colCount = Math.max(1, Math.min(24, Math.round(settings.gridColumns)));
    const gutter = Math.max(0, Math.round(settings.gridGutter));
    const margin = Math.max(0, Math.round(settings.gridMargin));

    const container = doc.createElement('div');
    container.className = 'fs-grid-columns';
    container.dataset.gridMode = 'columns';
    container.dataset.columns = String(colCount);
    container.style.gridTemplateColumns = `repeat(${colCount}, minmax(0, 1fr))`;
    container.style.columnGap = `${gutter}px`;
    container.style.paddingLeft = `${margin}px`;
    container.style.paddingRight = `${margin}px`;
    container.style.maxWidth =
      settings.gridMaxWidth !== null && settings.gridMaxWidth > 0
        ? `${Math.round(settings.gridMaxWidth)}px`
        : 'none';

    const cols: HTMLDivElement[] = [];
    for (let i = 0; i < colCount; i++) {
      const col = doc.createElement('div');
      col.className = 'fs-grid-col';
      col.style.backgroundColor = fillColor;
      col.style.borderLeft = `1px solid ${edgeColor}`;
      col.style.borderRight = `1px solid ${edgeColor}`;
      cols.push(col);
    }
    container.replaceChildren(...cols);
    gridLayerEl.replaceChildren(container);
  };

  const renderRulers = (): void => {
    if (!rulersLayerEl) return;
    if (!rulersActive) {
      rulersLayerEl.classList.add('hidden');
      rulersLayerEl.replaceChildren();
      return;
    }

    rulersLayerEl.classList.remove('hidden');
    const viewportW = Math.max(0, Math.round(win.innerWidth || 0));
    const viewportH = Math.max(0, Math.round(win.innerHeight || 0));

    const corner = doc.createElement('div');
    corner.className = 'fs-ruler-corner';
    corner.textContent = 'px';

    const topSvg = buildHorizontalRulerSvg(doc, viewportW);
    const leftSvg = buildVerticalRulerSvg(doc, viewportH);

    rulersLayerEl.replaceChildren(topSvg, leftSvg, corner);
  };

  const renderNow = (): void => {
    cancelPendingFrame();
    if (!rulersActive && !gridActive) {
      unmountHost();
      return;
    }
    if (!ensureOverlayDom()) return;
    renderGrid();
    renderRulers();
  };

  const scheduleRender = (): void => {
    if (!rulersActive && !gridActive) return;
    if (rafId !== null) return;
    if (typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        renderNow();
      });
    } else {
      renderNow();
    }
  };

  const toggleRulers = (): boolean => {
    rulersActive = !rulersActive;
    renderNow();
    return rulersActive;
  };

  const toggleGrid = (): boolean => {
    gridActive = !gridActive;
    renderNow();
    return gridActive;
  };

  const updateSettings = (next: OverlayGridSettings): void => {
    settings = { ...next };
    if (gridActive || rulersActive) {
      renderNow();
    }
  };

  const destroy = (): void => {
    rulersActive = false;
    gridActive = false;
    unmountHost();
  };

  return {
    isRulersActive: () => rulersActive,
    isGridActive: () => gridActive,
    toggleRulers,
    toggleGrid,
    updateSettings,
    scheduleRender,
    renderNow,
    destroy,
  };
}
