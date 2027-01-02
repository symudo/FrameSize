import { ext } from '../shared/ext';
import { initializeStorageDefaults, loadAppData } from '../shared/storage';
import type { RuntimeMessage } from '../shared/types';
import {
  applyPreset,
  applyPresetById,
  centerCurrentWindow,
  maximizeWindow,
  reloadActiveTab,
  resetCurrentTabZoom,
  rotateCurrentWindow,
  toggleOverflowHighlight,
  undoResize,
} from './actions';
import { getCurrentDimensions } from './dimensions';
import { BackgroundError } from './errors';
import { applyResize } from './resizeEngine';
import { clearTabAutoZoomOrigin, clearWindowUndoHistory } from './session';
import { resolveWorkArea } from './workArea';

export {
  applyPresetById,
  applyResize,
  BackgroundError,
  getCurrentDimensions,
  resolveWorkArea,
  rotateCurrentWindow,
};

export async function handleMessage(
  message: RuntimeMessage,
  senderWindowId?: number
): Promise<unknown> {
  switch (message.type) {
    case 'GET_CURRENT_DIMENSIONS':
      return getCurrentDimensions(message.screen, false, message.windowId ?? senderWindowId);
    case 'APPLY_RESIZE':
      return applyResize({
        ...message.payload,
        windowId: message.payload.windowId ?? senderWindowId,
      });
    case 'APPLY_PRESET':
      return applyPresetById(
        message.presetId,
        message.screen,
        message.popOut,
        message.windowId ?? senderWindowId
      );
    case 'ROTATE_WINDOW':
      return rotateCurrentWindow(message.screen, message.windowId ?? senderWindowId);
    case 'CENTER_WINDOW':
      return centerCurrentWindow(message.screen, message.windowId ?? senderWindowId);
    case 'RESET_ZOOM':
      return resetCurrentTabZoom(message.screen, message.windowId ?? senderWindowId);
    case 'TOGGLE_OVERFLOW_HIGHLIGHT':
      return toggleOverflowHighlight(message.screen, message.windowId ?? senderWindowId);
    case 'RELOAD_ACTIVE_TAB':
      return reloadActiveTab(message.screen, message.windowId ?? senderWindowId);
    case 'UNDO_RESIZE':
      return undoResize(message.windowId ?? senderWindowId);
    case 'MAXIMIZE_WINDOW':
      return maximizeWindow(message.windowId ?? senderWindowId);
    default:
      return null;
  }
}

ext.runtime.onInstalled.addListener(() => {
  void initializeStorageDefaults();
});

if (ext.tabs?.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId) => {
    void clearTabAutoZoomOrigin(tabId);
  });
}

if (ext.windows?.onRemoved) {
  ext.windows.onRemoved.addListener((windowId) => {
    void clearWindowUndoHistory(windowId);
  });
}

ext.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) {
    return false;
  }
  if (
    message.type === 'QUERY_PAGE_METRICS' ||
    message.type === 'SHOW_TOOLTIP_HINT' ||
    message.type === 'TOGGLE_PAGE_OVERFLOW_HIGHLIGHT'
  ) {
    return false;
  }
  handleMessage(message, sender?.tab?.windowId)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      const errorCode = err instanceof BackgroundError ? err.code : undefined;
      sendResponse(errorCode ? { ok: false, error: msg, errorCode } : { ok: false, error: msg });
    });
  return true;
});

if (ext.commands?.onCommand) {
  ext.commands.onCommand.addListener(async (command, tab) => {
    const windowId = tab?.windowId;
    try {
      if (command === 'rotate-window') {
        await rotateCurrentWindow(undefined, windowId);
        return;
      }
      if (command === 'undo-resize') {
        await undoResize(windowId);
        return;
      }
      if (command === 'center-window') {
        await centerCurrentWindow(undefined, windowId);
        return;
      }
      const match = /^apply-preset-(\d+)$/.exec(command);
      if (match) {
        const index = Number(match[1]) - 1;
        const { presets, settings } = await loadAppData();
        const preset = presets[index];
        if (preset) {
          await applyPreset(preset, { settings, windowId });
        }
      }
    } catch {
      // 快捷键在无可用窗口等极端场景下静默处理
    }
  });
}
