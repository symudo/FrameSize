import type { DeviceType } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface ShapeSpec {
  tag: 'rect' | 'line' | 'path' | 'polyline' | 'circle';
  attrs: Record<string, string>;
}

interface IconDef {
  strokeWidth?: string;
  filled?: boolean;
  shapes: readonly ShapeSpec[];
}

const DEVICE_ICONS: Record<DeviceType, IconDef> = {
  mobile: {
    shapes: [
      { tag: 'rect', attrs: { x: '7', y: '2.5', width: '10', height: '19', rx: '2.2' } },
      { tag: 'line', attrs: { x1: '11', y1: '18', x2: '13', y2: '18' } },
    ],
  },
  tablet: {
    shapes: [
      { tag: 'rect', attrs: { x: '4.5', y: '2.5', width: '15', height: '19', rx: '2.2' } },
      { tag: 'line', attrs: { x1: '11', y1: '18', x2: '13', y2: '18' } },
    ],
  },
  laptop: {
    shapes: [
      { tag: 'rect', attrs: { x: '3.5', y: '4.5', width: '17', height: '11.5', rx: '1.8' } },
      { tag: 'path', attrs: { d: 'M2 19h20' } },
    ],
  },
  desktop: {
    shapes: [
      { tag: 'rect', attrs: { x: '2.5', y: '3.5', width: '19', height: '13', rx: '2' } },
      { tag: 'path', attrs: { d: 'M8.5 20.5h7' } },
      { tag: 'path', attrs: { d: 'M12 16.5v4' } },
    ],
  },
};

export type UiIconName =
  | 'logo'
  | 'center'
  | 'rotate'
  | 'undo'
  | 'maximize'
  | 'plus'
  | 'bookmark'
  | 'settings'
  | 'popOut'
  | 'grip'
  | 'arrowUp'
  | 'arrowDown'
  | 'edit'
  | 'trash'
  | 'warning'
  | 'sun'
  | 'moon'
  | 'palette'
  | 'tooltip'
  | 'monitor'
  | 'layout'
  | 'clock'
  | 'closeWindow'
  | 'cloud'
  | 'keyboard'
  | 'zoom'
  | 'globe';

