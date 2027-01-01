import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOverflowHighlighter,
  measureHorizontalOverflowPx,
  OVERFLOW_ATTR,
  OVERFLOW_STYLE_ID,
  TOOLTIP_HOST_ID,
} from '../src/content/overflow';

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
  bodyChildren?: FakeNode[];
}) {
  const head = new FakeNode({ tagName: 'HEAD' });
  const body = new FakeNode({ tagName: 'BODY', children: params.bodyChildren ?? [] });
  const docEl = {
    clientWidth: params.clientWidth ?? 1000,
    scrollWidth: params.scrollWidth ?? 1200,
    scrollLeft: params.scrollX ?? 0,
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
});
