import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/defaults';
import { createTranslator } from '../src/shared/i18n';
import { STORAGE_KEYS } from '../src/shared/storage';
import type { Preset, Settings } from '../src/shared/types';
import { createFakeElement, type FakeElement } from './helpers/fakeDom';

type StorageChangeMap = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type OnChangedListener = (changes: StorageChangeMap, areaName: string) => void;

const BASE_PRESETS: Preset[] = [
  { id: 'p1', title: 'Desktop', width: 1440, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' },
  { id: 'p2', title: 'Mobile', width: 390, height: 844, target: 'viewport', icon: 'mobile', alignment: 'center' },
];

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function setupOptionsHarness(options?: {
  initialPresets?: Preset[];
  initialSettings?: Partial<Settings>;
  importMode?: 'merge' | 'replace';
}) {
  const elements = new Map<string, FakeElement>();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const el = createFakeElement('div', id);
      if (id === 'preset-modal') el.classList.add('hidden');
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
  const syncEnabled = options?.initialSettings?.syncEnabled ?? true;
  const initPresets = structuredClone(options?.initialPresets ?? BASE_PRESETS);
  const initSettings: Settings = structuredClone({
    ...DEFAULT_SETTINGS,
    language: 'en' as const,
    ...options?.initialSettings,
    syncEnabled,
  });

  const localStore: Record<string, unknown> = {
    [STORAGE_KEYS.SYNC_PREF]: syncEnabled,
    [STORAGE_KEYS.PRESETS]: structuredClone(initPresets),
    [STORAGE_KEYS.SETTINGS]: structuredClone(initSettings),
  };
  const syncStore: Record<string, unknown> = syncEnabled
    ? {
        [STORAGE_KEYS.PRESETS]: structuredClone(initPresets),
        [STORAGE_KEYS.SETTINGS]: structuredClone(initSettings),
      }
    : {};

  const listeners = new Set<OnChangedListener>();
  let failLocalSet = false;
  const cloneVal = <T>(val: T): T => (val === undefined ? val : structuredClone(val));

  const readStore = (store: Record<string, unknown>, keys?: string | string[] | null) => {
    if (!keys) return cloneVal(store);
    const out: Record<string, unknown> = {};
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      if (k in store) out[k] = cloneVal(store[k]);
    }
    return out;
  };

  const emitChanges = (changes: StorageChangeMap, areaName: string) => {
    for (const listener of listeners) listener(changes, areaName);
  };

  const writeArea = (
    store: Record<string, unknown>,
    areaName: 'local' | 'sync',
    items: Record<string, unknown>,
    asyncEmit = false
  ) => {
    const changes: StorageChangeMap = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = cloneVal(store[k]);
      store[k] = cloneVal(v);
      changes[k] = { oldValue, newValue: cloneVal(v) };
    }
    if (asyncEmit) {
      setTimeout(() => emitChanges(changes, areaName), 0);
    } else {
      emitChanges(changes, areaName);
    }
  };

  let syncSetBlocker: Promise<void> | null = null;
  const localGet = vi.fn(async (keys?: string | string[] | null) => readStore(localStore, keys));
  const syncGet = vi.fn(async (keys?: string | string[] | null) => readStore(syncStore, keys));
  const localSet = vi.fn(async (items: Record<string, unknown>) => {
    if (failLocalSet) throw new Error('QUOTA_BYTES local storage write failed');
    writeArea(localStore, 'local', items, true);
  });
  const syncSet = vi.fn(async (items: Record<string, unknown>) => {
    if (syncSetBlocker) await syncSetBlocker;
    writeArea(syncStore, 'sync', items, true);
  });

  const g = globalThis as Record<string, unknown>;
  delete g.browser;
  g.HTMLElement = class FakeHTMLElement {};
  g.chrome = {
    runtime: { getManifest: () => ({ version: '2.1.0' }) },
    tabs: { create: vi.fn() },
    storage: {
      local: { get: localGet, set: localSet },
      sync: { get: syncGet, set: syncSet },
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
    getElementById: vi.fn((_id: string) => null as FakeElement | null),
    createElement: vi.fn((tag: string) => createFakeElement(tag)),
    createElementNS: vi.fn((_ns: string, tag: string) => createFakeElement(tag)),
    addEventListener: vi.fn(),
    querySelector: vi.fn((selector: string) => {
      if (selector === 'input[name="import-mode"]:checked') return { value: importMode };
      if (selector === '.layout') return getEl('layout');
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
    localGet,
    syncGet,
    localSet,
    syncSet,
    setFailLocalSet: (val: boolean) => {
      failLocalSet = val;
    },
    setSyncSetBlocker: (blocker: Promise<void> | null) => {
      syncSetBlocker = blocker;
    },
    setImportMode: (mode: 'merge' | 'replace') => {
      importMode = mode;
    },
    emitExternalChange: (areaName: 'local' | 'sync' | 'session', items: Record<string, unknown>) => {
      if (areaName === 'session') {
        const changes: StorageChangeMap = {};
        for (const [k, v] of Object.entries(items)) changes[k] = { newValue: cloneVal(v) };
        emitChanges(changes, 'session');
        return;
      }
      writeArea(areaName === 'local' ? localStore : syncStore, areaName, items);
    },
    getRenderedPresetIds: () => getEl('preset-table').children.map((row) => row.dataset.id),
  };
}

describe('options live sync, conflict preservation, and error handling', () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    const g = globalThis as Record<string, unknown>;
    delete g.chrome;
    delete g.browser;
    delete g.window;
    delete g.document;
    delete g.HTMLElement;
  });

  it('under default syncEnabled: true, avoids stale self-reload flicker on language change and avoids redundant reload after movePresetTo', async () => {
    const h = await setupOptionsHarness();
    h.localGet.mockClear();
    h.syncGet.mockClear();

    // Own language change writes local.set then sync.set; should not bounce back to 'en' or fire extra loadAppData
    const langSelect = h.getEl('opt-language');
    langSelect.value = 'zh';
    await langSelect.dispatchEvent('change');
    await flushAsync();

    expect(langSelect.value).toBe('zh');
    expect((h.syncStore[STORAGE_KEYS.SETTINGS] as Settings).language).toBe('zh');
    // mutateSettings reads only settings (1 localGet + 1 syncGet), with zero self-triggered reloadFromStorage
    expect(h.localGet).toHaveBeenCalledTimes(1);
    expect(h.syncGet).toHaveBeenCalledTimes(1);

    h.localGet.mockClear();
    h.syncGet.mockClear();

    // movePresetTo should not record its own write as pendingStorageReload in finally
    const moveUpBtn = h.getEl('preset-table').children[1].querySelector('button[data-action="move-up"]')!;
    await moveUpBtn.dispatchEvent('click');
    await flushAsync();

    expect(h.getRenderedPresetIds()).toEqual(['p2', 'p1']);
    // Only mutatePresets' loadAppData (1 localGet + 1 syncGet) + savePresets' isSyncEnabledLocal (1 localGet)
    expect(h.syncGet).toHaveBeenCalledTimes(1);
  });

  it('defers and applies concurrent external changes arriving during an in-flight Options write instead of dropping them', async () => {
    const h = await setupOptionsHarness();
    let releaseSyncSet!: () => void;
    h.setSyncSetBlocker(
      new Promise<void>((resolve) => {
        releaseSyncSet = resolve;
      })
    );

    // Start an Options write (activeWriteCount becomes 1 while sync.set is in flight)
    const closePopupToggle = h.getEl('opt-close-popup');
    closePopupToggle.checked = true;
    const writePromise = closePopupToggle.dispatchEvent('change');
    await Promise.resolve();
    await Promise.resolve();

    // External Popup adds a preset while Options' write is still in flight
    const concurrentPreset: Preset = {
      id: 'popup-concurrent',
      title: 'Concurrent Popup',
      width: 1024,
      height: 768,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.emitExternalChange('sync', {
      [STORAGE_KEYS.PRESETS]: [...BASE_PRESETS, concurrentPreset],
    });

    // Release Options' in-flight write and let deferred reload settle
    h.setSyncSetBlocker(null);
    releaseSyncSet();
    await writePromise;
    await flushAsync();

    expect(closePopupToggle.checked).toBe(true);
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'popup-concurrent']);
  });

  it('re-renders back to original language on rapid en -> zh -> en toggles', async () => {
    const h = await setupOptionsHarness();
    const langSelect = h.getEl('opt-language');
    const navPresets = h.getEl('nav-presets');
    const enNav = createTranslator('en')('navPresets');
    const zhNav = createTranslator('zh')('navPresets');

    expect(navPresets.textContent).toBe(enNav);
    expect(enNav).not.toBe(zhNav);

    // Queue 'zh' then immediately queue 'en' before the first write resolves
    langSelect.value = 'zh';
    const first = langSelect.dispatchEvent('change');
    langSelect.value = 'en';
    const second = langSelect.dispatchEvent('change');

    await Promise.all([first, second]);
    await flushAsync();

    expect(langSelect.value).toBe('en');
    expect((h.syncStore[STORAGE_KEYS.SETTINGS] as Settings).language).toBe('en');
    expect(navPresets.textContent).toBe(enNav);
  });

  it('invalidates in-flight reloadFromStorage when runTrackedWrite runs so stale reads cannot overwrite a newer write', async () => {
    const h = await setupOptionsHarness();
    const langSelect = h.getEl('opt-language');
    const navPresets = h.getEl('nav-presets');
    const zhNav = createTranslator('zh')('navPresets');

    // Pause the next sync.get (used by reloadFromStorage) with a stale 'en' snapshot
    const staleSnapshot = {
      [STORAGE_KEYS.PRESETS]: structuredClone(BASE_PRESETS),
      [STORAGE_KEYS.SETTINGS]: structuredClone({
        ...DEFAULT_SETTINGS,
        language: 'en' as const,
        syncEnabled: true,
      }),
    };
    let resolveStaleReload!: () => void;
    h.syncGet.mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveStaleReload = () => resolve(staleSnapshot);
        })
    );

    // Trigger reloadFromStorage() before the user write starts
    h.emitExternalChange('sync', {
      [STORAGE_KEYS.PRESETS]: [
        ...BASE_PRESETS,
        {
          id: 'stale-trigger',
          title: 'Stale Trigger',
          width: 800,
          height: 600,
          target: 'viewport',
          icon: 'tablet',
          alignment: 'center',
        },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();

    // User completes a language switch (en -> zh) while the earlier reloadFromStorage is still in flight
    langSelect.value = 'zh';
    await langSelect.dispatchEvent('change');
    await flushAsync();

    expect(langSelect.value).toBe('zh');
    expect(navPresets.textContent).toBe(zhNav);

    // Stale reloadFromStorage finally resolves with old 'en' snapshot -> must be ignored
    resolveStaleReload();
    await flushAsync();

    expect(langSelect.value).toBe('zh');
    expect(navPresets.textContent).toBe(zhNav);
    expect((h.syncStore[STORAGE_KEYS.SETTINGS] as Settings).language).toBe('zh');
  });

  it('filters onChanged by areaName under default syncEnabled: true (ignores premature local mirror & session, reloads on sync)', async () => {
    const h = await setupOptionsHarness();
    h.localGet.mockClear();
    h.syncGet.mockClear();

    const popupPreset: Preset = {
      id: 'popup-1',
      title: '1024 × 768',
      width: 1024,
      height: 768,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };

    // 1. Session storage change (undo stack) is ignored
    h.emitExternalChange('session', { [STORAGE_KEYS.PRESETS]: [] });
    await flushAsync();
    expect(h.localGet).not.toHaveBeenCalled();

    // 2. External Popup writes local mirror first while sync still has old data -> ignored (no stale read)
    h.emitExternalChange('local', {
      [STORAGE_KEYS.PRESETS]: [...BASE_PRESETS, popupPreset],
    });
    await flushAsync();
    expect(h.localGet).not.toHaveBeenCalled();

    // 3. External Popup completes sync.set -> triggers single reload with fresh synced data
    h.emitExternalChange('sync', {
      [STORAGE_KEYS.PRESETS]: [...BASE_PRESETS, popupPreset],
    });
    await flushAsync();
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'popup-1']);
    expect(h.localGet).toHaveBeenCalledTimes(1);
    expect(h.syncGet).toHaveBeenCalledTimes(1);
  });

  it('preserves open modal inputs during background sync updates and defers reload during active drag', async () => {
    const h = await setupOptionsHarness({ initialSettings: { syncEnabled: false } });

    // Open Edit modal for p1 and type unsaved edits
    const editBtn = h.getEl('preset-table').children[0].querySelector('button[data-action="edit"]')!;
    await editBtn.dispatchEvent('click');
    h.getEl('f-title').value = 'Unsaved Title';
    h.getEl('f-target').value = 'window';
    h.getEl('f-alignment').value = 'top-left';

    const syncedPreset: Preset = {
      id: 'ext-1',
      title: 'External',
      width: 820,
      height: 1180,
      target: 'viewport',
      icon: 'tablet',
      alignment: 'center',
    };
    h.emitExternalChange('local', {
      [STORAGE_KEYS.PRESETS]: [...BASE_PRESETS, syncedPreset],
      [STORAGE_KEYS.SETTINGS]: { ...(h.localStore[STORAGE_KEYS.SETTINGS] as Settings), language: 'zh' },
    });
    await flushAsync();

    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'ext-1']);
    expect(h.getEl('f-title').value).toBe('Unsaved Title');
    expect(h.getEl('f-target').value).toBe('window');
    expect(h.getEl('f-alignment').value).toBe('top-left');

    await h.getEl('preset-form').dispatchEvent('submit');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['p1', 'p2', 'ext-1']);

    // Active drag defers reload until dragend
    const firstRow = h.getEl('preset-table').children[0];
    await firstRow.dispatchEvent('dragstart');
    h.emitExternalChange('local', {
      [STORAGE_KEYS.PRESETS]: [
        ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
        { id: 'during-drag', title: 'Drag', width: 800, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' },
      ],
    });
    await flushAsync();
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'ext-1']);

    await firstRow.dispatchEvent('dragend');
    await flushAsync();
    expect(h.getRenderedPresetIds()).toEqual(['p1', 'p2', 'ext-1', 'during-drag']);
  });

  it('preserves concurrent storage additions across reorder, delete, merge import, and enableCloudSync', async () => {
    const h = await setupOptionsHarness({ initialSettings: { syncEnabled: false } });
    const addDirect = (id: string) => {
      h.localStore[STORAGE_KEYS.PRESETS] = [
        ...(h.localStore[STORAGE_KEYS.PRESETS] as Preset[]),
        { id, title: id, width: 1000, height: 700, target: 'viewport', icon: 'laptop', alignment: 'center' },
      ];
    };

    // Reorder
    addDirect('c1');
    await h.getEl('preset-table').children[1].querySelector('button[data-action="move-up"]')!.dispatchEvent('click');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['p2', 'p1', 'c1']);

    // Delete
    addDirect('c2');
    await h.getEl('preset-table').children[1].querySelector('button[data-action="delete"]')!.dispatchEvent('click');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['p2', 'c1', 'c2']);

    // Merge import
    addDirect('c3');
    h.setImportMode('merge');
    const fileInput = h.getEl('file-import');
    fileInput.files = [
      {
        text: async () =>
          JSON.stringify({
            presets: [{ id: 'imp-1', title: 'Imported', width: 1366, height: 768, target: 'viewport', icon: 'laptop', alignment: 'center' }],
          }),
      },
    ];
    await fileInput.dispatchEvent('change');
    await flushAsync();
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['p2', 'c1', 'c2', 'c3', 'imp-1']);

    // Enable cloud sync
    addDirect('c4');
    const syncToggle = h.getEl('opt-sync-enabled');
    syncToggle.checked = true;
    await syncToggle.dispatchEvent('change');
    await flushAsync();
    expect((h.syncStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toContain('c4');
  });

  it('resyncs UI from storage and shows saveFailedNotice on local.set rejection without partial replace import', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = await setupOptionsHarness({ initialSettings: { syncEnabled: false } });
    const t = createTranslator('en');
    h.setFailLocalSet(true);

    // 1. Failing settings toggle resets checkbox
    const closePopupToggle = h.getEl('opt-close-popup');
    closePopupToggle.checked = true;
    await closePopupToggle.dispatchEvent('change');
    await flushAsync();
    expect(closePopupToggle.checked).toBe(false);
    expect(h.getEl('toast').textContent).toBe(t('saveFailedNotice'));

    // 2. Failing replace import with both settings and presets writes neither (no half-write)
    h.setImportMode('replace');
    const fileInput = h.getEl('file-import');
    fileInput.files = [
      {
        text: async () =>
          JSON.stringify({
            settings: { ...DEFAULT_SETTINGS, language: 'zh', syncEnabled: false },
            presets: [{ id: 'rep-1', title: 'Replaced', width: 1280, height: 720, target: 'viewport', icon: 'desktop', alignment: 'center' }],
          }),
      },
    ];
    await fileInput.dispatchEvent('change');
    await flushAsync();

    expect((h.localStore[STORAGE_KEYS.SETTINGS] as Settings).language).toBe('en');
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(h.getEl('toast').textContent).toBe(t('saveFailedNotice'));

    // 3. Failing enableCloudSync resets toggle
    const syncToggle = h.getEl('opt-sync-enabled');
    syncToggle.checked = true;
    await syncToggle.dispatchEvent('change');
    await flushAsync();
    expect(syncToggle.checked).toBe(false);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('disabling #opt-sync-enabled on a secondary device snapshots cloud presets and settings in one local.set call', async () => {
    const h = await setupOptionsHarness({ initialSettings: { syncEnabled: true } });
    // Simulate a secondary device where storage.sync is ahead of install-time storage.local
    const cloudPresets: Preset[] = [
      { id: 'cloud-a', title: 'Cloud A', width: 1600, height: 900, target: 'viewport', icon: 'desktop', alignment: 'center' },
      { id: 'cloud-b', title: 'Cloud B', width: 414, height: 896, target: 'viewport', icon: 'mobile', alignment: 'center' },
    ];
    h.syncStore[STORAGE_KEYS.PRESETS] = structuredClone(cloudPresets);
    h.syncStore[STORAGE_KEYS.SETTINGS] = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      tooltipPosition: 'top-left',
      language: 'en',
    };
    h.localStore[STORAGE_KEYS.PRESETS] = [
      { id: 'stale-local', title: 'Stale Local', width: 800, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' },
    ];
    h.localStore[STORAGE_KEYS.SETTINGS] = {
      ...DEFAULT_SETTINGS,
      syncEnabled: true,
      tooltipPosition: 'bottom-right',
      language: 'en',
    };

    const localSetSpy = vi.spyOn(
      (globalThis as unknown as { chrome: { storage: { local: { set: (items: Record<string, unknown>) => Promise<void> } } } }).chrome.storage.local,
      'set'
    );
    localSetSpy.mockClear();

    const syncToggle = h.getEl('opt-sync-enabled');
    syncToggle.checked = false;
    await syncToggle.dispatchEvent('change');
    await flushAsync();

    expect(localSetSpy).toHaveBeenCalledTimes(1);
    expect(h.localStore[STORAGE_KEYS.SYNC_PREF]).toBe(false);
    expect((h.localStore[STORAGE_KEYS.PRESETS] as Preset[]).map((p) => p.id)).toEqual([
      'cloud-a',
      'cloud-b',
    ]);
    expect((h.localStore[STORAGE_KEYS.SETTINGS] as Settings).syncEnabled).toBe(false);
    expect((h.localStore[STORAGE_KEYS.SETTINGS] as Settings).tooltipPosition).toBe('top-left');
    expect(h.getRenderedPresetIds()).toEqual(['cloud-a', 'cloud-b']);
    expect(syncToggle.checked).toBe(false);
  });
});

