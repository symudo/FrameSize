import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOverflowHighlighter,
  measureHorizontalOverflowPx,
  OVERFLOW_ATTR,
  OVERFLOW_STYLE_ID,
  TOOLTIP_HOST_ID,
} from '../src/content/overflow';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { RuntimeMessage, Settings } from '../src/shared/types';

interface FakeRect {
  left: number;
  right: number;
  top?: number;
  bottom?: number;
  width: number;
  height: number;
}

interface FakeComputedStyle {
  display?: string;
  visibility?: string;
  opacity?: string;
  position?: string;
  overflow?: string;
  overflowX?: string;
  direction?: string;
  transform?: string;
  filter?: string;
  backdropFilter?: string;
  perspective?: string;
  contain?: string;
  willChange?: string;
}

interface FakeNodeOptions {
  tagName?: string;
  id?: string;
  namespaceURI?: string;
  rect?: FakeRect;
  style?: FakeComputedStyle;
  children?: FakeNode[];
  shadowRoot?: FakeShadowRoot | null;
}

class FakeNode {
  tagName: string;
  id: string;
  namespaceURI: string;
  rect: FakeRect;
  computedStyle: FakeComputedStyle;
  children: FakeNode[];
  shadowRoot: FakeShadowRoot | null;
  attributes = new Map<string, string>();
  textContent = '';
  removed = false;
  onReadRect?: () => void;
  onMutate?: (op: string) => void;

  constructor(opts: FakeNodeOptions = {}) {
    this.tagName = (opts.tagName ?? 'DIV').toUpperCase();
    this.id = opts.id ?? '';
    this.namespaceURI = opts.namespaceURI ?? 'http://www.w3.org/1999/xhtml';
    this.rect = opts.rect ?? { left: 0, right: 100, width: 100, height: 40 };
    this.computedStyle = opts.style ?? {};
    this.children = opts.children ?? [];
    this.shadowRoot = opts.shadowRoot ?? null;
  }

