import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { Preset, Settings } from '../src/shared/types';

interface FakeElement {
  tagName: string;
  id: string;
  type: string;
  textContent: string;
  title: string;
  value: string;
  placeholder: string;
  checked: boolean;
  disabled: boolean;
  draggable: boolean;
  tabIndex: number;
  inert: boolean;
  className: string;
  dataset: Record<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  attributes: Record<string, string>;
  files: Array<{ text: () => Promise<string> }> | null;
  listeners: Record<string, Array<(ev: unknown) => unknown>>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: ReturnType<typeof vi.fn>;
  getAttribute: (name: string) => string | null;
  appendChild: (node: FakeElement) => FakeElement;
  append: (...nodes: FakeElement[]) => void;
  replaceChildren: (...nodes: FakeElement[]) => void;
  addEventListener: (event: string, cb: (ev: unknown) => unknown) => void;
  dispatch: (event: string, ev?: unknown) => Promise<void>;
  contains: (target: unknown) => boolean;
  focus: ReturnType<typeof vi.fn>;
  click: () => Promise<void>;
  querySelector: (selector: string) => FakeElement | null;
  querySelectorAll: (selector: string) => FakeElement[];
}

function createOptionsHarness(options: {
  presets: Preset[];
  settings?: Partial<Settings>;
  commands?: Array<{ name: string; description?: string; shortcut?: string }>;
}) {
  const docState: { activeElement: FakeElement | null; visibilityState: string } = {
    activeElement: null,
    visibilityState: 'visible',
  };
  const elements = new Map<string, FakeElement>();
  const windowListeners: Record<string, Array<(ev?: unknown) => unknown>> = {};
  const documentListeners: Record<string, Array<(ev?: unknown) => unknown>> = {};

  function createFakeElement(tag = 'div', id = ''): FakeElement {
    const classSet = new Set<string>();
    const syncClassSet = (raw: string) => {
      classSet.clear();
      for (const token of raw.split(/\s+/).filter(Boolean)) {
        classSet.add(token);
      }
    };
    const el: FakeElement = {
      tagName: tag.toUpperCase(),
      id,
      type: '',
      textContent: '',
      title: '',
      value: '',
      placeholder: '',
      checked: false,
      disabled: false,
      draggable: false,
      tabIndex: -1,
      inert: false,
      className: '',
      dataset: {},
      children: [],
      parent: null,
      attributes: {},
      files: null,
      listeners: {},
      classList: {
        add: (...cls: string[]) => {
          for (const c of cls) classSet.add(c);
        },
        remove: (...cls: string[]) => {
          for (const c of cls) classSet.delete(c);
        },
        toggle: (cls: string, force?: boolean) => {
          const next = force ?? !classSet.has(cls);
          if (next) classSet.add(cls);
          else classSet.delete(cls);
        },
        contains: (cls: string) => classSet.has(cls),
      },
      setAttribute: vi.fn((name: string, value: string) => {
        el.attributes[name] = value;
      }),
      getAttribute: (name: string) => el.attributes[name] ?? null,
      appendChild: (node: FakeElement) => {
        node.parent = el;
        el.children.push(node);
        return node;
      },
      append: (...nodes: FakeElement[]) => {
        for (const n of nodes) {
          n.parent = el;
          el.children.push(n);
        }
      },
      replaceChildren: (...nodes: FakeElement[]) => {
        // Mirror real browser behavior: removing the activeElement drops focus to null/body
        if (docState.activeElement && el.contains(docState.activeElement)) {
          docState.activeElement = null;
        }
        el.children = [];
        for (const n of nodes) {
          n.parent = el;
          el.children.push(n);
        }
      },
      addEventListener: (event: string, cb: (ev: unknown) => unknown) => {
        if (!el.listeners[event]) el.listeners[event] = [];
        el.listeners[event].push(cb);
      },
      dispatch: async (event: string, ev: unknown = {}) => {
        const handlers = el.listeners[event] ?? [];
        for (const h of handlers) {
          await h(ev);
        }
      },
      contains: (target: unknown): boolean => {
        if (target === el) return true;
        return el.children.some((c) => c.contains(target));
      },
      focus: vi.fn(() => {
        docState.activeElement = el;
      }),
      click: async () => {
        await el.dispatch('click', { target: el, preventDefault: vi.fn(), stopPropagation: vi.fn() });
      },
      querySelector: (selector: string) => findBySelector(el, selector)[0] ?? null,
      querySelectorAll: (selector: string) => findBySelector(el, selector),
    };

    Object.defineProperty(el, 'className', {
      get: () => Array.from(classSet).join(' '),
      set: (val: string) => {
        syncClassSet(val);
      },
      enumerable: true,
      configurable: true,
    });

    Object.defineProperty(el, 'textContent', {
      get: () => el._text ?? '',
      set: (val: string) => {
        el._text = val;
        if (val === '') {
          if (docState.activeElement && el.contains(docState.activeElement)) {
            docState.activeElement = null;
          }
          el.children = [];
        }
      },
      enumerable: true,
      configurable: true,
    });

    return el;
  }

  function matchesSelector(el: FakeElement, selector: string): boolean {
    if (selector.startsWith('#')) {
      return el.id === selector.slice(1);
    }
    if (selector.startsWith('button[data-action="')) {
      const action = selector.slice('button[data-action="'.length, -2);
      return el.tagName === 'BUTTON' && el.dataset.action === action;
    }
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
    }
    return false;
  }

  function findBySelector(root: FakeElement, selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of root.children) {
      if (matchesSelector(child, selector)) out.push(child);
      out.push(...findBySelector(child, selector));
    }
    return out;
  }

  const getEl = (id: string): FakeElement => {
    if (!elements.has(id)) {
      const el = createFakeElement('div', id);
      if (id === 'preset-modal') {
        el.classList.add('hidden');
      }
      elements.set(id, el);
    }
    return elements.get(id)!;
  };

  let currentCommands = options.commands ?? [
    { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
  ];
  const localSet = vi.fn().mockResolvedValue(undefined);
  const commandsGetAll = vi.fn(async () => currentCommands);

  const g = globalThis as unknown as {
    chrome?: unknown;
    browser?: unknown;
    window?: unknown;
    document?: unknown;
    HTMLElement?: unknown;
  };
  delete g.browser;
  g.HTMLElement = class FakeHTMLElement {};
  g.chrome = {
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({
          [STORAGE_KEYS.SYNC_PREF]: false,
          [STORAGE_KEYS.PRESETS]: options.presets,
          [STORAGE_KEYS.SETTINGS]: {
            ...DEFAULT_SETTINGS,
            syncEnabled: false,
            language: 'en',
            ...options.settings,
          },
        }),
        set: localSet,
      },
    },
    commands: {
      getAll: commandsGetAll,
    },
    runtime: {
      getManifest: () => ({ version: '2.1.0' }),
    },
    tabs: {
      create: vi.fn(),
    },
  };

  g.window = {
    location: { hash: '' },
    confirm: vi.fn(() => true),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: (event: string, cb: (ev?: unknown) => unknown) => {
      if (!windowListeners[event]) windowListeners[event] = [];
      windowListeners[event].push(cb);
    },
  };

  g.document = {
    documentElement: { lang: '' },
    get activeElement() {
      return docState.activeElement;
    },
    set activeElement(v: FakeElement | null) {
      docState.activeElement = v;
    },
    get visibilityState() {
      return docState.visibilityState;
    },
    set visibilityState(v: string) {
      docState.visibilityState = v;
    },
    getElementById: vi.fn(() => null),
    createElement: vi.fn((tag: string) => createFakeElement(tag)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
    addEventListener: (event: string, cb: (ev?: unknown) => unknown) => {
      if (!documentListeners[event]) documentListeners[event] = [];
      documentListeners[event].push(cb);
    },
    querySelector: vi.fn((selector: string) => {
      if (selector === 'input[name="import-mode"]:checked') {
        return { value: 'replace' };
      }
      return null;
    }),
    querySelectorAll: vi.fn((selector: string) => {
      if (selector === '.preset-row') {
        return getEl('preset-table').children;
      }
      return [];
    }),
  };

  return {
    getEl,
    docState,
    localSet,
    commandsGetAll,
    setCommands(next: Array<{ name: string; description?: string; shortcut?: string }>) {
      currentCommands = next;
    },
    async triggerWindowEvent(event: string) {
      for (const cb of windowListeners[event] ?? []) {
        await cb();
      }
    },
    async triggerDocumentEvent(event: string) {
      for (const cb of documentListeners[event] ?? []) {
        await cb();
      }
    },
    enableGetElementById() {
      (g.document as { getElementById: ReturnType<typeof vi.fn> }).getElementById.mockImplementation(
        (id: string) => getEl(id)
      );
    },
  };
}

