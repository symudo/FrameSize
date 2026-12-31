import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { Preset, Settings } from '../src/shared/types';

type StorageChangeMap = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type OnChangedListener = (changes: StorageChangeMap, areaName: string) => void;

type FakeEl = {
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
  dispatchEvent: (type: string, ev?: Record<string, unknown>) => Promise<void>;
  appendChild: ReturnType<typeof vi.fn>;
  append: ReturnType<typeof vi.fn>;
  replaceChildren: ReturnType<typeof vi.fn>;
  querySelector: ReturnType<typeof vi.fn>;
  querySelectorAll: ReturnType<typeof vi.fn>;
  setAttribute: ReturnType<typeof vi.fn>;
  getAttribute: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  click: ReturnType<typeof vi.fn>;
  children: FakeEl[];
};

function createFakeElement(tag = 'div', id = ''): FakeEl {
  const classes = new Set<string>();
  const children: FakeEl[] = [];
  const listeners = new Map<string, Array<(ev?: Record<string, unknown>) => unknown>>();
  const attrs = new Map<string, string>();

  const el: FakeEl = {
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
    dispatchEvent: async (type: string, ev?: Record<string, unknown>) => {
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
    appendChild: vi.fn((child: FakeEl) => {
      children.push(child);
      return child;
    }),
    append: vi.fn((...nodes: FakeEl[]) => {
      children.push(...nodes);
    }),
    replaceChildren: vi.fn((...nodes: FakeEl[]) => {
      children.length = 0;
      children.push(...nodes);
    }),
    querySelector: vi.fn((selector: string): FakeEl | null => {
      const all = findMatching(el, selector);
      return all[0] ?? null;
    }),
    querySelectorAll: vi.fn((selector: string): FakeEl[] => findMatching(el, selector)),
    setAttribute: vi.fn((k: string, v: string) => {
      attrs.set(k, v);
    }),
    getAttribute: vi.fn((k: string) => attrs.get(k) ?? null),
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

function matchesSelector(el: FakeEl, selector: string): boolean {
  const actionMatch = selector.match(/^button\[data-action="([^"]+)"\]$/);
  if (actionMatch) {
    return el.tagName === 'BUTTON' && el.dataset.action === actionMatch[1];
  }
  if (selector === '.drag-over') {
    return el.classList.contains('drag-over');
  }
  if (selector === '.preset-row') {
    return el.className.split(/\s+/).includes('preset-row');
  }
  const iconMatch = selector.match(/^\.icon-opt\[data-icon="([^"]+)"\]$/);
  if (iconMatch) {
    return el.dataset.icon === iconMatch[1];
  }
  return false;
}

function findMatching(root: FakeEl, selector: string): FakeEl[] {
  const result: FakeEl[] = [];
  const walk = (node: FakeEl) => {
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

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function setupOptionsHarness(options?: {
  initialPresets?: Preset[];
  initialSettings?: Partial<Settings>;
  importMode?: 'merge' | 'replace';
}) {
  const elements = new Map<string, FakeEl>();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const el = createFakeElement('div', id);
      if (id === 'preset-modal') {
        el.classList.add('hidden');
      }
      elements.set(id, el);
    }
    return elements.get(id)!;
  };

  const posCells = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((pos) => {
    const btn = createFakeElement('button');
    btn.className = 'pos-cell';
    btn.dataset.pos = pos;
    return btn;
  });

  let importMode = options?.importMode ?? 'merge';

  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: options?.initialSettings?.syncEnabled ?? false,
    [STORAGE_KEYS.PRESETS]: structuredClone(
      options?.initialPresets ?? [
        { id: 'p1', title: 'Desktop', width: 1440, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' },
        { id: 'p2', title: 'Mobile', width: 390, height: 844, target: 'viewport', icon: 'mobile', alignment: 'center' },
      ]
    ),
    [STORAGE_KEYS.SETTINGS]: structuredClone({
      ...DEFAULT_SETTINGS,
      language: 'en' as const,
      syncEnabled: false,
      ...options?.initialSettings,
    }),
  };
  const syncStore: Record<string, unknown> = {};
  const listeners = new Set<OnChangedListener>();
  let failLocalSet = false;

  const cloneVal = <T>(val: T): T => (val === undefined ? val : structuredClone(val));

  const readStore = (store: Record<string, unknown>, keys?: string | string[] | null) => {
    if (!keys) return cloneVal(store);
    const out: Record<string, unknown> = {};
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      if (k in store) out[k] = cloneVal(store[k]);
    }
    return out;
  };

  const emitChanges = (changes: StorageChangeMap, areaName: string) => {
    for (const listener of listeners) {
      listener(changes, areaName);
    }
  };

  const localSet = vi.fn(async (items: Record<string, unknown>) => {
    if (failLocalSet) {
      throw new Error('QUOTA_BYTES local storage write failed');
    }
    const changes: StorageChangeMap = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = cloneVal(localStore[k]);
      localStore[k] = cloneVal(v);
      changes[k] = { oldValue, newValue: cloneVal(v) };
    }
    emitChanges(changes, 'local');
  });

  const syncSet = vi.fn(async (items: Record<string, unknown>) => {
    const changes: StorageChangeMap = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = cloneVal(syncStore[k]);
      syncStore[k] = cloneVal(v);
      changes[k] = { oldValue, newValue: cloneVal(v) };
    }
    emitChanges(changes, 'sync');
  });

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
    runtime: {
      getManifest: () => ({ version: '2.1.0' }),
    },
    tabs: {
      create: vi.fn(),
    },
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | null) => readStore(localStore, keys)),
        set: localSet,
      },
      sync: {
        get: vi.fn(async (keys?: string | string[] | null) => readStore(syncStore, keys)),
        set: syncSet,
      },
      onChanged: {
        addListener: (fn: OnChangedListener) => listeners.add(fn),
        removeListener: (fn: OnChangedListener) => listeners.delete(fn),
      },
    },
  };

  g.window = {
    location: { hash: '' },
    addEventListener: vi.fn(),
    confirm: vi.fn(() => true),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  const docObj = {
    documentElement: { lang: '' },
    getElementById: vi.fn((_id: string) => null as FakeEl | null),
    createElement: vi.fn((tag: string) => createFakeElement(tag)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
    addEventListener: vi.fn(),
    querySelector: vi.fn((selector: string) => {
      if (selector === 'input[name="import-mode"]:checked') {
        return { value: importMode };
      }
      if (selector === '.layout') {
        return getEl('layout');
      }
      return null;
    }),
    querySelectorAll: vi.fn((selector: string) => {
      if (selector === '.pos-cell') return posCells;
      if (selector === '.preset-row') return getEl('preset-table').children;
      return [];
    }),
    activeElement: null,
  };
  g.document = docObj;

  vi.resetModules();
  const optionsMod = await import('../src/options/index');

  docObj.getElementById.mockImplementation((id: string) => getEl(id));
  await optionsMod.init();

  return {
    getEl,
    localStore,
    syncStore,
    localSet,
    syncSet,
    setFailLocalSet: (val: boolean) => {
      failLocalSet = val;
    },
    setImportMode: (mode: 'merge' | 'replace') => {
      importMode = mode;
    },
    emitExternalLocalChange: (items: Record<string, unknown>) => {
      const changes: StorageChangeMap = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = cloneVal(localStore[k]);
        localStore[k] = cloneVal(v);
        changes[k] = { oldValue, newValue: cloneVal(v) };
      }
      emitChanges(changes, 'local');
    },
    getRenderedPresetIds: () => getEl('preset-table').children.map((row) => row.dataset.id),
  };
}

