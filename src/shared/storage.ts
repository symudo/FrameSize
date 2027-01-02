import { DEFAULT_PRESETS, DEFAULT_SETTINGS } from './defaults';
import { ext } from './ext';
import { normalizeShortcutString } from './geometry';
import { formatPresetDimensions, generatePresetId } from './presets';
import type {
  DeviceType,
  ExportBundle,
  Preset,
  ResizeTarget,
  Settings,
  WindowAlignment,
} from './types';

const KEY_PRESETS = 'framesize_presets';
const KEY_SETTINGS = 'framesize_settings';
const KEY_SYNC_PREF = 'framesize_sync_enabled';

const VALID_ICONS: Set<DeviceType> = new Set(['desktop', 'laptop', 'tablet', 'mobile']);
const VALID_TARGETS: Set<ResizeTarget> = new Set(['viewport', 'window']);
const VALID_ALIGNMENTS: Set<WindowAlignment> = new Set([
  'keep',
  'center',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'custom',
]);

function sanitizePositiveInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

function mapLegacyIcon(raw: unknown): DeviceType {
  const str = String(raw ?? '').toLowerCase();
  if (VALID_ICONS.has(str as DeviceType)) return str as DeviceType;
  if (str.includes('phone') || str.includes('mobile') || str.includes('iphone')) return 'mobile';
  if (str.includes('pad') || str.includes('tablet')) return 'tablet';
  if (str.includes('lap') || str.includes('book')) return 'laptop';
  return 'desktop';
}

function mapLegacyTarget(raw: unknown): ResizeTarget {
  const str = String(raw ?? '').toLowerCase();
  if (VALID_TARGETS.has(str as ResizeTarget)) return str as ResizeTarget;
  if (str === 'window' || str === 'outer') return 'window';
  return 'viewport';
}

function mapLegacyAlignment(raw: unknown, hasCoords: boolean): WindowAlignment {
  const str = String(raw ?? '').toLowerCase();
  if (VALID_ALIGNMENTS.has(str as WindowAlignment)) return str as WindowAlignment;
  if (str.includes('center')) return 'center';
  if (hasCoords) return 'custom';
  return 'keep';
}

function sanitizePreset(raw: unknown): Preset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const width = sanitizePositiveInt(obj.width ?? obj.w);
  const height = sanitizePositiveInt(obj.height ?? obj.h);
  if (width === null && height === null) return null;

  const rawLeft = obj.left ?? obj.x;
  const rawTop = obj.top ?? obj.y;
  const left = rawLeft !== undefined && rawLeft !== '' && Number.isFinite(Number(rawLeft))
    ? Math.round(Number(rawLeft))
    : undefined;
  const top = rawTop !== undefined && rawTop !== '' && Number.isFinite(Number(rawTop))
    ? Math.round(Number(rawTop))
    : undefined;

  const titleRaw = String(obj.title ?? obj.name ?? obj.desc ?? '').trim();
  const fallbackTitle = formatPresetDimensions(width, height);

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : generatePresetId(),
    title: titleRaw || fallbackTitle,
    width,
    height,
    target: mapLegacyTarget(obj.target ?? obj.type),
    icon: mapLegacyIcon(obj.icon ?? obj.device),
    alignment: mapLegacyAlignment(obj.alignment ?? obj.pos, left !== undefined || top !== undefined),
    left,
    top,
    shortcut: normalizeShortcutString(typeof obj.shortcut === 'string' ? obj.shortcut : undefined),
  };
}

export function sanitizePresets(raw: unknown): Preset[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_PRESETS.map((p) => ({ ...p }));
  }
  return raw.map(sanitizePreset).filter((p): p is Preset => p !== null);
}

