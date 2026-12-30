import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from '../src/shared/defaults';
import {
  buildExportBundle,
  parseImportedConfig,
  STORAGE_KEYS,
} from '../src/shared/storage';

type StorageMock = {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
};

function installMockChrome(options: {
  local?: StorageMock;
  sync?: StorageMock;
}) {
  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = {
    storage: {
      local: options.local ?? { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      ...(options.sync ? { sync: options.sync } : {}),
    },
  };
}

describe('storage import/export', () => {
  it('round-trips standard FrameSize export bundle', () => {
    const bundle = buildExportBundle(DEFAULT_PRESETS, DEFAULT_SETTINGS);
    const parsed = parseImportedConfig(JSON.stringify(bundle));

    expect(parsed.presets).toHaveLength(DEFAULT_PRESETS.length);
    expect(parsed.presets[0].title).toBe(DEFAULT_PRESETS[0].title);
    expect(parsed.settings?.tooltipPosition).toBe('bottom-right');
  });

  it('supports legacy Window Resizer style preset arrays and deduplicates ids', () => {
    const legacy = JSON.stringify({
      resolutions: [
        { id: 'dup', name: 'iPhone', w: 375, h: 667, type: 'viewport', device: 'phone' },
        { id: 'dup', desc: 'Desktop', width: 1920, height: 1080, type: 'window', x: 10, y: 20 },
      ],
    });

    const parsed = parseImportedConfig(legacy);
    expect(parsed.presets).toHaveLength(2);
    expect(parsed.presets[0].icon).toBe('mobile');
    expect(parsed.presets[1].alignment).toBe('custom');
    expect(parsed.presets[1].left).toBe(10);
    expect(parsed.presets[0].id).not.toBe(parsed.presets[1].id);
  });

  it('rejects invalid JSON or empty payloads', () => {
    expect(() => parseImportedConfig('{bad json')).toThrow('INVALID_JSON');
    expect(() => parseImportedConfig(JSON.stringify({ presets: [] }))).toThrow('EMPTY_PRESETS');
  });
});

describe('storage read optimization', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('performs a single local.get call in local mode', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: false,
      [STORAGE_KEYS.PRESETS]: [{ id: 'p1', title: 'HD', width: 1280, height: 720, target: 'viewport', icon: 'desktop', alignment: 'center' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, syncEnabled: false, tooltipDuration: 3000 },
    });
    installMockChrome({ local: { get: localGet, set: vi.fn() } });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const data = await loadAppData();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([
      STORAGE_KEYS.SYNC_PREF,
      STORAGE_KEYS.PRESETS,
      STORAGE_KEYS.SETTINGS,
    ]);
    expect(data.presets).toHaveLength(1);
    expect(data.presets[0].id).toBe('p1');
    expect(data.settings.syncEnabled).toBe(false);
    expect(data.settings.tooltipDuration).toBe(3000);
  });

  it('issues local.get and sync.get in parallel in sync mode with field-level fallback', async () => {
    let resolveLocal!: (v: Record<string, unknown>) => void;
    let resolveSync!: (v: Record<string, unknown>) => void;
    const localGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveLocal = resolve;
        })
    );
    const syncGet = vi.fn().mockImplementation(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveSync = resolve;
        })
    );
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const pending = loadAppData();

    // Both local.get and sync.get must be dispatched before either resolves (parallel round-trip)
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);

    resolveLocal({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.PRESETS]: [{ id: 'local-p', title: 'Local', width: 800, height: 600, target: 'viewport', icon: 'tablet', alignment: 'center' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipDuration: 1500 },
    });
    // Sync has settings but is missing presets -> should fall back to local presets while keeping sync settings
    resolveSync({
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, tooltipDuration: 4200 },
    });

    const data = await pending;
    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(data.presets[0].id).toBe('local-p');
    expect(data.settings.tooltipDuration).toBe(4200);
    expect(data.settings.syncEnabled).toBe(true);
  });

  it('falls back to local data when sync.get rejects', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.PRESETS]: [{ id: 'fallback-p', title: 'Fallback', width: 1024, height: 768, target: 'window', icon: 'laptop', alignment: 'keep' }],
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: false },
    });
    const syncGet = vi.fn().mockRejectedValue(new Error('sync unavailable'));
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadAppData } = await import('../src/shared/storage');
    const data = await loadAppData();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(data.presets[0].id).toBe('fallback-p');
    expect(data.settings.autoZoomOversized).toBe(false);
    expect(data.settings.syncEnabled).toBe(true);
  });

  it('loadSettings reads only settings keys and skips preset reads', async () => {
    const localGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SYNC_PREF]: true,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: false },
    });
    const syncGet = vi.fn().mockResolvedValue({
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, autoZoomOversized: true, tooltipDuration: 2500 },
    });
    installMockChrome({
      local: { get: localGet, set: vi.fn() },
      sync: { get: syncGet, set: vi.fn() },
    });

    vi.resetModules();
    const { loadSettings } = await import('../src/shared/storage');
    const settings = await loadSettings();

    expect(localGet).toHaveBeenCalledTimes(1);
    expect(localGet).toHaveBeenCalledWith([STORAGE_KEYS.SYNC_PREF, STORAGE_KEYS.SETTINGS]);
    expect(syncGet).toHaveBeenCalledTimes(1);
    expect(syncGet).toHaveBeenCalledWith([STORAGE_KEYS.SETTINGS]);
    expect(settings.autoZoomOversized).toBe(true);
    expect(settings.tooltipDuration).toBe(2500);
    expect(settings.syncEnabled).toBe(true);
  });
});
