import { DEFAULT_OVERHEAD } from '../shared/defaults';
import { getSessionStorage } from '../shared/ext';
import { isValidWorkArea } from '../shared/geometry';
import type { FrameOverhead, ScreenWorkArea, WindowSnapshot } from '../shared/types';

export const SESSION_OVERHEAD_KEY = 'framesize_overhead_cache';
export const SESSION_SCREEN_KEY = 'framesize_screen_cache';
export const MAX_HISTORY_PER_WINDOW = 10;

export function undoWindowKey(windowId: number): string {
  return `framesize_undo_win_${windowId}`;
}

export function autoZoomTabKey(tabId: number): string {
  return `framesize_auto_zoom_tab_${tabId}`;
}

export interface SessionState {
  overhead: FrameOverhead;
  hasOverhead: boolean;
  screen?: ScreenWorkArea;
  undoStack: WindowSnapshot[];
  autoZoomOrigin?: number;
}

class KeyedAsyncLock {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    this.tails.set(key, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}

const sessionLock = new KeyedAsyncLock();

async function removeSessionKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const store = getSessionStorage();
  try {
    if (typeof store.remove === 'function') {
      await store.remove(keys);
    } else {
      const nullPatch: Record<string, undefined> = {};
      for (const k of keys) nullPatch[k] = undefined;
      await store.set(nullPatch);
    }
  } catch {
    // ignore
  }
}

export async function readSessionState(windowId?: number, tabId?: number): Promise<SessionState> {
  const keys: string[] = [SESSION_OVERHEAD_KEY, SESSION_SCREEN_KEY];
  const uKey = windowId !== undefined ? undoWindowKey(windowId) : null;
  const zKey = tabId !== undefined ? autoZoomTabKey(tabId) : null;
  if (uKey) keys.push(uKey);
  if (zKey) keys.push(zKey);

  try {
    const store = await getSessionStorage().get(keys);
    const rawOverhead = store[SESSION_OVERHEAD_KEY] as FrameOverhead | undefined;
    const hasOverhead =
      Boolean(rawOverhead) &&
      typeof rawOverhead?.dx === 'number' &&
      typeof rawOverhead?.dy === 'number';
    const rawScreen = store[SESSION_SCREEN_KEY] as ScreenWorkArea | undefined;
    const rawStack = uKey ? store[uKey] : undefined;
    const rawZoom = zKey ? store[zKey] : undefined;

    return {
      overhead: hasOverhead && rawOverhead ? rawOverhead : { ...DEFAULT_OVERHEAD },
      hasOverhead,
      screen: isValidWorkArea(rawScreen) ? rawScreen : undefined,
      undoStack: Array.isArray(rawStack) ? [...(rawStack as WindowSnapshot[])] : [],
      autoZoomOrigin: typeof rawZoom === 'number' && Number.isFinite(rawZoom) ? rawZoom : undefined,
    };
  } catch {
    return {
      overhead: { ...DEFAULT_OVERHEAD },
      hasOverhead: false,
      screen: undefined,
      undoStack: [],
      autoZoomOrigin: undefined,
    };
  }
}

export async function commitSessionChanges(
  updates: Record<string, unknown>,
  removals: string[] = []
): Promise<void> {
  const tasks: Promise<void>[] = [];
  if (Object.keys(updates).length > 0) {
    tasks.push(
      getSessionStorage()
        .set(updates)
        .catch(() => {})
    );
  }
  if (removals.length > 0) {
    tasks.push(removeSessionKeys(removals));
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

export function appendUndoSnapshotToStack(
  stack: WindowSnapshot[],
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): { nextStack: WindowSnapshot[]; changed: boolean; canUndo: boolean } {
  if (win.id === undefined) {
    return { nextStack: stack, changed: false, canUndo: stack.length > 0 };
  }
  const snapshot: WindowSnapshot = {
    width: win.width ?? 1280,
    height: win.height ?? 800,
    left: win.left ?? 0,
    top: win.top ?? 0,
    state: win.state ?? 'normal',
    tabId,
    zoom,
  };
  const last = stack[stack.length - 1];
  if (
    last &&
    last.width === snapshot.width &&
    last.height === snapshot.height &&
    last.left === snapshot.left &&
    last.top === snapshot.top &&
    last.state === snapshot.state &&
    last.zoom === snapshot.zoom
  ) {
    return { nextStack: stack, changed: false, canUndo: stack.length > 0 };
  }
  const nextStack = [...stack, snapshot];
  if (nextStack.length > MAX_HISTORY_PER_WINDOW) {
    nextStack.shift();
  }
  return { nextStack, changed: true, canUndo: nextStack.length > 0 };
}

export async function pushUndoSnapshot(
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): Promise<void> {
  if (win.id === undefined) return;
  const key = undoWindowKey(win.id);
  await sessionLock.run(key, async () => {
    try {
      const store = await getSessionStorage().get(key);
      const current = Array.isArray(store[key]) ? (store[key] as WindowSnapshot[]) : [];
      const { nextStack, changed } = appendUndoSnapshotToStack(current, win, tabId, zoom);
      if (!changed) return;
      await getSessionStorage().set({ [key]: nextStack });
    } catch {
      // ignore
    }
  });
}

export async function popUndoSnapshot(windowId: number): Promise<WindowSnapshot | null> {
  const key = undoWindowKey(windowId);
  return sessionLock.run(key, async () => {
    try {
      const store = await getSessionStorage().get(key);
      const stack = Array.isArray(store[key]) ? [...(store[key] as WindowSnapshot[])] : [];
      const snap = stack.pop() ?? null;
      if (!snap) return null;
      if (stack.length === 0) {
        await removeSessionKeys([key]);
      } else {
        await getSessionStorage().set({ [key]: stack });
      }
      return snap;
    } catch {
      return null;
    }
  });
}

export async function clearWindowUndoHistory(windowId: number): Promise<void> {
  const key = undoWindowKey(windowId);
  await sessionLock.run(key, async () => {
    await removeSessionKeys([key]);
  });
}

export async function clearTabAutoZoomOrigin(tabId: number): Promise<void> {
  const key = autoZoomTabKey(tabId);
  await sessionLock.run(key, async () => {
    await removeSessionKeys([key]);
  });
}

export async function clearAutoZoomOriginIfMatches(
  tabId: number,
  restoredZoom: number
): Promise<void> {
  const key = autoZoomTabKey(tabId);
  await sessionLock.run(key, async () => {
    try {
      const store = await getSessionStorage().get(key);
      const saved = store[key];
      if (typeof saved === 'number' && Math.abs(saved - restoredZoom) <= 0.005) {
        await removeSessionKeys([key]);
      }
    } catch {
      // ignore
    }
  });
}
