import { describe, expect, it } from 'vitest';
import { MIN_WINDOW_SIZE } from '../src/shared/geometry';
import {
  formatPresetDimensions,
  formatPresetDisplayTitle,
  generatePresetId,
  parseDimensionInputs,
} from '../src/shared/presets';

describe('presets helpers', () => {
  it('generates preset IDs matching p_{timestamp}_{5-char-rand} format', () => {
    const id1 = generatePresetId();
    const id2 = generatePresetId();

    expect(id1).toMatch(/^p_[0-9a-z]+_[0-9a-z]{5}$/);
    expect(id2).toMatch(/^p_[0-9a-z]+_[0-9a-z]{5}$/);
    expect(id1).not.toBe(id2);
  });

  it('formats nullable preset dimensions with Auto fallbacks and supports localized auto labels', () => {
    expect(formatPresetDimensions(1440, 900)).toBe('1440 × 900');
    expect(formatPresetDimensions(390, null)).toBe('390 × Auto');
    expect(formatPresetDimensions(null, 844)).toBe('Auto × 844');
    expect(formatPresetDimensions(null, null)).toBe('Auto × Auto');
    expect(formatPresetDimensions(390, null, '自动')).toBe('390 × 自动');
    expect(formatPresetDimensions(null, 844, '自动')).toBe('自动 × 844');
    expect(formatPresetDimensions(null, null, '自动')).toBe('自动 × 自动');
  });

  it('localizes canonical auto-generated preset titles while preserving custom titles', () => {
    expect(
      formatPresetDisplayTitle({ title: '390 × Auto', width: 390, height: null }, '自动')
    ).toBe('390 × 自动');
    expect(
      formatPresetDisplayTitle({ title: 'Auto × 900', width: null, height: 900 }, '自动')
    ).toBe('自动 × 900');
    expect(
      formatPresetDisplayTitle({ title: 'Mobile Auto', width: 390, height: null }, '自动')
    ).toBe('Mobile Auto');
  });

  it('parses and validates dimension inputs against MIN_WINDOW_SIZE', () => {
    expect(parseDimensionInputs('1280', '720')).toEqual({ width: 1280, height: 720 });
    expect(parseDimensionInputs(' 1280.6 ', ' 720.4 ')).toEqual({ width: 1281, height: 720 });
    expect(parseDimensionInputs(String(MIN_WINDOW_SIZE), '')).toEqual({
      width: MIN_WINDOW_SIZE,
      height: null,
    });
    expect(parseDimensionInputs('', String(MIN_WINDOW_SIZE))).toEqual({
      width: null,
      height: MIN_WINDOW_SIZE,
    });

    expect(parseDimensionInputs('', '')).toBeNull();
    expect(parseDimensionInputs('   ', '   ')).toBeNull();
    expect(parseDimensionInputs(String(MIN_WINDOW_SIZE - 1), '800')).toBeNull();
    expect(parseDimensionInputs('800', String(MIN_WINDOW_SIZE - 1))).toBeNull();
    expect(parseDimensionInputs('-300', '800')).toBeNull();
    expect(parseDimensionInputs('abc', '800')).toBeNull();
    expect(parseDimensionInputs('Infinity', '800')).toBeNull();
  });
});