// Type augmentation for FakeElement internal _text backing store
declare module '../src/shared/types' {}
interface FakeElement {
  _text?: string;
}

describe('options page shortcut conflict UX', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      window?: unknown;
      document?: unknown;
      HTMLElement?: unknown;
    };
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.HTMLElement;
  });

  it('retains modal focus on #btn-save-modal when clicking #btn-reassign-shortcut and clears conflicting preset on save', async () => {
    const harness = createOptionsHarness({
      presets: [
        {
          id: 'p1',
          title: 'Mobile',
          width: 375,
          height: 667,
          target: 'viewport',
          icon: 'mobile',
          alignment: 'center',
          shortcut: 'Alt+1',
        },
        {
          id: 'p2',
          title: 'Tablet',
          width: 768,
          height: 1024,
          target: 'viewport',
          icon: 'tablet',
          alignment: 'center',
          shortcut: 'Alt+1',
        },
      ],
    });

    vi.resetModules();
    const { init } = await import('../src/options/index');
    harness.enableGetElementById();
    await init();

    const rows = harness.getEl('preset-table').children;
    expect(rows).toHaveLength(2);

    // Accessibility check: span.kbd should NOT receive aria-label; conflicting row & edit btn get aria-describedby
    const kbd2 = rows[1].querySelector('.kbd');
    expect(kbd2?.classList.contains('kbd-conflict')).toBe(true);
    expect(kbd2?.setAttribute).not.toHaveBeenCalledWith('aria-label', expect.anything());
    expect(rows[1].setAttribute).toHaveBeenCalledWith('aria-describedby', 'options-shortcut-desc-1');
    const editBtn2 = rows[1].querySelector('button[data-action="edit"]');
    expect(editBtn2?.setAttribute).toHaveBeenCalledWith('aria-describedby', 'options-shortcut-desc-1');

    // Editing the earlier (active) duplicate preset distinguishes active-shadows-other copy
    const editBtn1 = rows[0].querySelector('button[data-action="edit"]');
    await editBtn1?.click();
    const statusEl = harness.getEl('f-shortcut-status');
    expect(statusEl.children[0]?.textContent).toContain('stays active and shadows "Tablet"');
    await harness.getEl('btn-cancel-modal').click();

    // Editing the later (shadowed) duplicate preset shows shadowed copy
    await editBtn2?.click();
    expect(statusEl.children[0]?.textContent).toContain('earlier in the list');
    const reassignBtn = statusEl.querySelector('#btn-reassign-shortcut');
    expect(reassignBtn).not.toBeNull();

    // Focus the reassign button before clicking (simulating keyboard/mouse activation)
    reassignBtn!.focus();
    expect(harness.docState.activeElement).toBe(reassignBtn);

    await reassignBtn!.click();

    // Focus must NOT drop to null/body; it must move to #btn-save-modal inside the modal
    expect(harness.docState.activeElement).toBe(harness.getEl('btn-save-modal'));
    expect(statusEl.classList.contains('is-info')).toBe(true);
    expect(statusEl.children[0]?.textContent).toContain('Saving will remove Alt+1 from "Mobile"');

    // Submit the form to persist reassignment
    await harness.getEl('preset-form').dispatch('submit', { preventDefault: vi.fn() });

    const lastSavedPayload = harness.localSet.mock.calls.at(-1)?.[0] as Record<string, Preset[]>;
    const savedPresets = lastSavedPayload[STORAGE_KEYS.PRESETS];
    expect(savedPresets.find((p) => p.id === 'p1')?.shortcut).toBeUndefined();
    expect(savedPresets.find((p) => p.id === 'p2')?.shortcut).toBe('Alt+1');
  });

  it('shows import conflict toast when imported JSON has duplicate or browser-command conflicts without deleting shortcuts', async () => {
    const harness = createOptionsHarness({
      presets: [],
    });

    vi.resetModules();
    const { init } = await import('../src/options/index');
    harness.enableGetElementById();
    await init();

    const fileInput = harness.getEl('file-import');
    fileInput.files = [
      {
        text: async () =>
          JSON.stringify({
            version: 2,
            presets: [
              { id: 'a', title: 'First', width: 375, height: 667, target: 'viewport', icon: 'mobile', alignment: 'center', shortcut: 'Alt+1' },
              { id: 'b', title: 'Second', width: 768, height: 1024, target: 'viewport', icon: 'tablet', alignment: 'center', shortcut: 'Alt+1' },
              { id: 'c', title: 'Rotate', width: 1280, height: 720, target: 'viewport', icon: 'laptop', alignment: 'center', shortcut: 'Alt+Shift+R' },
            ],
          }),
      },
    ];

    await fileInput.dispatch('change');

    expect(harness.getEl('toast').textContent).toContain('2 shortcut conflict(s) detected');
    const savedPresets = (harness.localSet.mock.calls.at(-1)?.[0] as Record<string, Preset[]>)[
      STORAGE_KEYS.PRESETS
    ];
    // All shortcuts are preserved (never auto-deleted on import)
    expect(savedPresets.map((p) => p.shortcut)).toEqual(['Alt+1', 'Alt+1', 'Alt+Shift+R']);
  });

  it('refreshes browser command conflict badges on window focus and document visibilitychange', async () => {
    const harness = createOptionsHarness({
      presets: [
        {
          id: 'p1',
          title: 'Rotate Preset',
          width: 1280,
          height: 720,
          target: 'viewport',
          icon: 'laptop',
          alignment: 'center',
          shortcut: 'Alt+Shift+R',
        },
      ],
      commands: [
        { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
      ],
    });

    vi.resetModules();
    const { init } = await import('../src/options/index');
    harness.enableGetElementById();
    await init();

    // Initially conflicts with browser command Alt+Shift+R
    expect(
      harness.getEl('preset-table').children[0].querySelector('.kbd')?.classList.contains('kbd-conflict')
    ).toBe(true);

    // User changes global shortcut in browser settings and focuses Options tab again
    harness.setCommands([
      { name: 'rotate-window', description: 'Rotate window', shortcut: 'Ctrl+Shift+R' },
    ]);
    await harness.triggerWindowEvent('focus');
    await Promise.resolve();
    await Promise.resolve();

    expect(
      harness.getEl('preset-table').children[0].querySelector('.kbd')?.classList.contains('kbd-conflict')
    ).toBe(false);

    // User binds Alt+Shift+R again and switches back via visibilitychange
    harness.setCommands([
      { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
    ]);
    harness.docState.visibilityState = 'visible';
    await harness.triggerDocumentEvent('visibilitychange');
    await Promise.resolve();
    await Promise.resolve();

    expect(
      harness.getEl('preset-table').children[0].querySelector('.kbd')?.classList.contains('kbd-conflict')
    ).toBe(true);
  });
});
