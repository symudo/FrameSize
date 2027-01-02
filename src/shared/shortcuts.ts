import { ext } from './ext';
import { normalizeShortcutString } from './geometry';
import type { I18nKey } from './i18n';
import type { Preset } from './types';

export interface BrowserCommandShortcut {
  name: string;
  description?: string;
  shortcut: string;
}

export type ShortcutConflict =
  | {
      kind: 'browser-command';
      command: BrowserCommandShortcut;
    }
  | {
      kind: 'duplicate-preset';
      conflictingPresetId: string;
      conflictingPresetTitle: string;
    };

export type ShortcutBadgeStatus = 'active' | 'disabled' | 'conflict';

export interface PresetShortcutDiagnostic {
  presetId: string;
  shortcut: string;
  normalizedKey: string;
  status: ShortcutBadgeStatus;
  conflict?: ShortcutConflict;
}

export type DuplicateShortcutPrecedence = 'active-shadows-other' | 'shadowed-by-other';

export interface DraftShortcutEvaluation {
  shortcut?: string;
  normalizedKey?: string;
  conflict?: ShortcutConflict;
  duplicatePrecedence?: DuplicateShortcutPrecedence;
  isPageShortcutsDisabled: boolean;
}

/**
 * Default global commands from manifest.base.json used as a fallback
 * when chrome.commands.getAll() is unavailable.
 */
export const DEFAULT_BROWSER_COMMANDS: readonly BrowserCommandShortcut[] = [
  { name: 'rotate-window', shortcut: 'Alt+Shift+R' },
  { name: 'undo-resize', shortcut: 'Alt+Shift+Z' },
  { name: 'center-window', shortcut: 'Alt+Shift+C' },
];

/**
 * Returns the canonical case-insensitive comparison key for a shortcut string,
 * mirroring runtime dispatch in src/content/index.ts.
 */
export function getShortcutKey(raw?: string): string | undefined {
  const normalized = normalizeShortcutString(raw);
  return normalized ? normalized.toLowerCase() : undefined;
}

interface CommandsApiLike {
  getAll?: () => Promise<chrome.commands.Command[]>;
}

export interface LoadBrowserCommandsResult {
  commands: BrowserCommandShortcut[];
  isLive: boolean;
}

/**
 * Compares two browser command shortcut lists for structural equality.
 */