  getBoundingClientRect(): DOMRect {
    this.onReadRect?.();
    return {
      left: this.rect.left,
      right: this.rect.right,
      top: this.rect.top ?? 0,
      bottom: this.rect.bottom ?? this.rect.height,
      width: this.rect.width,
      height: this.rect.height,
      x: this.rect.left,
      y: this.rect.top ?? 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  setAttribute(name: string, value: string): void {
    this.onMutate?.(`set:${name}`);
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.onMutate?.(`remove:${name}`);
    this.attributes.delete(name);
  }

  appendChild(child: FakeNode): FakeNode {
    this.onMutate?.('appendChild');
    this.children.push(child);
    return child;
  }

  remove(): void {
    this.onMutate?.('remove');
    this.removed = true;
  }
}

class FakeShadowRoot {
  children: FakeNode[];

  constructor(children: FakeNode[] = []) {
    this.children = children;
  }

  getElementById(id: string): FakeNode | null {
    return this.children.find((c) => !c.removed && c.id === id) ?? null;
  }

  querySelector(selector: string): FakeNode | null {
    if (selector.startsWith('#')) {
      return this.getElementById(selector.slice(1));
    }
    return null;
  }

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
}

function createFakeEnv(params: {
  clientWidth?: number;
  scrollWidth?: number;
  scrollX?: number;
  direction?: 'ltr' | 'rtl';
  bodyChildren?: FakeNode[];
}) {
  const head = new FakeNode({ tagName: 'HEAD' });
  const body = new FakeNode({ tagName: 'BODY', children: params.bodyChildren ?? [] });
  const docEl = {
    clientWidth: params.clientWidth ?? 1000,
    scrollWidth: params.scrollWidth ?? 1200,
    scrollLeft: params.scrollX ?? 0,
    computedStyle: { direction: params.direction ?? 'ltr' } as FakeComputedStyle,
    appendChild: (node: FakeNode) => head.appendChild(node),
  };

  const doc = {
    documentElement: docEl,
    head,
    body,
    getElementById(id: string): FakeNode | null {
      return head.children.find((c) => !c.removed && c.id === id) ?? null;
    },
    createElement(tag: string): FakeNode {
      return new FakeNode({ tagName: tag });
    },
  } as unknown as Document;

  const timers: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  const rafs: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
  let nextId = 1;

  const win = {
    innerWidth: params.clientWidth ?? 1000,
    scrollX: params.scrollX ?? 0,
    getComputedStyle(el: FakeNode): CSSStyleDeclaration {
      const s = el.computedStyle ?? {};
      return {
        display: s.display ?? 'block',
        visibility: s.visibility ?? 'visible',
        opacity: s.opacity ?? '1',
        position: s.position ?? 'static',
        overflow: s.overflow ?? 'visible',
        overflowX: s.overflowX ?? s.overflow ?? 'visible',
        direction: s.direction ?? 'ltr',
        transform: s.transform ?? 'none',
        filter: s.filter ?? 'none',
        backdropFilter: s.backdropFilter ?? 'none',
        perspective: s.perspective ?? 'none',
        contain: s.contain ?? 'none',
        willChange: s.willChange ?? 'auto',
      } as CSSStyleDeclaration;
    },
    setTimeout(cb: () => void): number {
      const id = nextId++;
      timers.push({ id, cb, cleared: false });
      return id;
    },
    clearTimeout(id: number): void {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    requestAnimationFrame(cb: () => void): number {
      const id = nextId++;
      rafs.push({ id, cb, cleared: false });
      return id;
    },
    cancelAnimationFrame(id: number): void {
      const r = rafs.find((x) => x.id === id);
      if (r) r.cleared = true;
    },
  } as unknown as Window;

  const flushTimers = () => {
    for (const t of timers.splice(0)) {
      if (!t.cleared) t.cb();
    }
  };
  const flushRafs = () => {
    for (const r of rafs.splice(0)) {
      if (!r.cleared) r.cb();
    }
  };

  return { doc, win, docEl, head, body, timers, rafs, flushTimers, flushRafs };
}

describe('content overflow detection & highlighting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('measures horizontal overflow and ignores sub-pixel deltas <= 1px', () => {
    const env0 = createFakeEnv({ clientWidth: 1000, scrollWidth: 1000 });
    expect(measureHorizontalOverflowPx(env0.doc)).toBe(0);

    const envSubPixel = createFakeEnv({ clientWidth: 1000, scrollWidth: 1001 });
    expect(measureHorizontalOverflowPx(envSubPixel.doc)).toBe(0);

    const envOverflow = createFakeEnv({ clientWidth: 1000, scrollWidth: 1176 });
    expect(measureHorizontalOverflowPx(envOverflow.doc)).toBe(176);
  });

  it('batches all getBoundingClientRect reads before DOM mutations and cleans up on clear()', () => {
    const ops: string[] = [];
    const okEl = new FakeNode({ rect: { left: 0, right: 500, width: 500, height: 40 } });
    const wideEl = new FakeNode({ rect: { left: 0, right: 1200, width: 1200, height: 40 } });
    for (const node of [okEl, wideEl]) {
      node.onReadRect = () => ops.push('read');
      node.onMutate = (op) => ops.push(`write:${op}`);
    }

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [okEl, wideEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    expect(highlighter.apply()).toBe(true);
    expect(highlighter.isActive()).toBe(true);
    expect(okEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).not.toBeNull();

    // Verify no write occurred before any read
    const lastReadIdx = ops.lastIndexOf('read');
    const firstWriteIdx = ops.findIndex((o) => o.startsWith('write:'));
    expect(lastReadIdx).toBeGreaterThanOrEqual(0);
    expect(firstWriteIdx).toBeGreaterThan(lastReadIdx);

    highlighter.clear();
    expect(highlighter.isActive()).toBe(false);
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(env.doc.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
  });

  it('does not falsely flag position: fixed elements when page is horizontally scrolled', () => {
    const fixedHeader = new FakeNode({
      rect: { left: 0, right: 1000, width: 1000, height: 56 },
      style: { position: 'fixed' },
    });
    const fixedOverflowing = new FakeNode({
      rect: { left: 900, right: 1120, width: 220, height: 40 },
      style: { position: 'fixed' },
    });
    const normalOverflowing = new FakeNode({
      // When scrolled right by 150px, a 1200px element has rect.right = 1050 -> absRight = 1200
      rect: { left: -150, right: 1050, width: 1200, height: 40 },
      style: { position: 'static' },
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      scrollX: 150,
      bodyChildren: [fixedHeader, fixedOverflowing, normalOverflowing],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(fixedHeader.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(fixedOverflowing.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(normalOverflowing.getAttribute(OVERFLOW_ATTR)).toBe('true');
  });

  it.each(['hidden', 'clip', 'scroll', 'auto'] as const)(
    'excludes wide children inside overflow-x: %s clipping containers while flagging overflowing containers themselves',
    (overflowVal) => {
      const clippedChild = new FakeNode({
        rect: { left: 0, right: 1500, width: 1500, height: 40 },
      });
      const safeClipContainer = new FakeNode({
        rect: { left: 0, right: 800, width: 800, height: 100 },
        style: { overflowX: overflowVal },
        children: [clippedChild],
      });

      const innerChildOfOverflowingContainer = new FakeNode({
        rect: { left: 0, right: 1800, width: 1800, height: 40 },
      });
      const overflowingClipContainer = new FakeNode({
        rect: { left: 0, right: 1250, width: 1250, height: 100 },
        style: { overflowX: overflowVal },
        children: [innerChildOfOverflowingContainer],
      });

      const env = createFakeEnv({
        clientWidth: 1000,
        scrollWidth: 1250,
        bodyChildren: [safeClipContainer, overflowingClipContainer],
      });
      const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
      highlighter.apply();

      expect(safeClipContainer.getAttribute(OVERFLOW_ATTR)).toBeNull();
      expect(clippedChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
      expect(overflowingClipContainer.getAttribute(OVERFLOW_ATTR)).toBe('true');
      expect(innerChildOfOverflowingContainer.getAttribute(OVERFLOW_ATTR)).toBeNull();
    }
  );

  it('excludes invisible elements (display: none, opacity: 0, visibility: hidden) and SVG child elements', () => {
    const displayNoneChild = new FakeNode({ rect: { left: 0, right: 1400, width: 1400, height: 40 } });
    const displayNoneEl = new FakeNode({
      rect: { left: 0, right: 1400, width: 1400, height: 40 },
      style: { display: 'none' },
      children: [displayNoneChild],
    });

    const zeroOpacityChild = new FakeNode({ rect: { left: 0, right: 1400, width: 1400, height: 40 } });
    const zeroOpacityEl = new FakeNode({
      rect: { left: 0, right: 1400, width: 1400, height: 40 },
      style: { opacity: '0' },
      children: [zeroOpacityChild],
    });

    const visibleChildOfHiddenParent = new FakeNode({
      rect: { left: 0, right: 1300, width: 1300, height: 40 },
      style: { visibility: 'visible' },
    });
    const visibilityHiddenEl = new FakeNode({
      rect: { left: 0, right: 1300, width: 1300, height: 40 },
      style: { visibility: 'hidden' },
      children: [visibleChildOfHiddenParent],
    });

    const svgPath = new FakeNode({
      tagName: 'path',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
    });
    const svgGroup = new FakeNode({
      tagName: 'g',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      children: [svgPath],
    });
    const svgRoot = new FakeNode({
      tagName: 'svg',
      namespaceURI: 'http://www.w3.org/2000/svg',
      rect: { left: 0, right: 1150, width: 1150, height: 60 },
      children: [svgGroup],
    });

    const tooltipChild = new FakeNode({ rect: { left: 0, right: 1500, width: 1500, height: 40 } });
    const tooltipHost = new FakeNode({
      id: TOOLTIP_HOST_ID,
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      shadowRoot: new FakeShadowRoot([tooltipChild]),
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1300,
      bodyChildren: [displayNoneEl, zeroOpacityEl, visibilityHiddenEl, svgRoot, tooltipHost],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(displayNoneEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(displayNoneChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(zeroOpacityEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(zeroOpacityChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(visibilityHiddenEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(visibleChildOfHiddenParent.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(svgRoot.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(svgGroup.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(svgPath.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(tooltipHost.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(tooltipChild.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('penetrates Open Shadow DOM, injects highlight style into shadow root, and cleans up on clear()', () => {
    const shadowOverflowEl = new FakeNode({
      rect: { left: 0, right: 1220, width: 1220, height: 50 },
    });
    const shadowRoot = new FakeShadowRoot([shadowOverflowEl]);
    const customHost = new FakeNode({
      tagName: 'MY-WIDGET',
      rect: { left: 0, right: 900, width: 900, height: 50 },
      shadowRoot,
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1220,
      bodyChildren: [customHost],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });

    highlighter.apply();
    expect(customHost.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(shadowOverflowEl.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(shadowRoot.getElementById(OVERFLOW_STYLE_ID)).not.toBeNull();

    highlighter.clear();
    expect(shadowOverflowEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(shadowRoot.getElementById(OVERFLOW_STYLE_ID)).toBeNull();
  });

  it('debounces and uses rAF for scheduleSync on repeated resizes, and clears immediately when overflow hits 0', () => {
    let rectReads = 0;
    const wideEl = new FakeNode({ rect: { left: 0, right: 1200, width: 1200, height: 40 } });
    wideEl.onReadRect = () => {
      rectReads += 1;
    };

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [wideEl],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win, debounceMs: 120 });

    highlighter.apply();
    expect(rectReads).toBe(1);

    // Rapid resize burst should NOT synchronously rescan
    highlighter.scheduleSync();
    highlighter.scheduleSync();
    highlighter.scheduleSync();
    expect(rectReads).toBe(1);

    // Flushing debounce queues a single rAF; still hasn't scanned yet
    env.flushTimers();
    expect(rectReads).toBe(1);

    // Flushing rAF executes exactly one rescan
    env.flushRafs();
    expect(rectReads).toBe(2);

    // When overflow drops to 0, scheduleSync clears immediately without waiting
    env.docEl.scrollWidth = 1000;
    highlighter.scheduleSync();
    expect(highlighter.isActive()).toBe(false);
    expect(wideEl.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('ignores left off-screen elements in LTR pages (skip-link, collapsed drawer, sr-only) and checks left side in RTL pages', () => {
    const skipLink = new FakeNode({
      rect: { left: -9999, right: -9899, width: 100, height: 24 },
      style: { position: 'absolute' },
    });
    const collapsedDrawer = new FakeNode({
      rect: { left: -300, right: 0, width: 300, height: 600 },
      style: { position: 'fixed', transform: 'translateX(-100%)' },
    });
    const srOnly = new FakeNode({
      rect: { left: -10000, right: -9999, width: 1, height: 1 },
      style: { position: 'absolute' },
    });
    const rightOverflowEl = new FakeNode({
      rect: { left: 0, right: 1200, width: 1200, height: 40 },
    });

    const ltrEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      direction: 'ltr',
      bodyChildren: [skipLink, collapsedDrawer, srOnly, rightOverflowEl],
    });
    const ltrHighlighter = createOverflowHighlighter({ doc: ltrEnv.doc, win: ltrEnv.win });
    ltrHighlighter.apply();

    expect(skipLink.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(collapsedDrawer.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(srOnly.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(rightOverflowEl.getAttribute(OVERFLOW_ATTR)).toBe('true');

    // In RTL pages, left-side overflow causes the scrollbar while right off-screen elements do not
    const rtlLeftOverflow = new FakeNode({
      rect: { left: -200, right: 1000, width: 1200, height: 40 },
    });
    const rtlRightOffscreen = new FakeNode({
      rect: { left: 1100, right: 1400, width: 300, height: 40 },
      style: { position: 'absolute' },
    });

    const rtlEnv = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      direction: 'rtl',
      bodyChildren: [rtlLeftOverflow, rtlRightOffscreen],
    });
    const rtlHighlighter = createOverflowHighlighter({ doc: rtlEnv.doc, win: rtlEnv.win });
    rtlHighlighter.apply();

    expect(rtlLeftOverflow.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(rtlRightOffscreen.getAttribute(OVERFLOW_ATTR)).toBeNull();
  });

  it('detects escaping fixed/absolute descendants inside clipping containers while pruning trapped ones', () => {
    const escapingAbs = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'absolute' },
    });
    const escapingFixed = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    const clippedStatic = new FakeNode({
      rect: { left: 0, right: 1500, width: 1500, height: 40 },
      style: { position: 'static' },
    });
    const staticClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', position: 'static' },
      children: [clippedStatic, escapingAbs, escapingFixed],
    });

    const trappedAbs = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'absolute' },
    });
    const escapingFixedFromRel = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    const relativeClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', position: 'relative' },
      children: [trappedAbs, escapingFixedFromRel],
    });

    let trappedFixedRead = false;
    const trappedFixed = new FakeNode({
      rect: { left: 900, right: 1200, width: 300, height: 40 },
      style: { position: 'fixed' },
    });
    trappedFixed.onReadRect = () => {
      trappedFixedRead = true;
    };
    const transformedClipper = new FakeNode({
      rect: { left: 0, right: 800, width: 800, height: 100 },
      style: { overflowX: 'hidden', transform: 'translateZ(0)' },
      children: [trappedFixed],
    });

    const env = createFakeEnv({
      clientWidth: 1000,
      scrollWidth: 1200,
      bodyChildren: [staticClipper, relativeClipper, transformedClipper],
    });
    const highlighter = createOverflowHighlighter({ doc: env.doc, win: env.win });
    highlighter.apply();

    expect(clippedStatic.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(escapingAbs.getAttribute(OVERFLOW_ATTR)).toBe('true');
    expect(escapingFixed.getAttribute(OVERFLOW_ATTR)).toBe('true');

    expect(trappedAbs.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(escapingFixedFromRel.getAttribute(OVERFLOW_ATTR)).toBe('true');

    expect(trappedFixed.getAttribute(OVERFLOW_ATTR)).toBeNull();
    expect(trappedFixedRead).toBe(false);
  });
});

interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
  clientWidth: number;
  scrollWidth: number;
  style: Record<string, string>;
  attributes: Map<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  shadowRoot: FakeElement | null;
  className: string;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    contains: (token: string) => boolean;
  };
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  attachShadow: (init: { mode: string }) => FakeElement;
  appendChild: (child: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  contains: (node: FakeElement | null) => boolean;
  remove: () => void;
}

function createFakeElement(tag = 'div'): FakeElement {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id: '',
    textContent: '',
    clientWidth: 0,
    scrollWidth: 0,
    style: {},
    attributes,
    children: [],
    parent: null,
    shadowRoot: null,
    get className() {
      return [...classes].join(' ');
    },
    set className(value: string) {
      classes.clear();
      for (const token of value.split(/\s+/).filter(Boolean)) {
        classes.add(token);
      }
    },
    classList: {
      add: (...tokens: string[]) => {
        for (const t of tokens) classes.add(t);
      },
      remove: (...tokens: string[]) => {
        for (const t of tokens) classes.delete(t);
      },
      contains: (token: string) => classes.has(token),
    },
    setAttribute: (name: string, value: string) => {
      attributes.set(name, value);
    },
    getAttribute: (name: string) => attributes.get(name) ?? null,
    attachShadow: () => {
      const root = createFakeElement('#shadow-root');
      el.shadowRoot = root;
      return root;
    },
    appendChild: (child: FakeElement) => {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    append: (...nodes: FakeElement[]) => {
      for (const node of nodes) {
        node.parent = el;
        el.children.push(node);
      }
    },
    contains: (node: FakeElement | null) => {
      if (!node) return false;
      if (node === el) return true;
      return el.children.some((c) => c.contains(node));
    },
    remove: () => {
      if (!el.parent) return;
      const idx = el.parent.children.indexOf(el);
      if (idx >= 0) el.parent.children.splice(idx, 1);
      el.parent = null;
    },
  };
  return el;
}

interface ContentEnvOptions {
  hidden?: boolean;
  innerWidth?: number;
  innerHeight?: number;
  outerWidth?: number;
  outerHeight?: number;
  settings?: Partial<Settings>;
}

async function setupContentEnv(opts: ContentEnvOptions = {}) {
  vi.resetModules();
  vi.useFakeTimers();

  const settings: Settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: false,
    [STORAGE_KEYS.SETTINGS]: settings,
    [STORAGE_KEYS.PRESETS]: [],
  };

  const windowListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const documentElement = createFakeElement('html');
  documentElement.clientWidth = opts.innerWidth ?? 1280;
  documentElement.scrollWidth = opts.innerWidth ?? 1280;

  const doc = {
    hidden: opts.hidden ?? false,
    documentElement,
    createElement: (tag: string) => createFakeElement(tag),
    createElementNS: (_ns: string, tag: string) => createFakeElement(tag),
    getElementById: (id: string) => documentElement.children.find((c) => c.id === id) ?? null,
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = documentListeners.get(type) ?? [];
      list.push(handler);
      documentListeners.set(type, list);
    }),
  };

  const win: Record<string, unknown> = {
    innerWidth: opts.innerWidth ?? 1280,
    innerHeight: opts.innerHeight ?? 800,
    outerWidth: opts.outerWidth ?? 1296,
    outerHeight: opts.outerHeight ?? 888,
    devicePixelRatio: 1,
    screen: {
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
    },
    addEventListener: vi.fn((type: string, handler: (...args: unknown[]) => void) => {
      const list = windowListeners.get(type) ?? [];
      list.push(handler);
      windowListeners.set(type, list);
    }),
    setTimeout: vi.fn((fn: () => void, delay?: number) => globalThis.setTimeout(fn, delay) as unknown as number),
    clearTimeout: vi.fn((id: number) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>)),
  };
  win.top = win;

  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const requestAnimationFrameMock = vi.fn((cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  const cancelAnimationFrameMock = vi.fn((id: number) => {
    rafQueue.delete(id);
  });

  type MessageListener = (
    message: RuntimeMessage,
    sender: unknown,
    sendResponse: (response?: unknown) => void
  ) => boolean | void;
  let messageListener: MessageListener | null = null;

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    requestAnimationFrame?: unknown;
    cancelAnimationFrame?: unknown;
  };
  delete g.browser;
  g.window = win;
  g.document = doc;
  g.requestAnimationFrame = requestAnimationFrameMock;
  g.cancelAnimationFrame = cancelAnimationFrameMock;
  g.chrome = {
    storage: {
      local: {
        get: vi.fn().mockImplementation(async (keys?: string | string[]) => {
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) out[k] = localStore[k];
            return out;
          }
          if (typeof keys === 'string') return { [keys]: localStore[keys] };
          return { ...localStore };
        }),
        set: vi.fn(),
      },
      onChanged: {
        addListener: vi.fn(),
      },
    },
    runtime: {
      onMessage: {
        addListener: vi.fn((fn: MessageListener) => {
          messageListener = fn;
        }),
      },
      sendMessage: vi.fn(),
    },
  };

  await import('../src/content/index');
  // Allow initial refreshState() promise to resolve so isReady becomes true
  await Promise.resolve();
  await Promise.resolve();

  const getTooltipEl = (): FakeElement | null => {
    const host = doc.getElementById('framesize-tooltip-host');
    if (!host?.shadowRoot) return null;
    return host.shadowRoot.children.find((c) => c.tagName === 'DIV') ?? null;
  };

  const dispatchResize = (w: number, h: number) => {
    win.innerWidth = w;
    win.innerHeight = h;
    for (const fn of windowListeners.get('resize') ?? []) fn();
  };

  const setHidden = (hidden: boolean, fireVisibilityChange = true) => {
    doc.hidden = hidden;
    if (fireVisibilityChange) {
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    }
  };

  const flushAnimationFrames = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(performance.now());
    }
  };

  const sendRuntimeMessage = (message: RuntimeMessage) => {
    const sendResponse = vi.fn();
    messageListener?.(message, {}, sendResponse);
    return sendResponse;
  };

  return {
    win,
    doc,
    rafQueue,
    requestAnimationFrameMock,
    cancelAnimationFrameMock,
    getTooltipEl,
    dispatchResize,
    setHidden,
    flushAnimationFrames,
    sendRuntimeMessage,
  };
}

describe('content HUD visibility and animation frame lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      requestAnimationFrame?: unknown;
      cancelAnimationFrame?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.requestAnimationFrame;
    delete g.cancelAnimationFrame;
  });

  it('suppresses resize HUD in hidden tabs and updates cached dimensions to avoid spurious flash later', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // Returning to the tab with no further size change should not flash the HUD
    env.setHidden(false);
    env.dispatchResize(1024, 768);

    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    // A genuine resize while visible shows the HUD normally
    env.dispatchResize(1440, 900);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });

  it('cancels pending showRafId when hideTimer fires before the animation frame runs', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    const scheduledRafId = env.requestAnimationFrameMock.mock.results[0].value as number;
    expect(env.rafQueue.has(scheduledRafId)).toBe(true);

    // Simulate hideTimer expiring before rAF executes (e.g. background tab throttling)
    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(scheduledRafId);
    expect(env.rafQueue.size).toBe(0);

    // Flushing rAF afterwards must not leave .visible stuck on the tooltip
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels prior showRafId on rapid consecutive resizes on a visible tab', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1100, 800);
    const firstRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.dispatchResize(1000, 750);
    const secondRafId = env.requestAnimationFrameMock.mock.results[1].value as number;

    env.dispatchResize(900, 700);
    const thirdRafId = env.requestAnimationFrameMock.mock.results[2].value as number;

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledTimes(2);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(1, firstRafId);
    expect(env.cancelAnimationFrameMock).toHaveBeenNthCalledWith(2, secondRafId);
    expect([...env.rafQueue.keys()]).toEqual([thirdRafId]);

    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    vi.advanceTimersByTime(DEFAULT_SETTINGS.tooltipDuration);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('cancels pending frame, clears hideTimer, and removes .visible when tab hides mid-transition or mid-display', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    // Case 1: tab hides while rAF is still queued (mid-transition)
    env.dispatchResize(1024, 768);
    const pendingRafId = env.requestAnimationFrameMock.mock.results[0].value as number;

    env.setHidden(true);

    expect(env.cancelAnimationFrameMock).toHaveBeenCalledWith(pendingRafId);
    expect(env.rafQueue.size).toBe(0);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
    expect(env.win.clearTimeout).toHaveBeenCalled();

    // Case 2: tab becomes visible, displays HUD, then hides mid-display
    env.setHidden(false);
    env.dispatchResize(1366, 768);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);

    env.setHidden(true);
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('skips adding .visible if document.hidden becomes true before queued rAF callback executes', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });

    env.dispatchResize(1024, 768);
    // Flip document.hidden without firing visibilitychange to test the rAF guard directly
    env.setHidden(true, false);
    env.flushAnimationFrames();

    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(false);
  });

  it('gates SHOW_TOOLTIP_HINT on document.hidden while preserving visible-tab hints and QUERY_PAGE_METRICS', async () => {
    const env = await setupContentEnv({ hidden: true, innerWidth: 1280, innerHeight: 800 });

    const hiddenHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1296,
      windowHeight: 888,
    });
    expect(hiddenHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).not.toHaveBeenCalled();
    expect(env.getTooltipEl()).toBeNull();

    const metricsResp = env.sendRuntimeMessage({ type: 'QUERY_PAGE_METRICS' });
    expect(metricsResp).toHaveBeenCalledWith({
      innerWidth: 1280,
      innerHeight: 800,
      screen: {
        availLeft: 0,
        availTop: 0,
        availWidth: 1920,
        availHeight: 1040,
        systemDpr: 1,
      },
      horizontalOverflowPx: 0,
      overflowHighlightActive: false,
    });

    env.setHidden(false);
    const visibleHintResp = env.sendRuntimeMessage({
      type: 'SHOW_TOOLTIP_HINT',
      windowWidth: 1440,
      windowHeight: 900,
    });
    expect(visibleHintResp).toHaveBeenCalledWith({ ok: true });
    expect(env.requestAnimationFrameMock).toHaveBeenCalledTimes(1);
    env.flushAnimationFrames();
    expect(env.getTooltipEl()?.classList.contains('visible')).toBe(true);
  });

  it('registers pagehide cleanup listener without registering beforeunload', async () => {
    const env = await setupContentEnv({ hidden: false, innerWidth: 1280, innerHeight: 800 });
    const addListenerCalls = (env.win.addEventListener as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => call[0]
    );
    expect(addListenerCalls).toContain('pagehide');
    expect(addListenerCalls).not.toContain('beforeunload');
  });
});
