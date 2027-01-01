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
});