export function sanitizeSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const obj = raw as Record<string, unknown>;

  const pos = obj.tooltipPosition;
  const display = obj.tooltipDisplay;
  const lang = obj.language;
  const theme = obj.theme;
  const dur = Number(obj.tooltipDuration);

  return {
    syncEnabled: typeof obj.syncEnabled === 'boolean' ? obj.syncEnabled : DEFAULT_SETTINGS.syncEnabled,
    closePopupOnResize:
      typeof obj.closePopupOnResize === 'boolean'
        ? obj.closePopupOnResize
        : DEFAULT_SETTINGS.closePopupOnResize,
    tooltipEnabled:
      typeof obj.tooltipEnabled === 'boolean' ? obj.tooltipEnabled : DEFAULT_SETTINGS.tooltipEnabled,
    tooltipDuration: Number.isFinite(dur) && dur >= 500 && dur <= 10000 ? Math.round(dur) : DEFAULT_SETTINGS.tooltipDuration,
    tooltipPosition:
      pos === 'bottom-right' || pos === 'bottom-left' || pos === 'top-right' || pos === 'top-left'
        ? pos
        : DEFAULT_SETTINGS.tooltipPosition,
    tooltipDisplay:
      display === 'both' || display === 'viewport' || display === 'window'
        ? display
        : DEFAULT_SETTINGS.tooltipDisplay,
    breakpointPreset:
      obj.breakpointPreset === 'tailwind' ||
      obj.breakpointPreset === 'bootstrap' ||
      obj.breakpointPreset === 'off'
        ? obj.breakpointPreset
        : DEFAULT_SETTINGS.breakpointPreset,
    enablePageShortcuts:
      typeof obj.enablePageShortcuts === 'boolean'
        ? obj.enablePageShortcuts
        : DEFAULT_SETTINGS.enablePageShortcuts,
    autoZoomOversized:
      typeof obj.autoZoomOversized === 'boolean'
        ? obj.autoZoomOversized
        : DEFAULT_SETTINGS.autoZoomOversized,
    language: lang === 'auto' || lang === 'zh' || lang === 'en' ? lang : DEFAULT_SETTINGS.language,
    theme: theme === 'system' || theme === 'light' || theme === 'dark' ? theme : DEFAULT_SETTINGS.theme,
  };
}

async function isSyncEnabledLocal(): Promise<boolean> {
  try {
    const res = await ext.storage.local.get(KEY_SYNC_PREF);
    if (typeof res[KEY_SYNC_PREF] === 'boolean') {
      return res[KEY_SYNC_PREF];
    }
  } catch {
    // ignore
  }
  return DEFAULT_SETTINGS.syncEnabled;
}

async function readStorageKeys(keys: readonly string[]): Promise<{
  useSync: boolean;
  localData: Record<string, unknown>;
  syncData: Record<string, unknown> | null;
}> {
  const localKeys = [KEY_SYNC_PREF, ...keys];
  const localPromise = ext.storage.local
    .get(localKeys)
    .then((res) => (res && typeof res === 'object' ? (res as Record<string, unknown>) : {}))
    .catch(() => ({} as Record<string, unknown>));

  const syncPromise = ext.storage.sync
    ? ext.storage.sync
        .get([...keys])
        .then((res) => (res && typeof res === 'object' ? (res as Record<string, unknown>) : {}))
        .catch(() => null)
    : Promise.resolve(null);

  const [localData, syncData] = await Promise.all([localPromise, syncPromise]);
  const useSync =
    typeof localData[KEY_SYNC_PREF] === 'boolean'
      ? localData[KEY_SYNC_PREF]
      : DEFAULT_SETTINGS.syncEnabled;

  return { useSync, localData, syncData };
}

export async function loadSettings(): Promise<Settings> {
  const { useSync, localData, syncData } = await readStorageKeys([KEY_SETTINGS]);
  const rawSettings =
    useSync && syncData && syncData[KEY_SETTINGS]
      ? syncData[KEY_SETTINGS]
      : localData[KEY_SETTINGS];

  const settings = sanitizeSettings(rawSettings);
  settings.syncEnabled = useSync;
  return settings;
}