describe('options live sync, conflict preservation, and error rollback', () => {
  afterEach(() => {
    vi.resetModules();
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

  it('refreshes open Settings preset table and controls immediately on external storage.onChanged', async () => {
    const h = await setupOptionsHarness();
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2']);
    expect(h.getEl('opt-close-popup').checked).toBe(false);

    const popupPreset: Preset = {
      id: 'popup-1',
      title: '1024 × 768',
      width: 1024,
      height: 768,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.emitExternalLocalChange({
      [STORAGE_KEYS.PRESETS]: [...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]), popupPreset],
      [STORAGE_KEYS.SETTINGS]: {
        ...(h.localStore[STORAGE_KEYS.SETTINGS] as Settings),
        closePopupOnResize: true,
      },
    });
    await flushAsync();

    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'popup-1']);
    expect(h.getEl('opt-close-popup').checked).toBe(true);
  });

  it('preserves open modal inputs during background storage updates and merges modal submit onto latest presets', async () => {
    const h = await setupOptionsHarness();

    // Open Edit modal for p1 and type unsaved changes
    const editBtn = h.getEl('preset-table').children[0].querySelector('button[data-action="edit"]')!;
    await editBtn.dispatchEvent('click');
    h.getEl('f-title').value = 'Unsaved Custom Title';
    h.getEl('f-width').value = '1600';
    h.getEl('f-height').value = '900';
    h.getEl('f-target').value = 'window';
    h.getEl('f-alignment').value = 'top-left';

    // Simulate external sync update adding a preset and even changing language
    const syncedPreset: Preset = {
      id: 'synced-1',
      title: 'Synced Tablet',
      width: 820,
      height: 1180,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.emitExternalLocalChange({
      [STORAGE_KEYS.PRESETS]: [...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]), syncedPreset],
      [STORAGE_KEYS.SETTINGS]: {
        ...(h.localStore[STORAGE_KEYS.SETTINGS] as Settings),
        language: 'zh',
      },
    });
    await flushAsync();

    // Background table updated, modal inputs untouched
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'synced-1']);
    expect(h.getEl('f-title').value).toBe('Unsaved Custom Title');
    expect(h.getEl('f-width').value).toBe('1600');
    expect(h.getEl('f-target').value).toBe('window');
    expect(h.getEl('f-alignment').value).toBe('top-left');

    // Submit modal: edited p1 is saved and synced-1 is preserved
    await h.getEl('preset-form').dispatchEvent('submit');
    await flushAsync();

    const stored = h.localStore[STORAGE_KEYS.PRESETS] as Preset[];
    expect(stored.map((p) => p.id)).toEqual(['p1', 'p2', 'synced-1']);
    expect(stored[0].title).toBe('Unsaved Custom Title');
    expect(stored[0].target).toBe('window');
  });

  it('defers live reload during active drag-and-drop and flushes on dragend', async () => {
    const h = await setupOptionsHarness();
    const firstRow = h.getEl('preset-table').children[0];

    await firstRow.dispatchEvent('dragstart');

    const popupPreset: Preset = {
      id: 'popup-drag',
      title: 'During Drag',
      width: 800,
      height: 600,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.emitExternalLocalChange({
      [STORAGE_KEYS.PRESETS]: [...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]), popupPreset],
    });
    await flushAsync();

    // Table not torn down while dragging
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2']);

    // Once drag ends, deferred reload applies
    await firstRow.dispatchEvent('dragend');
    await flushAsync();

    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'popup-drag']);
  });

  it('preserves popup-saved preset across Settings reorder, delete, merge import, and enableCloudSync even before onChanged runs', async () => {
    const h = await setupOptionsHarness();
    const popupPreset: Preset = {
      id: 'popup-concurrent',
      title: 'Popup Saved',
      width: 1111,
      height: 777,
      target: 'viewport',
      icon: 'laptop',
      alignment: 'center',
    };

    // Mutate storage directly WITHOUT firing onChanged (simulating stale Settings module state)
    h.localStore[STORAGE_KEYS.PRESETS] = [
      ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
      popupPreset,
    ];

    // 1. Reorder p2 up (above p1)
    const moveUpBtn = h.getEl('preset-table').children[1].querySelector('button[data-action="move-up"]')!;
    await moveUpBtn.dispatchEvent('click');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'p2',
      'p1',
      'popup-concurrent',
    ]);

    // 2. Delete p1 while another popup preset is added directly to storage
    const popupPreset2: Preset = {
      id: 'popup-concurrent-2',
      title: 'Popup Saved 2',
      width: 1200,
      height: 800,
      target: 'viewport',
      icon: 'laptop',
      alignment: 'center',
    };
    h.localStore[STORAGE_KEYS.PRESETS] = [
      ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
      popupPreset2,
    ];
    const deleteP1Btn = h.getEl('preset-table').children[1].querySelector('button[data-action="delete"]')!;
    await deleteP1Btn.dispatchEvent('click');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'p2',
      'popup-concurrent',
      'popup-concurrent-2',
    ]);

    // 3. Merge import preserves another concurrent popup preset
    const popupPreset3: Preset = {
      id: 'popup-concurrent-3',
      title: 'Popup Saved 3',
      width: 960,
      height: 640,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.localStore[STORAGE_KEYS.PRESETS] = [
      ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
      popupPreset3,
    ];
    h.setImportMode('merge');
    const fileInput = h.getEl('file-import');
    fileInput.files = [
      {
        text: async () =>
          JSON.stringify({
            presets: [{ id: 'imported-1', title: 'Imported', width: 1366, height: 768, target: 'viewport', icon: 'laptop', alignment: 'center' }],
          }),
      },
    ];
    await fileInput.dispatchEvent('change');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'p2',
      'popup-concurrent',
      'popup-concurrent-2',
      'popup-concurrent-3',
      'imported-1',
    ]);

    // 4. Enable cloud sync preserves another concurrent popup preset
    const popupPreset4: Preset = {
      id: 'popup-concurrent-4',
      title: 'Popup Saved 4',
      width: 640,
      height: 480,
      target: 'window',
      icon: 'mobile',
      alignment: 'center',
    };
    h.localStore[STORAGE_KEYS.PRESETS] = [
      ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
      popupPreset4,
    ];
    const syncToggle = h.getEl('opt-sync-enabled');
    syncToggle.checked = true;
    await syncToggle.dispatchEvent('change');
    await flushAsync();

    expect((h.syncStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toContain(
      'popup-concurrent-4'
    );
    expect(h.getRenderedPresetIds()).toContain('popup-concurrent-4');
  });

  it('rolls back UI state and shows localized error toast when local.set rejects in Settings', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = await setupOptionsHarness();
    const t = createTranslator('en');
    h.setFailLocalSet(true);

    // 1. Failing settings toggle reverts checkbox and shows error toast
    const closePopupToggle = h.getEl('opt-close-popup');
    expect(closePopupToggle.checked).toBe(false);
    closePopupToggle.checked = true;
    await closePopupToggle.dispatchEvent('change');
    await flushAsync();

    expect(closePopupToggle.checked).toBe(false);
    expect(h.getEl('toast').textContent).toBe(t('saveFailedNotice'));

    // 2. Failing delete reverts preset list and shows error toast
    const deleteBtn = h.getEl('preset-table').children[0].querySelector('button[data-action="delete"]')!;
    await deleteBtn.dispatchEvent('click');
    await flushAsync();

    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2']);
    expect(h.getEl('toast').textContent).toBe(t('saveFailedNotice'));

    // 3. Failing enableCloudSync reverts toggle and shows error toast
    const syncToggle = h.getEl('opt-sync-enabled');
    syncToggle.checked = true;
    await syncToggle.dispatchEvent('change');
    await flushAsync();

    expect(syncToggle.checked).toBe(false);
    expect(h.getEl('toast').textContent).toBe(t('saveFailedNotice'));
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
