import { vi } from 'vitest';

export type FakeElement = {
  tagName: string;
  id: string;
  type?: string;
  textContent: string;
  title: string;
  value: string;
  checked: boolean;
  placeholder: string;
  disabled: boolean;
  draggable: boolean;
  tabIndex: number;
  inert?: boolean;
  className: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  files?: Array<{ text: () => Promise<string> }>;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, force?: boolean) => void;
    contains: (c: string) => boolean;
  };
  addEventListener: ReturnType<typeof vi.fn>;
  dispatchEvent: (typeOrEvent: string | Event, ev?: Record<string, unknown>) => Promise<void>;
  appendChild: ReturnType<typeof vi.fn>;
  append: ReturnType<typeof vi.fn>;
  replaceChildren: ReturnType<typeof vi.fn>;
  querySelector: ReturnType<typeof vi.fn>;
  querySelectorAll: ReturnType<typeof vi.fn>;
  setAttribute: ReturnType<typeof vi.fn>;
  getAttribute: ReturnType<typeof vi.fn>;
  removeAttribute: ReturnType<typeof vi.fn>;
  contains: ReturnType<typeof vi.fn>;
  scrollIntoView: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  click: ReturnType<typeof vi.fn>;
  children: FakeElement[];
};

function matchesSelector(el: FakeElement, selector: string): boolean {
  const actionMatch = selector.match(/^button\[data-action="([^"]+)"\]$/);
  if (actionMatch) {
    return el.tagName === 'BUTTON' && el.dataset.action === actionMatch[1];
  }
  const singleClassMatch = selector.match(/^\.([A-Za-z0-9_-]+)$/);
  if (singleClassMatch) {
    const cls = singleClassMatch[1];
    return el.classList.contains(cls) || el.className.split(/\s+/).includes(cls);
  }
  const iconMatch = selector.match(/^\.icon-opt\[data-icon="([^"]+)"\]$/);
  if (iconMatch) {
    return el.dataset.icon === iconMatch[1];
  }
  return false;
}

function findMatching(root: FakeElement, selector: string): FakeElement[] {
  const result: FakeElement[] = [];
  const walk = (node: FakeElement) => {
    for (const child of node.children) {
      if (matchesSelector(child, selector)) {
        result.push(child);
      }
      walk(child);
    }
  };
  walk(root);
  return result;
}

export function createFakeElement(tag = 'div', id = ''): FakeElement {
  const classes = new Set<string>();
  const children: FakeElement[] = [];
  const listeners = new Map<string, Array<(ev?: Record<string, unknown>) => unknown>>();
  const attrs = new Map<string, string>();

  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    title: '',
    value: '',
    checked: false,
    placeholder: '',
    disabled: false,
    draggable: false,
    tabIndex: 0,
    className: '',
    style: {},
    dataset: {},
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c: string) => classes.has(c),
    },
    addEventListener: vi.fn((type: string, fn: (ev?: Record<string, unknown>) => unknown) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }),
    dispatchEvent: async (typeOrEvent: string | Event, ev?: Record<string, unknown>) => {
      const type = typeof typeOrEvent === 'string' ? typeOrEvent : typeOrEvent.type;
      const eventObj = {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        target: el,
        ...ev,
      };
      const list = listeners.get(type) ?? [];
      for (const fn of list) {
        await fn(eventObj);
      }
    },
    appendChild: vi.fn((child: FakeElement) => {
      children.push(child);
      return child;
    }),
    append: vi.fn((...nodes: FakeElement[]) => {
      children.push(...nodes);
    }),
    replaceChildren: vi.fn((...nodes: FakeElement[]) => {
      children.length = 0;
      children.push(...nodes);
    }),
    querySelector: vi.fn((selector: string): FakeElement | null => findMatching(el, selector)[0] ?? null),
    querySelectorAll: vi.fn((selector: string): FakeElement[] => findMatching(el, selector)),
    setAttribute: vi.fn((k: string, v: string) => {
      attrs.set(k, v);
    }),
    getAttribute: vi.fn((k: string) => attrs.get(k) ?? null),
    removeAttribute: vi.fn((k: string) => {
      attrs.delete(k);
    }),
    contains: vi.fn(() => false),
    scrollIntoView: vi.fn(),
    focus: vi.fn(),
    click: vi.fn(),
    children,
  };

  let textVal = '';
  Object.defineProperty(el, 'textContent', {
    get: () => textVal,
    set: (v: string) => {
      textVal = v;
      if (v === '') {
        children.length = 0;
      }
    },
    enumerable: true,
    configurable: true,
  });

  return el;
}