interface ShortcutFakeElement {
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
  children: ShortcutFakeElement[];
  parent: ShortcutFakeElement | null;
  attributes: Record<string, string>;
  files: Array<{ text: () => Promise<string> }> | null;
  listeners: Record<string, Array<(ev: unknown) => unknown>>;
  _text?: string;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: ReturnType<typeof vi.fn>;
  getAttribute: (name: string) => string | null;
  appendChild: (node: ShortcutFakeElement) => ShortcutFakeElement;
  append: (...nodes: ShortcutFakeElement[]) => void;
  replaceChildren: (...nodes: ShortcutFakeElement[]) => void;
  addEventListener: (event: string, cb: (ev: unknown) => unknown) => void;
  dispatch: (event: string, ev?: unknown) => Promise<void>;
  contains: (target: unknown) => boolean;
  focus: ReturnType<typeof vi.fn>;
  click: () => Promise<void>;
  querySelector: (selector: string) => ShortcutFakeElement | null;
  querySelectorAll: (selector: string) => ShortcutFakeElement[];
}

function createShortcutOptionsHarness(options: {
  presets: Preset[];
  settings?: Partial<Settings>;
  commands?: Array<{ name: string; description?: string; shortcut?: string }>;
}) {
  const docState: { activeElement: ShortcutFakeElement | null; visibilityState: string } = {
    activeElement: null,
    visibilityState: 'visible',
  };
  const elements = new Map<string, ShortcutFakeElement>();
  const windowListeners: Record<string, Array<(ev?: unknown) => unknown>> = {};
  const documentListeners: Record<string, Array<(ev?: unknown) => unknown>> = {};

  function createShortcutFakeElement(tag = 'div', id = ''): ShortcutFakeElement {
    const classSet = new Set<string>();
    const syncClassSet = (raw: string) => {
      classSet.clear();
      for (const token of raw.split(/\s+/).filter(Boolean)) {
        classSet.add(token);
      }
    };
    const el: ShortcutFakeElement = {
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
      appendChild: (node: ShortcutFakeElement) => {
        node.parent = el;
        el.children.push(node);
        return node;
      },
      append: (...nodes: ShortcutFakeElement[]) => {
        for (const n of nodes) {
          n.parent = el;
          el.children.push(n);
        }
      },
      replaceChildren: (...nodes: ShortcutFakeElement[]) => {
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

  function matchesSelector(el: ShortcutFakeElement, selector: string): boolean {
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

  function findBySelector(root: ShortcutFakeElement, selector: string): ShortcutFakeElement[] {
    const out: ShortcutFakeElement[] = [];
    for (const child of root.children) {
      if (matchesSelector(child, selector)) out.push(child);
      out.push(...findBySelector(child, selector));
    }
    return out;
  }

  const getEl = (id: string): ShortcutFakeElement => {
    if (!elements.has(id)) {
      const el = createShortcutFakeElement('div', id);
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
    set activeElement(v: ShortcutFakeElement | null) {
      docState.activeElement = v;
    },
    get visibilityState() {
      return docState.visibilityState;
    },
    set visibilityState(v: string) {
      docState.visibilityState = v;
    },
    getElementById: vi.fn(() => null),
    createElement: vi.fn((tag: string) => createShortcutFakeElement(tag)),
    createElementNS: vi.fn((_ns: string, tag: string) => createShortcutFakeElement(tag)),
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
    const harness = createShortcutOptionsHarness({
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
    const harness = createShortcutOptionsHarness({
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
    const harness = createShortcutOptionsHarness({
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

  it('localizes preset target badges, Auto dimensions, and document.title across EN and ZH', async () => {
    const h = await setupOptionsHarness({
      initialSettings: { language: 'zh', syncEnabled: false },
      initialPresets: [
        {
          id: 'p-vp',
          title: 'Mobile Auto',
          width: 390,
          height: null,
          target: 'viewport',
          icon: 'mobile',
          alignment: 'center',
        },
        {
          id: 'p-win',
          title: 'Window Auto',
          width: null,
          height: 900,
          target: 'window',
          icon: 'desktop',
          alignment: 'center',
        },
      ],
    });

    expect((globalThis.document as { title?: string }).title).toBe('FrameSize 设置');

    const zhRows = h.getEl('preset-table').children;
    expect(zhRows).toHaveLength(2);
    expect(zhRows[0].querySelector('.badge')?.textContent).toBe('视口');
    expect(zhRows[0].querySelector('.row-sub')?.children[0]?.textContent).toBe('390 × 自动');
    expect(zhRows[1].querySelector('.badge')?.textContent).toBe('窗口');
    expect(zhRows[1].querySelector('.row-sub')?.children[0]?.textContent).toBe('自动 × 900');

    // Switch language to English and verify title, badges, and Auto dimensions update
    const langSelect = h.getEl('opt-language');
    langSelect.value = 'en';
    await langSelect.dispatchEvent('change');
    await flushAsync();

    expect((globalThis.document as { title?: string }).title).toBe('FrameSize Settings');
    const enRows = h.getEl('preset-table').children;
    expect(enRows[0].querySelector('.badge')?.textContent).toBe('Viewport');
    expect(enRows[0].querySelector('.row-sub')?.children[0]?.textContent).toBe('390 × Auto');
    expect(enRows[1].querySelector('.badge')?.textContent).toBe('Window');
    expect(enRows[1].querySelector('.row-sub')?.children[0]?.textContent).toBe('Auto × 900');

    // Switch back to ZH and save a new blank-title preset with Auto height:
    // persisted preset.title must remain canonical '412 × Auto' while display updates with language
    langSelect.value = 'zh';
    await langSelect.dispatchEvent('change');
    await flushAsync();

    h.getEl('f-title').value = '';
    h.getEl('f-width').value = '412';
    h.getEl('f-height').value = '';
    h.getEl('f-target').value = 'viewport';
    h.getEl('f-alignment').value = 'center';
    h.getEl('f-shortcut').value = '';
    await h.getEl('preset-form').dispatchEvent('submit');
    await flushAsync();

    const storedPresets = h.localStore[STORAGE_KEYS.PRESETS] as Array<{ title: string }>;
    expect(storedPresets[2].title).toBe('412 × Auto');
    expect(h.getEl('preset-table').children[2].querySelector('.row-title')?.textContent).toBe(
      '412 × 自动'
    );

    langSelect.value = 'en';
    await langSelect.dispatchEvent('change');
    await flushAsync();

    expect(h.getEl('preset-table').children[2].querySelector('.row-title')?.textContent).toBe(
      '412 × Auto'
    );
  });
});
