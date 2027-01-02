import { afterEach, describe, expect, it, vi } from 'vitest';

function createDelayedSessionStorage() {
  const store: Record<string, unknown> = {};
  const tick = () => new Promise<void>((r) => setTimeout(r, 5));

  const get = vi.fn().mockImplementation(async (keys?: string | string[]) => {
    await tick();
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = store[k] !== undefined ? structuredClone(store[k]) : undefined;
      return out;
    }
    if (typeof keys === 'string') {
      return { [keys]: store[keys] !== undefined ? structuredClone(store[keys]) : undefined };
    }
    return structuredClone(store);
  });

  const set = vi.fn().mockImplementation(async (items: Record<string, unknown>) => {
    await tick();
    for (const [k, v] of Object.entries(items)) {
      store[k] = structuredClone(v);
    }
  });

  const remove = vi.fn().mockImplementation(async (keys: string | string[]) => {
    await tick();
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      delete store[k];
    }
  });

  const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
  delete g.browser;
  g.chrome = {
    storage: {
      local: { get: vi.fn(), set: vi.fn() },
      session: { get, set, remove },
    },
  };

  return { store, get, set, remove };
}

describe('per-key session storage concurrency and auto-zoom protection', () => {
  afterEach(() => {
    vi.resetModules();
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    delete g.chrome;
    delete g.browser;
  });

  it('isolates per-window undo history and serializes concurrent pushes on the same window', async () => {
    const { store } = createDelayedSessionStorage();
    vi.resetModules();
    const session = await import('../src/background/session');

    // Concurrent pushes on the same window must not overwrite each other
    await Promise.all([
      session.pushUndoSnapshot({ id: 10, width: 800, height: 600, left: 0, top: 0, state: 'normal' } as chrome.windows.Window, 1, 1),
      session.pushUndoSnapshot({ id: 10, width: 1024, height: 768, left: 20, top: 20, state: 'normal' } as chrome.windows.Window, 1, 1),
      session.pushUndoSnapshot({ id: 20, width: 1440, height: 900, left: 50, top: 50, state: 'normal' } as chrome.windows.Window, 2, 1),
    ]);

    const state10 = await session.readSessionState(10, 1);
    const state20 = await session.readSessionState(20, 2);
    expect(state10.undoStack).toHaveLength(2);
    expect(state20.undoStack).toHaveLength(1);

    // Clearing window 20 must not affect window 10
    await session.clearWindowUndoHistory(20);
    expect(store[session.undoWindowKey(20)]).toBeUndefined();
    expect((await session.readSessionState(10)).undoStack).toHaveLength(2);
  });

  it('preserves auto-zoom origin when undoing to an intermediate zoomed step and clears when restored to origin', async () => {
    const { store } = createDelayedSessionStorage();
    vi.resetModules();
    const session = await import('../src/background/session');

    const zKey = session.autoZoomTabKey(77);
    await session.commitSessionChanges({ [zKey]: 1 });

    // Undoing from 0.65 -> 0.80 should NOT clear origin (1)
    await session.clearAutoZoomOriginIfMatches(77, 0.8);
    expect(store[zKey]).toBe(1);

    // Undoing from 0.80 -> 1.00 matches origin (1) and clears it
    await session.clearAutoZoomOriginIfMatches(77, 1);
    expect(store[zKey]).toBeUndefined();
  });

  it('deduplicates consecutive snapshots and evicts oldest entries past MAX_HISTORY_PER_WINDOW', async () => {
    createDelayedSessionStorage();
    vi.resetModules();
    const session = await import('../src/background/session');

    // Window without an id is ignored
    const noIdResult = session.appendUndoSnapshotToStack(
      [],
      { width: 800, height: 600, left: 0, top: 0, state: 'normal' } as chrome.windows.Window,
      1,
      1
    );
    expect(noIdResult).toEqual({ nextStack: [], changed: false, canUndo: false });

    // Append initial snapshot
    const win1 = {
      id: 1,
      width: 800,
      height: 600,
      left: 10,
      top: 20,
      state: 'normal',
    } as chrome.windows.Window;
    const first = session.appendUndoSnapshotToStack([], win1, 101, 1);
    expect(first.changed).toBe(true);
    expect(first.canUndo).toBe(true);
    expect(first.nextStack).toHaveLength(1);

    // Consecutive identical snapshot does not append
    const dup = session.appendUndoSnapshotToStack(first.nextStack, win1, 101, 1);
    expect(dup.changed).toBe(false);
    expect(dup.canUndo).toBe(true);
    expect(dup.nextStack).toBe(first.nextStack);

    // Pushing entries beyond MAX_HISTORY_PER_WINDOW (10) evicts the oldest items
    let stack = first.nextStack;
    for (let i = 1; i < session.MAX_HISTORY_PER_WINDOW + 2; i++) {
      const res = session.appendUndoSnapshotToStack(
        stack,
        {
          id: 1,
          width: 800 + i * 10,
          height: 600 + i * 10,
          left: 10 + i,
          top: 20 + i,
          state: 'normal',
        } as chrome.windows.Window,
        101,
        1
      );
      expect(res.changed).toBe(true);
      stack = res.nextStack;
    }

    expect(stack).toHaveLength(session.MAX_HISTORY_PER_WINDOW);
    // Oldest two entries (width 800 and 810) were evicted; oldest remaining is width 820
    expect(stack[0].width).toBe(820);
    expect(stack[stack.length - 1].width).toBe(800 + (session.MAX_HISTORY_PER_WINDOW + 1) * 10);
  });

  it('pops undo snapshots in LIFO order, removes the session key when empty, and returns null on an empty stack', async () => {
    const { store, remove } = createDelayedSessionStorage();
    vi.resetModules();
    const session = await import('../src/background/session');

    // Empty stack returns null without touching storage.remove
    expect(await session.popUndoSnapshot(42)).toBeNull();
    expect(remove).not.toHaveBeenCalled();

    const key = session.undoWindowKey(42);
    await session.pushUndoSnapshot(
      { id: 42, width: 800, height: 600, left: 0, top: 0, state: 'normal' } as chrome.windows.Window,
      11,
      1
    );
    await session.pushUndoSnapshot(
      { id: 42, width: 1280, height: 720, left: 40, top: 30, state: 'normal' } as chrome.windows.Window,
      11,
      0.8
    );

    // First pop returns the most recent snapshot (LIFO) and keeps the remaining entry
    const popped1 = await session.popUndoSnapshot(42);
    expect(popped1).toEqual({
      width: 1280,
      height: 720,
      left: 40,
      top: 30,
      state: 'normal',
      tabId: 11,
      zoom: 0.8,
    });
    expect(store[key]).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();

    // Second pop empties the stack and deletes the session key
    const popped2 = await session.popUndoSnapshot(42);
    expect(popped2).toEqual({
      width: 800,
      height: 600,
      left: 0,
      top: 0,
      state: 'normal',
      tabId: 11,
      zoom: 1,
    });
    expect(remove).toHaveBeenCalledWith([key]);
    expect(store[key]).toBeUndefined();

    // Subsequent pop on now-empty stack returns null
    expect(await session.popUndoSnapshot(42)).toBeNull();
  });
});