const UI_ICON_DEFS: Record<UiIconName, IconDef> = {
  logo: {
    strokeWidth: '2',
    shapes: [
      { tag: 'rect', attrs: { x: '3', y: '4', width: '18', height: '16', rx: '3', opacity: '0.35' } },
      { tag: 'polyline', attrs: { points: '14 8 18 8 18 12' } },
      { tag: 'polyline', attrs: { points: '10 16 6 16 6 12' } },
      { tag: 'line', attrs: { x1: '18', y1: '8', x2: '6', y2: '16' } },
    ],
  },
  center: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } },
      { tag: 'line', attrs: { x1: '12', y1: '2.5', x2: '12', y2: '6' } },
      { tag: 'line', attrs: { x1: '12', y1: '18', x2: '12', y2: '21.5' } },
      { tag: 'line', attrs: { x1: '2.5', y1: '12', x2: '6', y2: '12' } },
      { tag: 'line', attrs: { x1: '18', y1: '12', x2: '21.5', y2: '12' } },
    ],
  },
  rotate: {
    shapes: [
      { tag: 'path', attrs: { d: 'M20 7v6h-6' } },
      { tag: 'path', attrs: { d: 'M4 17v-6h6' } },
      { tag: 'path', attrs: { d: 'M20 13a8 8 0 0 0-14.5-4.7L4 11' } },
      { tag: 'path', attrs: { d: 'M4 11a8 8 0 0 0 14.5 4.7L20 13' } },
    ],
  },
  undo: {
    shapes: [
      { tag: 'polyline', attrs: { points: '9 14 4 9 9 4' } },
      { tag: 'path', attrs: { d: 'M20 20v-7a4 4 0 0 0-4-4H4' } },
    ],
  },
  maximize: {
    shapes: [
      { tag: 'polyline', attrs: { points: '15 3 21 3 21 9' } },
      { tag: 'polyline', attrs: { points: '9 21 3 21 3 15' } },
      { tag: 'line', attrs: { x1: '21', y1: '3', x2: '14', y2: '10' } },
      { tag: 'line', attrs: { x1: '3', y1: '21', x2: '10', y2: '14' } },
    ],
  },
  plus: {
    strokeWidth: '1.9',
    shapes: [
      { tag: 'line', attrs: { x1: '12', y1: '5', x2: '12', y2: '19' } },
      { tag: 'line', attrs: { x1: '5', y1: '12', x2: '19', y2: '12' } },
    ],
  },
  bookmark: {
    shapes: [
      { tag: 'path', attrs: { d: 'M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' } },
    ],
  },
  settings: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '3' } },
      {
        tag: 'path',
        attrs: {
          d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
        },
      },
    ],
  },
  popOut: {
    shapes: [
      { tag: 'path', attrs: { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' } },
      { tag: 'polyline', attrs: { points: '15 3 21 3 21 9' } },
      { tag: 'line', attrs: { x1: '10', y1: '14', x2: '21', y2: '3' } },
    ],
  },
  grip: {
    filled: true,
    shapes: [
      { tag: 'circle', attrs: { cx: '9', cy: '6', r: '1.5' } },
      { tag: 'circle', attrs: { cx: '15', cy: '6', r: '1.5' } },
      { tag: 'circle', attrs: { cx: '9', cy: '12', r: '1.5' } },
      { tag: 'circle', attrs: { cx: '15', cy: '12', r: '1.5' } },
      { tag: 'circle', attrs: { cx: '9', cy: '18', r: '1.5' } },
      { tag: 'circle', attrs: { cx: '15', cy: '18', r: '1.5' } },
    ],
  },
  arrowUp: {
    shapes: [
      { tag: 'line', attrs: { x1: '12', y1: '19', x2: '12', y2: '5' } },
      { tag: 'polyline', attrs: { points: '5 12 12 5 19 12' } },
    ],
  },
  arrowDown: {
    shapes: [
      { tag: 'line', attrs: { x1: '12', y1: '5', x2: '12', y2: '19' } },
      { tag: 'polyline', attrs: { points: '19 12 12 19 5 12' } },
    ],
  },
  edit: {
    shapes: [
      { tag: 'path', attrs: { d: 'M12 20h9' } },
      { tag: 'path', attrs: { d: 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z' } },
    ],
  },
  trash: {
    shapes: [
      { tag: 'polyline', attrs: { points: '3 6 5 6 21 6' } },
      { tag: 'path', attrs: { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' } },
      { tag: 'path', attrs: { d: 'M10 11v6' } },
      { tag: 'path', attrs: { d: 'M14 11v6' } },
      { tag: 'path', attrs: { d: 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' } },
    ],
  },
  warning: {
    strokeWidth: '2',
    shapes: [
      {
        tag: 'path',
        attrs: {
          d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
        },
      },
      { tag: 'line', attrs: { x1: '12', y1: '9', x2: '12', y2: '13' } },
      { tag: 'line', attrs: { x1: '12', y1: '17', x2: '12.01', y2: '17' } },
    ],
  },
  sun: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '4' } },
      { tag: 'line', attrs: { x1: '12', y1: '2.5', x2: '12', y2: '5' } },
      { tag: 'line', attrs: { x1: '12', y1: '19', x2: '12', y2: '21.5' } },
      { tag: 'line', attrs: { x1: '4.93', y1: '4.93', x2: '6.7', y2: '6.7' } },
      { tag: 'line', attrs: { x1: '17.3', y1: '17.3', x2: '19.07', y2: '19.07' } },
      { tag: 'line', attrs: { x1: '2.5', y1: '12', x2: '5', y2: '12' } },
      { tag: 'line', attrs: { x1: '19', y1: '12', x2: '21.5', y2: '12' } },
      { tag: 'line', attrs: { x1: '4.93', y1: '19.07', x2: '6.7', y2: '17.3' } },
      { tag: 'line', attrs: { x1: '17.3', y1: '6.7', x2: '19.07', y2: '4.93' } },
    ],
  },
  moon: {
    shapes: [
      { tag: 'path', attrs: { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' } },
    ],
  },
  palette: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
      { tag: 'path', attrs: { d: 'M12 3a9 9 0 0 0 0 18V3z' } },
    ],
  },
  tooltip: {
    shapes: [
      { tag: 'rect', attrs: { x: '3', y: '5', width: '18', height: '12', rx: '3' } },
      { tag: 'path', attrs: { d: 'M9 17l3 3 3-3' } },
    ],
  },
  monitor: {
    shapes: [
      { tag: 'rect', attrs: { x: '3', y: '4', width: '18', height: '12', rx: '2' } },
      { tag: 'line', attrs: { x1: '8', y1: '20', x2: '16', y2: '20' } },
      { tag: 'line', attrs: { x1: '12', y1: '16', x2: '12', y2: '20' } },
    ],
  },
  layout: {
    shapes: [
      { tag: 'rect', attrs: { x: '3', y: '4', width: '18', height: '16', rx: '2.5' } },
      { tag: 'line', attrs: { x1: '3', y1: '10', x2: '21', y2: '10' } },
      { tag: 'line', attrs: { x1: '9.5', y1: '10', x2: '9.5', y2: '20' } },
    ],
  },
  clock: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
      { tag: 'polyline', attrs: { points: '12 7 12 12 15.5 14' } },
    ],
  },
  closeWindow: {
    shapes: [
      { tag: 'rect', attrs: { x: '3', y: '4', width: '18', height: '16', rx: '2.5' } },
      { tag: 'line', attrs: { x1: '9.5', y1: '9.5', x2: '14.5', y2: '14.5' } },
      { tag: 'line', attrs: { x1: '14.5', y1: '9.5', x2: '9.5', y2: '14.5' } },
    ],
  },
  cloud: {
    shapes: [
      { tag: 'path', attrs: { d: 'M18 18H7a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 8.5 3.5 3.5 0 0 1 18 18z' } },
    ],
  },
  keyboard: {
    shapes: [
      { tag: 'rect', attrs: { x: '2.5', y: '6', width: '19', height: '12', rx: '2.2' } },
      { tag: 'line', attrs: { x1: '6.5', y1: '10', x2: '6.51', y2: '10' } },
      { tag: 'line', attrs: { x1: '10', y1: '10', x2: '10.01', y2: '10' } },
      { tag: 'line', attrs: { x1: '14', y1: '10', x2: '14.01', y2: '10' } },
      { tag: 'line', attrs: { x1: '17.5', y1: '10', x2: '17.51', y2: '10' } },
      { tag: 'line', attrs: { x1: '8', y1: '14', x2: '16', y2: '14' } },
    ],
  },
  zoom: {
    shapes: [
      { tag: 'circle', attrs: { cx: '11', cy: '11', r: '6.5' } },
      { tag: 'line', attrs: { x1: '20', y1: '20', x2: '15.8', y2: '15.8' } },
      { tag: 'line', attrs: { x1: '8.5', y1: '11', x2: '13.5', y2: '11' } },
      { tag: 'line', attrs: { x1: '11', y1: '8.5', x2: '11', y2: '13.5' } },
    ],
  },
  globe: {
    shapes: [
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
      { tag: 'line', attrs: { x1: '3', y1: '12', x2: '21', y2: '12' } },
      { tag: 'path', attrs: { d: 'M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z' } },
    ],
  },
};

function buildSvg(def: IconDef): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');

  if (def.filled) {
    svg.setAttribute('fill', 'currentColor');
  } else {
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', def.strokeWidth ?? '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }

  for (const shape of def.shapes) {
    const el = document.createElementNS(SVG_NS, shape.tag);
    for (const [k, v] of Object.entries(shape.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

export function createDeviceIcon(type: DeviceType): SVGSVGElement {
  return buildSvg(DEVICE_ICONS[type] ?? DEVICE_ICONS.desktop);
}

export function createUiIcon(name: UiIconName): SVGSVGElement {
  return buildSvg(UI_ICON_DEFS[name]);
}

export function setIconContent(el: HTMLElement, svg: SVGSVGElement): void {
  el.replaceChildren(svg);
}