export function areBrowserCommandsEqual(
  a: readonly BrowserCommandShortcut[],
  b: readonly BrowserCommandShortcut[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].name !== b[i].name ||
      a[i].shortcut !== b[i].shortcut ||
      a[i].description !== b[i].description
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Queries live extension commands through ext.commands.getAll() when available,
 * reporting whether the result came from the live browser API (`isLive: true`)
 * or fell back to DEFAULT_BROWSER_COMMANDS (`isLive: false`).
 */
export async function loadBrowserCommandShortcutsWithStatus(
  commandsApi: CommandsApiLike | undefined = ext?.commands
): Promise<LoadBrowserCommandsResult> {
  if (typeof commandsApi?.getAll !== 'function') {
    return {
      commands: DEFAULT_BROWSER_COMMANDS.map((cmd) => ({ ...cmd })),
      isLive: false,
    };
  }

  try {
    const rawCommands = await commandsApi.getAll();
    if (!Array.isArray(rawCommands)) {
      return {
        commands: DEFAULT_BROWSER_COMMANDS.map((cmd) => ({ ...cmd })),
        isLive: false,
      };
    }

    const active: BrowserCommandShortcut[] = [];
    for (const cmd of rawCommands) {
      const normalized = normalizeShortcutString(cmd?.shortcut);
      if (!normalized) continue;
      active.push({
        name: cmd.name || normalized,
        description: cmd.description?.trim() || undefined,
        shortcut: normalized,
      });
    }
    return { commands: active, isLive: true };
  } catch {
    return {
      commands: DEFAULT_BROWSER_COMMANDS.map((cmd) => ({ ...cmd })),
      isLive: false,
    };
  }
}

/**
 * Queries live extension commands through ext.commands.getAll() when available,
 * falling back to DEFAULT_BROWSER_COMMANDS if the API is unavailable or throws.
 */
export async function loadBrowserCommandShortcuts(
  commandsApi: CommandsApiLike | undefined = ext?.commands
): Promise<BrowserCommandShortcut[]> {
  const { commands } = await loadBrowserCommandShortcutsWithStatus(commandsApi);
  return commands;
}

function buildCommandLookup(
  commands: readonly BrowserCommandShortcut[]
): Map<string, BrowserCommandShortcut> {
  const map = new Map<string, BrowserCommandShortcut>();
  for (const cmd of commands) {
    const key = getShortcutKey(cmd.shortcut);
    if (key && !map.has(key)) {
      map.set(key, cmd);
    }
  }
  return map;
}

/**
 * Evaluates every preset shortcut in list order against:
 * 1. Global enablePageShortcuts setting
 * 2. Active browser commands
 * 3. Earlier presets in list order (matching src/content/index.ts presets.find order)
 */
export function diagnosePresetShortcuts(
  presets: readonly Preset[],
  options: {
    enablePageShortcuts: boolean;
    commands?: readonly BrowserCommandShortcut[];
  }
): Map<string, PresetShortcutDiagnostic> {
  const commandByKey = buildCommandLookup(options.commands ?? DEFAULT_BROWSER_COMMANDS);
  const firstPresetByKey = new Map<string, Preset>();
  const results = new Map<string, PresetShortcutDiagnostic>();

  for (const preset of presets) {
    const normalized = normalizeShortcutString(preset.shortcut);
    const key = normalized?.toLowerCase();
    if (!normalized || !key) continue;

    const commandConflict = commandByKey.get(key);
    const earlierPreset = firstPresetByKey.get(key);
    if (!earlierPreset) {
      firstPresetByKey.set(key, preset);
    }

    let conflict: ShortcutConflict | undefined;
    if (commandConflict) {
      conflict = {
        kind: 'browser-command',
        command: commandConflict,
      };
    } else if (earlierPreset) {
      conflict = {
        kind: 'duplicate-preset',
        conflictingPresetId: earlierPreset.id,
        conflictingPresetTitle: earlierPreset.title,
      };
    }

    const status: ShortcutBadgeStatus = !options.enablePageShortcuts
      ? 'disabled'
      : conflict
        ? 'conflict'
        : 'active';

    results.set(preset.id, {
      presetId: preset.id,
      shortcut: normalized,
      normalizedKey: key,
      status,
      conflict,
    });
  }

  return results;
}

/**
 * Evaluates a candidate shortcut being edited in the preset modal against
 * active browser commands and all other existing presets.
 */
export function evaluateDraftShortcut(
  rawShortcut: string | undefined,
  presets: readonly Preset[],
  options: {
    editingPresetId: string | null;
    enablePageShortcuts: boolean;
    commands?: readonly BrowserCommandShortcut[];
  }
): DraftShortcutEvaluation {
  const normalized = normalizeShortcutString(rawShortcut);
  const key = normalized?.toLowerCase();
  if (!normalized || !key) {
    return {
      isPageShortcutsDisabled: !options.enablePageShortcuts,
    };
  }

  const commandByKey = buildCommandLookup(options.commands ?? DEFAULT_BROWSER_COMMANDS);
  const commandConflict = commandByKey.get(key);
  if (commandConflict) {
    return {
      shortcut: normalized,
      normalizedKey: key,
      conflict: {
        kind: 'browser-command',
        command: commandConflict,
      },
      isPageShortcutsDisabled: !options.enablePageShortcuts,
    };
  }

  const editingIndex = options.editingPresetId
    ? presets.findIndex((p) => p.id === options.editingPresetId)
    : -1;
  const otherIndex = presets.findIndex(
    (p) => p.id !== options.editingPresetId && getShortcutKey(p.shortcut) === key
  );
  if (otherIndex >= 0) {
    const otherPreset = presets[otherIndex];
    const duplicatePrecedence: DuplicateShortcutPrecedence =
      editingIndex >= 0 && editingIndex < otherIndex
        ? 'active-shadows-other'
        : 'shadowed-by-other';
    return {
      shortcut: normalized,
      normalizedKey: key,
      conflict: {
        kind: 'duplicate-preset',
        conflictingPresetId: otherPreset.id,
        conflictingPresetTitle: otherPreset.title,
      },
      duplicatePrecedence,
      isPageShortcutsDisabled: !options.enablePageShortcuts,
    };
  }

  return {
    shortcut: normalized,
    normalizedKey: key,
    isPageShortcutsDisabled: !options.enablePageShortcuts,
  };
}

/**
 * Counts how many presets have a duplicate or browser-command shortcut conflict.
 */
export function countShortcutConflicts(
  presets: readonly Preset[],
  commands: readonly BrowserCommandShortcut[] = DEFAULT_BROWSER_COMMANDS
): number {
  const diagnostics = diagnosePresetShortcuts(presets, {
    enablePageShortcuts: true,
    commands,
  });
  let count = 0;
  for (const diag of diagnostics.values()) {
    if (diag.conflict) count += 1;
  }
  return count;
}

export function getBrowserCommandDisplayName(
  command: BrowserCommandShortcut,
  t: (key: I18nKey) => string
): string {
  if (command.description?.trim()) {
    return command.description.trim();
  }
  switch (command.name) {
    case 'rotate-window':
      return t('cmdRotateLabel');
    case 'undo-resize':
      return t('cmdUndoLabel');
    case 'center-window':
      return t('cmdCenterLabel');
    default:
      return command.name;
  }
}

export function formatShortcutDiagnosticTooltip(
  shortcut: string,
  diag: PresetShortcutDiagnostic | undefined,
  t: (key: I18nKey) => string
): string {
  if (!diag || diag.status === 'active') {
    return shortcut;
  }
  if (diag.status === 'disabled') {
    return t('shortcutDisabledTooltip').replace('{shortcut}', shortcut);
  }
  if (diag.conflict?.kind === 'browser-command') {
    const commandLabel = getBrowserCommandDisplayName(diag.conflict.command, t);
    return t('shortcutCommandConflictTooltip')
      .replace('{shortcut}', shortcut)
      .replace('{command}', commandLabel);
  }
  if (diag.conflict?.kind === 'duplicate-preset') {
    return t('shortcutDuplicateTooltip')
      .replace('{shortcut}', shortcut)
      .replace('{title}', diag.conflict.conflictingPresetTitle);
  }
  return shortcut;
}
