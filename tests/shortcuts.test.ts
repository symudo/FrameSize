import { describe, expect, it, vi } from 'vitest';
import { createTranslator } from '../src/shared/i18n';
import {
  countShortcutConflicts,
  DEFAULT_BROWSER_COMMANDS,
  diagnosePresetShortcuts,
  evaluateDraftShortcut,
  formatShortcutDiagnosticTooltip,
  getShortcutKey,
  loadBrowserCommandShortcuts,
  loadBrowserCommandShortcutsWithStatus,
} from '../src/shared/shortcuts';
import type { Preset } from '../src/shared/types';

function makePreset(id: string, title: string, shortcut?: string): Preset {
  return {
    id,
    title,
    width: 1280,
    height: 720,
    target: 'viewport',
    icon: 'laptop',
    alignment: 'center',
    shortcut,
  };
}

describe('shared shortcut diagnostics', () => {
  it('normalizes shortcut keys case-insensitively and across platform aliases and glyphs', () => {
    expect(getShortcutKey('Alt+Shift+R')).toBe('alt+shift+r');
    expect(getShortcutKey('  alt + shift + r  ')).toBe('alt+shift+r');
    expect(getShortcutKey('Shift+Alt+r')).toBe('alt+shift+r');
    expect(getShortcutKey('⌥⇧R')).toBe('alt+shift+r');
    expect(getShortcutKey('Option+Shift+R')).toBe('alt+shift+r');
    expect(getShortcutKey('⌘⇧1')).toBe('meta+shift+1');
    expect(getShortcutKey('Command+Shift+1')).toBe('meta+shift+1');
    expect(getShortcutKey('MacCtrl+Option+K')).toBe('ctrl+alt+k');
    expect(getShortcutKey('SingleKey')).toBeUndefined();
    expect(getShortcutKey('Shift+R')).toBeUndefined();
    expect(getShortcutKey('')).toBeUndefined();
  });

  it('detects duplicate presets in list order so earlier stays active and later is conflict', () => {
    const presets = [
      makePreset('p1', 'Mobile', 'Alt+1'),
      makePreset('p2', 'Tablet', 'alt+1'),
      makePreset('p3', 'Desktop', 'Alt+2'),
      makePreset('p4', 'No Shortcut'),
    ];

    const diagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });

    expect(diagnostics.get('p1')?.status).toBe('active');
    expect(diagnostics.get('p1')?.conflict).toBeUndefined();

    expect(diagnostics.get('p2')?.status).toBe('conflict');
    expect(diagnostics.get('p2')?.conflict).toEqual({
      kind: 'duplicate-preset',
      conflictingPresetId: 'p1',
      conflictingPresetTitle: 'Mobile',
    });

    expect(diagnostics.get('p3')?.status).toBe('active');
    expect(diagnostics.has('p4')).toBe(false);
  });

  it('detects collisions with default and custom browser commands case-insensitively', () => {
    const presets = [
      makePreset('p1', 'Rotate Clone', 'alt+shift+r'),
      makePreset('p2', 'Undo Clone', 'Alt+Shift+Z'),
      makePreset('p3', 'Center Clone', 'Alt+Shift+C'),
      makePreset('p4', 'Custom Command', 'Ctrl+Shift+9'),
    ];

    const diagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: true,
      commands: [
        ...DEFAULT_BROWSER_COMMANDS,
        { name: 'apply-preset-1', description: 'Apply Preset #1', shortcut: 'Ctrl+Shift+9' },
      ],
    });

    expect(diagnostics.get('p1')?.status).toBe('conflict');
    expect(diagnostics.get('p1')?.conflict).toEqual({
      kind: 'browser-command',
      command: { name: 'rotate-window', shortcut: 'Alt+Shift+R' },
    });

    expect(diagnostics.get('p2')?.status).toBe('conflict');
    expect(diagnostics.get('p2')?.conflict?.kind).toBe('browser-command');

    expect(diagnostics.get('p3')?.status).toBe('conflict');
    expect(diagnostics.get('p3')?.conflict?.kind).toBe('browser-command');

    expect(diagnostics.get('p4')?.status).toBe('conflict');
    expect(diagnostics.get('p4')?.conflict).toEqual({
      kind: 'browser-command',
      command: {
        name: 'apply-preset-1',
        description: 'Apply Preset #1',
        shortcut: 'Ctrl+Shift+9',
      },
    });
  });

  it('marks all preset badges disabled when enablePageShortcuts is false while retaining conflict metadata', () => {
    const presets = [
      makePreset('p1', 'Mobile', 'Alt+1'),
      makePreset('p2', 'Tablet', 'Alt+1'),
      makePreset('p3', 'Rotate', 'Alt+Shift+R'),
    ];

    const diagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: false,
      commands: DEFAULT_BROWSER_COMMANDS,
    });

    expect(diagnostics.get('p1')?.status).toBe('disabled');
    expect(diagnostics.get('p2')?.status).toBe('disabled');
    expect(diagnostics.get('p2')?.conflict?.kind).toBe('duplicate-preset');
    expect(diagnostics.get('p3')?.status).toBe('disabled');
    expect(diagnostics.get('p3')?.conflict?.kind).toBe('browser-command');

    expect(countShortcutConflicts(presets, DEFAULT_BROWSER_COMMANDS)).toBe(2);
  });

  it('evaluates draft shortcuts in modal while ignoring the preset being edited', () => {
    const presets = [
      makePreset('p1', 'Mobile', 'Alt+1'),
      makePreset('p2', 'Tablet', 'Alt+2'),
    ];

    // Keeping own shortcut should not conflict with self
    const selfCheck = evaluateDraftShortcut('Alt+1', presets, {
      editingPresetId: 'p1',
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    expect(selfCheck.conflict).toBeUndefined();

    // Recording another preset's shortcut flags duplicate-preset (shadowed when later)
    const dupCheck = evaluateDraftShortcut('Alt+1', presets, {
      editingPresetId: 'p2',
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    expect(dupCheck.conflict).toEqual({
      kind: 'duplicate-preset',
      conflictingPresetId: 'p1',
      conflictingPresetTitle: 'Mobile',
    });
    expect(dupCheck.duplicatePrecedence).toBe('shadowed-by-other');

    // Editing an earlier preset that shares a shortcut with a later preset marks it active-shadows-other
    const activeDupCheck = evaluateDraftShortcut('Alt+2', presets, {
      editingPresetId: 'p1',
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    expect(activeDupCheck.conflict).toEqual({
      kind: 'duplicate-preset',
      conflictingPresetId: 'p2',
      conflictingPresetTitle: 'Tablet',
    });
    expect(activeDupCheck.duplicatePrecedence).toBe('active-shadows-other');

    // Adding a new preset at the end with an existing shortcut is shadowed-by-other
    const newPresetDupCheck = evaluateDraftShortcut('Alt+1', presets, {
      editingPresetId: null,
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    expect(newPresetDupCheck.duplicatePrecedence).toBe('shadowed-by-other');

    // Recording a browser command flags browser-command
    const cmdCheck = evaluateDraftShortcut('Alt+Shift+C', presets, {
      editingPresetId: null,
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    expect(cmdCheck.conflict).toEqual({
      kind: 'browser-command',
      command: { name: 'center-window', shortcut: 'Alt+Shift+C' },
    });
  });

  it('loads live commands from commands.getAll() and falls back to defaults when unavailable or failing', async () => {
    const liveCommands = await loadBrowserCommandShortcuts({
      getAll: vi.fn().mockResolvedValue([
        { name: 'rotate-window', description: 'Swap width & height', shortcut: 'Ctrl+Alt+R' },
        { name: 'undo-resize', description: 'Undo', shortcut: '' },
      ]),
    });
    expect(liveCommands).toEqual([
      { name: 'rotate-window', description: 'Swap width & height', shortcut: 'Ctrl+Alt+R' },
    ]);

    const fallbackUnavailable = await loadBrowserCommandShortcuts(undefined);
    expect(fallbackUnavailable).toEqual(DEFAULT_BROWSER_COMMANDS);

    const fallbackOnError = await loadBrowserCommandShortcuts({
      getAll: vi.fn().mockRejectedValue(new Error('not supported')),
    });
    expect(fallbackOnError).toEqual(DEFAULT_BROWSER_COMMANDS);

    const liveStatus = await loadBrowserCommandShortcutsWithStatus({
      getAll: vi.fn().mockResolvedValue([
        { name: 'center-window', shortcut: 'Ctrl+Shift+C' },
      ]),
    });
    expect(liveStatus).toEqual({
      commands: [{ name: 'center-window', description: undefined, shortcut: 'Ctrl+Shift+C' }],
      isLive: true,
    });

    const unavailableStatus = await loadBrowserCommandShortcutsWithStatus(undefined);
    expect(unavailableStatus.isLive).toBe(false);
    expect(unavailableStatus.commands).toEqual(DEFAULT_BROWSER_COMMANDS);

    const errorStatus = await loadBrowserCommandShortcutsWithStatus({
      getAll: vi.fn().mockRejectedValue(new Error('not supported')),
    });
    expect(errorStatus.isLive).toBe(false);
    expect(errorStatus.commands).toEqual(DEFAULT_BROWSER_COMMANDS);
  });

  it('loads macOS Chromium glyph commands and Firefox macOS alias commands and detects conflicts', async () => {
    const macChromiumCommands = await loadBrowserCommandShortcuts({
      getAll: vi.fn().mockResolvedValue([
        { name: 'rotate-window', description: 'Rotate window', shortcut: '⌥⇧R' },
        { name: 'apply-preset-1', description: 'Apply Preset #1', shortcut: '⌘⇧1' },
        { name: 'center-window', description: 'Center window', shortcut: '⌃⌥K' },
        { name: 'unassigned', description: 'Unassigned', shortcut: '' },
      ]),
    });
    expect(macChromiumCommands).toEqual([
      { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
      { name: 'apply-preset-1', description: 'Apply Preset #1', shortcut: 'Meta+Shift+1' },
      { name: 'center-window', description: 'Center window', shortcut: 'Ctrl+Alt+K' },
    ]);

    const firefoxMacCommands = await loadBrowserCommandShortcuts({
      getAll: vi.fn().mockResolvedValue([
        { name: 'rotate-window', description: 'Rotate window', shortcut: 'Command+Shift+R' },
        { name: 'undo-resize', description: 'Undo resize', shortcut: 'MacCtrl+Option+K' },
      ]),
    });
    expect(firefoxMacCommands).toEqual([
      { name: 'rotate-window', description: 'Rotate window', shortcut: 'Meta+Shift+R' },
      { name: 'undo-resize', description: 'Undo resize', shortcut: 'Ctrl+Alt+K' },
    ]);

    const presets = [
      makePreset('p1', 'Rotate', 'Shift+Alt+r'),
      makePreset('p2', 'Cmd One', 'Command+Shift+1'),
      makePreset('p3', 'Duplicate Reordered', 'Option+Shift+R'),
      makePreset('p4', 'Custom', 'Shift+Ctrl+2'),
      makePreset('p5', 'Custom Dup', 'Control+Shift+2'),
    ];

    const diagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: true,
      commands: macChromiumCommands,
    });

    expect(diagnostics.get('p1')?.shortcut).toBe('Alt+Shift+R');
    expect(diagnostics.get('p1')?.status).toBe('conflict');
    expect(diagnostics.get('p1')?.conflict).toEqual({
      kind: 'browser-command',
      command: { name: 'rotate-window', description: 'Rotate window', shortcut: 'Alt+Shift+R' },
    });

    expect(diagnostics.get('p2')?.shortcut).toBe('Meta+Shift+1');
    expect(diagnostics.get('p2')?.status).toBe('conflict');
    expect(diagnostics.get('p2')?.conflict?.kind).toBe('browser-command');

    expect(diagnostics.get('p3')?.status).toBe('conflict');
    expect(diagnostics.get('p3')?.conflict?.kind).toBe('browser-command');

    expect(diagnostics.get('p4')?.status).toBe('active');
    expect(diagnostics.get('p5')?.status).toBe('conflict');
    expect(diagnostics.get('p5')?.conflict).toEqual({
      kind: 'duplicate-preset',
      conflictingPresetId: 'p4',
      conflictingPresetTitle: 'Custom',
    });

    const firefoxDraft = evaluateDraftShortcut('⌘⇧R', presets, {
      editingPresetId: null,
      enablePageShortcuts: true,
      commands: firefoxMacCommands,
    });
    expect(firefoxDraft.shortcut).toBe('Meta+Shift+R');
    expect(firefoxDraft.conflict).toEqual({
      kind: 'browser-command',
      command: { name: 'rotate-window', description: 'Rotate window', shortcut: 'Meta+Shift+R' },
    });
  });

  it('formats localized tooltips cleanly in both en and zh locales', () => {
    const tEn = createTranslator('en');
    const tZh = createTranslator('zh');

    const presets = [
      makePreset('p1', 'Mobile', 'Alt+1'),
      makePreset('p2', 'Tablet', 'Alt+1'),
      makePreset('p3', 'Rotate', 'Alt+Shift+R'),
    ];

    const activeDiagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: true,
      commands: DEFAULT_BROWSER_COMMANDS,
    });
    const disabledDiagnostics = diagnosePresetShortcuts(presets, {
      enablePageShortcuts: false,
      commands: DEFAULT_BROWSER_COMMANDS,
    });

    expect(formatShortcutDiagnosticTooltip('Alt+1', activeDiagnostics.get('p2'), tEn)).toContain(
      'Mobile'
    );
    expect(formatShortcutDiagnosticTooltip('Alt+1', activeDiagnostics.get('p2'), tZh)).toContain(
      'Mobile'
    );

    expect(
      formatShortcutDiagnosticTooltip('Alt+Shift+R', activeDiagnostics.get('p3'), tEn)
    ).toContain('Rotate window');
    expect(
      formatShortcutDiagnosticTooltip('Alt+Shift+R', activeDiagnostics.get('p3'), tZh)
    ).toContain('旋转窗口');

    expect(
      formatShortcutDiagnosticTooltip('Alt+1', disabledDiagnostics.get('p1'), tEn)
    ).toContain('In-page shortcuts are off');
    expect(
      formatShortcutDiagnosticTooltip('Alt+1', disabledDiagnostics.get('p1'), tZh)
    ).toContain('页面内快捷键已关闭');
  });
});
