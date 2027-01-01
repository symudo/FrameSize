import { OVERFLOW_ATTR, TOOLTIP_HOST_ID } from './overflow';

export const LAYOUT_OUTLINE_STYLE_ID = 'framesize-layout-outline-style';

const EXCLUDED_SELECTOR =
  `:not(html):not(head):not(script):not(style):not(link):not(meta):not(title)` +
  `:not(noscript):not(template):not(base):not(param):not(source):not(track):not(wbr)` +
  `:not(#${TOOLTIP_HOST_ID}):not(#${TOOLTIP_HOST_ID} *):not([${OVERFLOW_ATTR}="true"])`;

const GUARD_SELECTOR = `:not(#${TOOLTIP_HOST_ID}):not(#${TOOLTIP_HOST_ID} *):not([${OVERFLOW_ATTR}="true"])`;

export const LAYOUT_OUTLINE_STYLE_CSS = `
  :where(*${EXCLUDED_SELECTOR}) {
    outline: 1px solid rgba(59, 130, 246, 0.55) !important;
    outline-offset: -1px !important;
  }
  :where(header, nav, main, section, article, aside, footer, form, fieldset, dialog)${GUARD_SELECTOR} {
    outline-color: rgba(139, 92, 246, 0.78) !important;
  }
  :where(h1, h2, h3, h4, h5, h6, p, ul, ol, li, table, blockquote, pre)${GUARD_SELECTOR} {
    outline-color: rgba(14, 165, 233, 0.72) !important;
  }
  :where(a, button, input, select, textarea, label, summary)${GUARD_SELECTOR} {
    outline-color: rgba(16, 185, 129, 0.8) !important;
  }
  :where(img, svg, video, audio, canvas, iframe, picture, figure)${GUARD_SELECTOR} {
    outline-color: rgba(245, 158, 11, 0.85) !important;
  }
  :where(*${EXCLUDED_SELECTOR})::before,
  :where(*${EXCLUDED_SELECTOR})::after {
    outline: 1px dashed rgba(236, 72, 153, 0.6) !important;
    outline-offset: -1px !important;
  }
`;

export interface LayoutOutlineController {
  isActive: () => boolean;
  enable: () => boolean;
  disable: () => void;
  toggle: () => boolean;
}

export interface LayoutOutlineControllerOptions {
  doc?: Document;
}

export function createLayoutOutlineController(
  options: LayoutOutlineControllerOptions = {}
): LayoutOutlineController {
  const doc = options.doc ?? document;
  let active = false;

  const enable = (): boolean => {
    const existing = doc.getElementById(LAYOUT_OUTLINE_STYLE_ID);
    if (existing) {
      active = true;
      return true;
    }

    const mountTarget = doc.head ?? doc.documentElement;
    if (!mountTarget) {
      active = false;
      return false;
    }

    const style = doc.createElement('style');
    style.id = LAYOUT_OUTLINE_STYLE_ID;
    style.textContent = LAYOUT_OUTLINE_STYLE_CSS;
    mountTarget.appendChild(style);
    active = true;
    return true;
  };

  const disable = (): void => {
    doc.getElementById(LAYOUT_OUTLINE_STYLE_ID)?.remove();
    active = false;
  };

  const toggle = (): boolean => {
    if (active) {
      disable();
      return false;
    }
    return enable();
  };

  return {
    isActive: () => active,
    enable,
    disable,
    toggle,
  };
}
