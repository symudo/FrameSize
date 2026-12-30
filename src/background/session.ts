import { getSessionStorage } from '../shared/ext';
import type { WindowSnapshot } from '../shared/types';
import { KeyedAsyncLock } from './concurrency';

export const AUTO_ZOOM_KEY_PREFIX = 'framesize_auto_zoom_tab_';
export const UNDO_HISTORY_KEY_PREFIX = 'framesize_undo_win_';
export const MAX_HISTORY_PER_WINDOW = 10;

const ZOOM_MATCH_EPSILON = 0.005;
const sessionKeyLock = new KeyedAsyncLock();

export function getAutoZoomKey(tabId: number): string {
  return `${AUTO_ZOOM_KEY_PREFIX}${tabId}`;
}

export function getUndoHistoryKey(windowId: number): string {
  return `${UNDO_HISTORY_KEY_PREFIX}${windowId}`;
}

async function readAutoZoomOriginRaw(key: string): Promise<number | null> {
  try {
    const store = await getSessionStorage().get(key);
    const val = store[key];
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

async function readUndoStackRaw(key: string): Promise<WindowSnapshot[]> {
  try {
    const store = await getSessionStorage().get(key);
    const stack = store[key];
    return Array.isArray(stack) ? (stack as WindowSnapshot[]) : [];
  } catch {
    return [];
  }
}

export async function saveAutoZoomOrigin(tabId: number, originalZoom: number): Promise<void> {
  const key = getAutoZoomKey(tabId);
  await sessionKeyLock.run(key, async () => {
    const existing = await readAutoZoomOriginRaw(key);
    if (existing !== null) return;
    try {
      await getSessionStorage().set({ [key]: originalZoom });
    } catch {
      // ignore
    }
  });
}

export async function popAutoZoomOrigin(tabId: number): Promise<number | null> {
  const key = getAutoZoomKey(tabId);
  return sessionKeyLock.run(key, async () => {
    const prev = await readAutoZoomOriginRaw(key);
    if (prev === null) return null;
    try {
      await getSessionStorage().remove(key);
    } catch {
      // ignore
    }
    return prev;
  });
}

/**
 * Clears the saved auto-zoom origin for a tab only when the restored zoom
 * matches that origin (within epsilon), preserving the original zoom across
 * intermediate undo steps.
 */
export async function clearAutoZoomOriginIfMatches(
  tabId: number,
  restoredZoom: number
): Promise<boolean> {
  const key = getAutoZoomKey(tabId);
  return sessionKeyLock.run(key, async () => {
    const origin = await readAutoZoomOriginRaw(key);
    if (origin === null || Math.abs(origin - restoredZoom) > ZOOM_MATCH_EPSILON) {
      return false;
    }
    try {
      await getSessionStorage().remove(key);
    } catch {
      // ignore
    }
    return true;
  });
}

export async function removeAutoZoomOrigin(tabId: number): Promise<void> {
  const key = getAutoZoomKey(tabId);
  await sessionKeyLock.run(key, async () => {
    try {
      await getSessionStorage().remove(key);
    } catch {
      // ignore
    }
  });
}

export async function pushUndoSnapshot(
  win: chrome.windows.Window,
  tabId?: number,
  zoom?: number
): Promise<void> {
  if (win.id === undefined) return;
  const snapshot: WindowSnapshot = {
    width: win.width ?? 1280,
    height: win.height ?? 800,
    left: win.left ?? 0,
    top: win.top ?? 0,
    state: win.state ?? 'normal',
    tabId,
    zoom,
  };
  const key = getUndoHistoryKey(win.id);
  await sessionKeyLock.run(key, async () => {
    const stack = await readUndoStackRaw(key);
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
      return;
    }
    stack.push(snapshot);
    if (stack.length > MAX_HISTORY_PER_WINDOW) {
      stack.shift();
    }
    try {
      await getSessionStorage().set({ [key]: stack });
    } catch {
      // ignore
    }
  });
}

export async function popUndoSnapshot(windowId: number): Promise<WindowSnapshot | null> {
  const key = getUndoHistoryKey(windowId);
  return sessionKeyLock.run(key, async () => {
    const stack = await readUndoStackRaw(key);
    const snap = stack.pop() ?? null;
    if (snap === null) return null;
    try {
      if (stack.length === 0) {
        await getSessionStorage().remove(key);
      } else {
        await getSessionStorage().set({ [key]: stack });
      }
    } catch {
      // ignore
    }
    return snap;
  });
}

export async function hasUndoHistory(windowId?: number): Promise<boolean> {
  if (windowId === undefined) return false;
  const stack = await readUndoStackRaw(getUndoHistoryKey(windowId));
  return stack.length > 0;
}

export async function removeUndoHistory(windowId: number): Promise<void> {
  const key = getUndoHistoryKey(windowId);
  await sessionKeyLock.run(key, async () => {
    try {
      await getSessionStorage().remove(key);
    } catch {
      // ignore
    }
  });
}