export async function loadAppData(): Promise<{ presets: Preset[]; settings: Settings }> {
  const { useSync, localData, syncData } = await readStorageKeys([KEY_PRESETS, KEY_SETTINGS]);

  const rawPresetsCandidate =
    useSync && syncData && Array.isArray(syncData[KEY_PRESETS])
      ? syncData[KEY_PRESETS]
      : localData[KEY_PRESETS];
  const rawSettingsCandidate =
    useSync && syncData && syncData[KEY_SETTINGS]
      ? syncData[KEY_SETTINGS]
      : localData[KEY_SETTINGS];

  const presets = sanitizePresets(rawPresetsCandidate);

  const settings = sanitizeSettings(rawSettingsCandidate);
  settings.syncEnabled = useSync;

  return { presets, settings };
}

async function disableSyncLocal(overrides?: {
  presets?: Preset[];
  settings?: Settings;
}): Promise<{ presets: Preset[]; settings: Settings }> {
  const keysToRead: string[] = [];
  if (!overrides?.presets) keysToRead.push(KEY_PRESETS);
  if (!overrides?.settings) keysToRead.push(KEY_SETTINGS);

  let resolvedPresets = overrides?.presets;
  let resolvedSettings = overrides?.settings;

  if (keysToRead.length > 0) {
    const { useSync, localData, syncData } = await readStorageKeys(keysToRead);
    if (!resolvedPresets) {
      const rawPresets =
        useSync && syncData && Array.isArray(syncData[KEY_PRESETS])
          ? syncData[KEY_PRESETS]
          : localData[KEY_PRESETS];
      resolvedPresets = sanitizePresets(rawPresets);
    }
    if (!resolvedSettings) {
      const rawSettings =
        useSync && syncData && syncData[KEY_SETTINGS]
          ? syncData[KEY_SETTINGS]
          : localData[KEY_SETTINGS];
      resolvedSettings = sanitizeSettings(rawSettings);
    }
  }

  const nextPresets = resolvedPresets!;
  const nextSettings: Settings = {
    ...resolvedSettings!,
    syncEnabled: false,
  };

  await ext.storage.local.set({
    [KEY_SYNC_PREF]: false,
    [KEY_SETTINGS]: nextSettings,
    [KEY_PRESETS]: nextPresets,
  });

  return { presets: nextPresets, settings: nextSettings };
}

async function safeDisableSyncLocal(overrides?: {
  presets?: Preset[];
  settings?: Settings;
}): Promise<void> {
  try {
    await disableSyncLocal(overrides);
  } catch {
    // Sync fallback is best-effort once local data write has already succeeded or failed independently.
  }
}

let mutationQueue: Promise<void> = Promise.resolve();

/**
 * 进程内串行队列：防止同一页面内快速连续读写发生 lost update。
 * 注意：不提供跨窗口事务锁，跨窗口仍依赖 read-modify-write + storage.onChanged 最终收敛。
 */
function enqueueStorageMutation<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(task, task);
  mutationQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export async function savePresets(presets: Preset[]): Promise<{ usedFallback: boolean }> {
  const useSync = await isSyncEnabledLocal();
  // 本地始终保留镜像，便于离线与快速读取
  await ext.storage.local.set({ [KEY_PRESETS]: presets });

  if (useSync && ext.storage.sync) {
    try {
      await ext.storage.sync.set({ [KEY_PRESETS]: presets });
      return { usedFallback: false };
    } catch {
      await safeDisableSyncLocal({ presets });
      return { usedFallback: true };
    }
  }
  return { usedFallback: false };
}

export async function saveSettings(settings: Settings): Promise<{ usedFallback: boolean }> {
  if (!settings.syncEnabled) {
    const wasSyncEnabled = await isSyncEnabledLocal();
    if (wasSyncEnabled) {
      await disableSyncLocal({ settings });
      return { usedFallback: false };
    }
    await ext.storage.local.set({
      [KEY_SYNC_PREF]: false,
      [KEY_SETTINGS]: settings,
    });
    return { usedFallback: false };
  }

  await ext.storage.local.set({
    [KEY_SYNC_PREF]: true,
    [KEY_SETTINGS]: settings,
  });

  if (ext.storage.sync) {
    try {
      await ext.storage.sync.set({ [KEY_SETTINGS]: settings });
      return { usedFallback: false };
    } catch {
      await safeDisableSyncLocal({ settings });
      return { usedFallback: true };
    }
  }
  return { usedFallback: false };
}

