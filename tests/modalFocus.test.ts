import { describe, expect, it } from 'vitest';
import {
  getFocusableElements,
  getTabTrapTarget,
  isElementVisible,
  resolveRestoreFocusTarget,
  type FocusableElementLike,
} from '../src/options/modalFocus';

interface MockElement extends FocusableElementLike {
  id: string;
  isConnected: boolean;
  hidden: boolean;
  classes: Set<string>;
  classList: { contains(token: string): boolean };
  parentElement: MockElement | null;
}

function makeEl(
  id: string,
  options: { hidden?: boolean; classes?: string[]; parent?: MockElement | null; connected?: boolean } = {}
): MockElement {
  const classes = new Set(options.classes ?? []);
  return {
    id,
    isConnected: options.connected ?? true,
    hidden: options.hidden ?? false,
    classes,
    classList: {
      contains: (token: string) => classes.has(token),
    },
    parentElement: options.parent ?? null,
  };
}

describe('modalFocus', () => {
  it('wraps Tab from last focusable element to first and allows native Tab in between', () => {
    const first = makeEl('f-title');
    const middle = makeEl('f-width');
    const last = makeEl('btn-save-modal');
    const focusables = [first, middle, last];

    expect(getTabTrapTarget(focusables, last, false)).toBe(first);
    expect(getTabTrapTarget(focusables, first, false)).toBeNull();
    expect(getTabTrapTarget(focusables, middle, false)).toBeNull();
  });

  it('wraps Shift+Tab from first focusable element to last and allows native Shift+Tab in between', () => {
    const first = makeEl('f-title');
    const middle = makeEl('f-width');
    const last = makeEl('btn-save-modal');
    const focusables = [first, middle, last];

    expect(getTabTrapTarget(focusables, first, true)).toBe(last);
    expect(getTabTrapTarget(focusables, last, true)).toBeNull();
    expect(getTabTrapTarget(focusables, middle, true)).toBeNull();
  });

  it('recovers focus inside the modal if activeElement is outside (e.g. document.body)', () => {
    const first = makeEl('f-title');
    const last = makeEl('btn-save-modal');
    const body = makeEl('body');
    const focusables = [first, last];

    expect(getTabTrapTarget(focusables, body, false)).toBe(first);
    expect(getTabTrapTarget(focusables, body, true)).toBe(last);
    expect(getTabTrapTarget(focusables, null, false)).toBe(first);
    expect(getTabTrapTarget([], body, false)).toBeNull();
  });

  it('excludes hidden #custom-pos-fields inputs when .hidden is set and includes them when visible', () => {
    const modal = makeEl('modal');
    const title = makeEl('f-title', { parent: modal });
    const customPosRow = makeEl('custom-pos-fields', { classes: ['field-row', 'hidden'], parent: modal });
    const leftField = makeEl('field-left', { parent: customPosRow });
    const leftInput = makeEl('f-left', { parent: leftField });
    const topField = makeEl('field-top', { parent: customPosRow });
    const topInput = makeEl('f-top', { parent: topField });
    const saveBtn = makeEl('btn-save-modal', { parent: modal });

    const container = {
      querySelectorAll: () => [title, leftInput, topInput, saveBtn],
    };

    expect(isElementVisible(leftInput)).toBe(false);
    expect(getFocusableElements(container).map((el) => el.id)).toEqual(['f-title', 'btn-save-modal']);

    customPosRow.classes.delete('hidden');
    expect(isElementVisible(leftInput)).toBe(true);
    expect(getFocusableElements(container).map((el) => el.id)).toEqual([
      'f-title',
      'f-left',
      'f-top',
      'btn-save-modal',
    ]);
  });

  it('restores focus to connected trigger, re-queried row edit button, or fallback button', () => {
    const addBtn = makeEl('btn-add-preset', { connected: true });
    const connectedEditBtn = makeEl('edit-p1', { connected: true });
    const detachedEditBtn = makeEl('edit-p1-old', { connected: false });
    const rerenderedEditBtn = makeEl('edit-p1-new', { connected: true });

    // Connected trigger is preferred
    expect(
      resolveRestoreFocusTarget({
        trigger: connectedEditBtn,
        editedPresetId: 'p1',
        findRowEditButton: () => rerenderedEditBtn,
        fallback: addBtn,
      })
    ).toBe(connectedEditBtn);

    // Detached trigger after renderPresetTable() falls back to re-queried row edit button
    expect(
      resolveRestoreFocusTarget({
        trigger: detachedEditBtn,
        editedPresetId: 'p1',
        findRowEditButton: (id) => (id === 'p1' ? rerenderedEditBtn : null),
        fallback: addBtn,
      })
    ).toBe(rerenderedEditBtn);

    // Missing row edit button falls back to #btn-add-preset
    expect(
      resolveRestoreFocusTarget({
        trigger: detachedEditBtn,
        editedPresetId: 'p-deleted',
        findRowEditButton: () => null,
        fallback: addBtn,
      })
    ).toBe(addBtn);

    // Adding a new preset with no trigger falls back to #btn-add-preset
    expect(
      resolveRestoreFocusTarget({
        trigger: null,
        editedPresetId: null,
        findRowEditButton: () => null,
        fallback: addBtn,
      })
    ).toBe(addBtn);
  });
});
