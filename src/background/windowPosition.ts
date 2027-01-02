import { ext } from '../shared/ext';
import { computeWindowPosition } from '../shared/geometry';
import type { ResizePayload, ScreenWorkArea } from '../shared/types';
import { sleep } from './tabBridge';

/**
 * 退出最大化/全屏态并轮询确认窗口真正落定为 normal 态，
 * 避免 Chrome 159+ 在恢复动画未完成时忽略随后传入的 left/top 导致窗口落回 (0, 0)。
 */
export async function ensureNormalWindowState(win: chrome.windows.Window): Promise<void> {
  if (win.id === undefined || !win.state || win.state === 'normal') {
    return;
  }
  await ext.windows.update(win.id, { state: 'normal' });
  for (let i = 0; i < 20; i++) {
    await sleep(30);
    try {
      const check = await ext.windows.get(win.id);
      if (check.state === 'normal') {
        await sleep(25);
        return;
      }
    } catch {
      return;
    }
  }
}

/**
 * 在 resize + move 完成后复验窗口真实位置；
 * 若浏览器因同帧尺寸变化吞掉坐标（例如归零到左上角 0,0）或尺寸被系统轻微钳制，
 * 按窗口实际尺寸重算目标坐标并单独补发一次纯定位 update({ left, top })。
 */
export async function verifyAndCorrectPosition(
  windowId: number,
  alignment: ResizePayload['alignment'],
  workArea: ScreenWorkArea | undefined,
  customPos: { left?: number; top?: number }
): Promise<chrome.windows.Window> {
  await sleep(55);
  let actualWin = await ext.windows.get(windowId);
  if (!alignment || alignment === 'keep') {
    return actualWin;
  }

  const expectedPos = computeWindowPosition(
    alignment,
    actualWin.width ?? 0,
    actualWin.height ?? 0,
    workArea,
    customPos
  );
  if (!expectedPos) {
    return actualWin;
  }

  const dx = Math.abs((actualWin.left ?? 0) - expectedPos.left);
  const dy = Math.abs((actualWin.top ?? 0) - expectedPos.top);
  if (dx > 4 || dy > 4) {
    actualWin = await ext.windows.update(windowId, {
      left: expectedPos.left,
      top: expectedPos.top,
    });
    await sleep(35);
    const recheck = await ext.windows.get(windowId);
    const rdx = Math.abs((recheck.left ?? 0) - expectedPos.left);
    const rdy = Math.abs((recheck.top ?? 0) - expectedPos.top);
    if ((rdx > 4 || rdy > 4) && recheck.width && recheck.height) {
      actualWin = await ext.windows.update(windowId, {
        left: expectedPos.left,
        top: expectedPos.top,
        width: recheck.width,
        height: recheck.height,
      });
    } else {
      actualWin = recheck;
    }
  }
  return actualWin;
}