/**
 * 开启云同步：先将当前 presets 与 settings 一次性写入 storage.sync，
 * 成功后才开启本地 syncEnabled；若配额超限或云端写入失败，不污染云端并保持本地关闭。
 * 注意：storage.sync 与 storage.local 无跨区事务边界；若 sync.set 成功而后续 local.set 失败，
 * 错误会直接向上抛出，且本机 syncEnabled 保持为 false。
 */
export async function enableCloudSync(
  presets: Preset[],
  settings: Settings
): Promise<{ usedFallback: boolean }> {
  const nextSettings: Settings = { ...settings, syncEnabled: true };
  if (!ext.storage.sync) {
    await ext.storage.local.set({
      [KEY_SYNC_PREF]: true,
      [KEY_SETTINGS]: nextSettings,
      [KEY_PRESETS]: presets,
    });
    return { usedFallback: false };
  }

  try {
    await ext.storage.sync.set({
      [KEY_PRESETS]: presets,
      [KEY_SETTINGS]: nextSettings,
    });
  } catch {
    await safeDisableSyncLocal({ settings });
    return { usedFallback: true };
  }

  await ext.storage.local.set({
    [KEY_SYNC_PREF]: true,
    [KEY_SETTINGS]: nextSettings,
    [KEY_PRESETS]: presets,
  });
  return { usedFallback: false };
}

export async function mutatePresets(
  updater: (current: Preset[]) => Preset[]
): Promise<{ presets: Preset[]; usedFallback: boolean }> {
  return enqueueStorageMutation(async () => {
    const { presets: currentPresets } = await loadAppData();
    const nextPresets = updater(currentPresets);
    const { usedFallback } = await savePresets(nextPresets);
    return { presets: nextPresets, usedFallback };
  });
}

export async function mutateSettings(
  updater: (current: Settings) => Settings
): Promise<{ settings: Settings; usedFallback: boolean }> {
  return enqueueStorageMutation(async () => {
    const currentSettings = await loadSettings();
    const nextSettings = updater(currentSettings);
    const { usedFallback } = await saveSettings(nextSettings);
    return {
      settings: usedFallback ? { ...nextSettings, syncEnabled: false } : nextSettings,
      usedFallback,
    };
  });
}

/**
 * 覆盖导入专用：将 presets 与可选 settings 合并为单次 local.set（及单次 sync.set），
 * 避免“新 settings + 旧 presets”半写状态。
 * 当导入配置启用云同步时，遵循与 enableCloudSync 一致的跨区写入顺序：
 * 先写 storage.sync 成功后再开启本地 KEY_SYNC_PREF: true；若 sync.set 失败，
 * 则直接以 syncEnabled: false 写入本地，避免其他标签页误收 SYNC_PREF: false -> true。
 */
export async function replaceAppData(
  presets: Preset[],
  settings?: Settings
): Promise<{ presets: Preset[]; settings?: Settings; usedFallback: boolean }> {
  return enqueueStorageMutation(async () => {
    if (!settings) {
      const { usedFallback } = await savePresets(presets);
      return { presets, usedFallback };
    }

    if (settings.syncEnabled && ext.storage.sync) {
      try {
        await ext.storage.sync.set({
          [KEY_SETTINGS]: settings,
          [KEY_PRESETS]: presets,
        });
      } catch {
        const fallbackSettings: Settings = { ...settings, syncEnabled: false };
        await ext.storage.local.set({
          [KEY_SYNC_PREF]: false,
          [KEY_SETTINGS]: fallbackSettings,
          [KEY_PRESETS]: presets,
        });
        return {
          presets,
          settings: fallbackSettings,
          usedFallback: true,
        };
      }
    }

    await ext.storage.local.set({
      [KEY_SYNC_PREF]: settings.syncEnabled,
      [KEY_SETTINGS]: settings,
      [KEY_PRESETS]: presets,
    });

    return { presets, settings, usedFallback: false };
  });
}

