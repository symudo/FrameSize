import { MIN_WINDOW_SIZE } from './geometry';
import type { Preset } from './types';

export function generatePresetId(): string {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7).padEnd(5, '0')}`;
}

export function formatPresetDimensions(
  width: number | null,
  height: number | null,
  autoLabel = 'Auto'
): string {
  return `${width ?? autoLabel} × ${height ?? autoLabel}`;
}

export function formatPresetDisplayTitle(
  preset: Pick<Preset, 'title' | 'width' | 'height'>,
  autoLabel = 'Auto'
): string {
  if (preset.title === formatPresetDimensions(preset.width, preset.height)) {
    return formatPresetDimensions(preset.width, preset.height, autoLabel);
  }
  return preset.title;
}

export function parseDimensionInputs(
  widthRaw: string,
  heightRaw: string
): { width: number | null; height: number | null } | null {
  const wTrimmed = widthRaw.trim();
  const hTrimmed = heightRaw.trim();
  const w = wTrimmed ? Number(wTrimmed) : null;
  const h = hTrimmed ? Number(hTrimmed) : null;

  if (w === null && h === null) return null;
  if (
    (w !== null && (!Number.isFinite(w) || w < MIN_WINDOW_SIZE)) ||
    (h !== null && (!Number.isFinite(h) || h < MIN_WINDOW_SIZE))
  ) {
    return null;
  }

  return {
    width: w !== null ? Math.round(w) : null,
    height: h !== null ? Math.round(h) : null,
  };
}