function mergePresetsById(localPresets: Preset[], cloudPresets: Preset[]): Preset[] {
  if (cloudPresets.length === 0) {
    return localPresets;
  }
  const seenIds = new Set(localPresets.map((p) => p.id));
  const remoteOnly: Preset[] = [];
  for (const preset of cloudPresets) {
    if (!seenIds.has(preset.id)) {
      seenIds.add(preset.id);
      remoteOnly.push(preset);
    }
  }
  return remoteOnly.length > 0 ? [...localPresets, ...remoteOnly] : localPresets;
}

export async function disableCloudSync(): Promise<{
  presets: Preset[];
  settings: Settings;
}> {
  return enqueueStorageMutation(() => disableSyncLocal());
}

export async function enableCloudSyncLatest(): Promise<{
  presets: Preset[];
  settings: Settings;
  usedFallback: boolean;
}> {
  return enqueueStorageMutation(async () => {
    const { useSync, localData, syncData } = await readStorageKeys([KEY_PRESETS, KEY_SETTINGS]);
    const cloudPresets =
      syncData && Array.isArray(syncData[KEY_PRESETS])
        ? sanitizePresets(syncData[KEY_PRESETS])
        : [];
    const basePresets = sanitizePresets(
      useSync && syncData && Array.isArray(syncData[KEY_PRESETS])
        ? syncData[KEY_PRESETS]
        : localData[KEY_PRESETS]
    );
    const latestSettings = sanitizeSettings(
      useSync && syncData && syncData[KEY_SETTINGS]
        ? syncData[KEY_SETTINGS]
        : localData[KEY_SETTINGS]
    );
    const mergedPresets = useSync ? basePresets : mergePresetsById(basePresets, cloudPresets);
    const { usedFallback } = await enableCloudSync(mergedPresets, latestSettings);
    return {
      presets: usedFallback ? basePresets : mergedPresets,
      settings: { ...latestSettings, syncEnabled: !usedFallback },
      usedFallback,
    };
  });
}

export async function initializeStorageDefaults(): Promise<void> {
  const { presets, settings } = await loadAppData();
  const localCheck = await ext.storage.local.get([KEY_PRESETS, KEY_SETTINGS]);
  if (!Array.isArray(localCheck[KEY_PRESETS])) {
    await savePresets(presets);
  }
  if (!localCheck[KEY_SETTINGS]) {
    await saveSettings(settings);
  }
}

export function buildExportBundle(presets: Preset[], settings: Settings): ExportBundle {
  return {
    schema: 'framesize-v1',
    exportedAt: new Date().toISOString(),
    presets,
    settings,
  };
}

/**
 * 解析导入的 JSON 配置。
 * 同时支持 FrameSize 标准格式、纯 Preset 数组以及常见原版 Window Resizer 导出字段。
 */
export function parseImportedConfig(rawText: string): {
  presets: Preset[];
  settings?: Settings;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('INVALID_JSON');
  }

  let candidateList: unknown[] | null = null;
  let candidateSettings: Settings | undefined;

  if (Array.isArray(parsed)) {
    candidateList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.presets)) {
      candidateList = obj.presets;
    } else if (Array.isArray(obj.resolutions)) {
      candidateList = obj.resolutions;
    } else if (Array.isArray(obj.items)) {
      candidateList = obj.items;
    }
    if (obj.settings && typeof obj.settings === 'object') {
      candidateSettings = sanitizeSettings(obj.settings);
    }
  }

  if (!candidateList) {
    throw new Error('INVALID_SCHEMA');
  }

  const presets = candidateList
    .map(sanitizePreset)
    .filter((p): p is Preset => p !== null);

  if (presets.length === 0) {
    throw new Error('EMPTY_PRESETS');
  }

  // 确保导入项 ID 唯一
  const seen = new Set<string>();
  const deduped = presets.map((p) => {
    if (seen.has(p.id)) {
      return { ...p, id: generatePresetId() };
    }
    seen.add(p.id);
    return p;
  });

  return { presets: deduped, settings: candidateSettings };
}

export const STORAGE_KEYS = {
  PRESETS: KEY_PRESETS,
  SETTINGS: KEY_SETTINGS,
  SYNC_PREF: KEY_SYNC_PREF,
} as const;
