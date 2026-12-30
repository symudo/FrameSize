import { describe, expect, it } from 'vitest';
import {
  createPresetFromCatalogDevice,
  DEVICE_CATALOG,
  filterCatalogDevices,
  filterPresets,
  isCatalogDeviceAdded,
  normalizeSearchQuery,
} from '../src/shared/catalog';
import { DEFAULT_PRESETS } from '../src/shared/defaults';
import { sanitizePreset } from '../src/shared/storage';
import type { DeviceType } from '../src/shared/types';

describe('DEVICE_CATALOG integrity', () => {
  it('defines at least 30 unique, valid device profiles across all four categories', () => {
    expect(DEVICE_CATALOG.length).toBeGreaterThanOrEqual(30);

    const ids = new Set<string>();
    const categories = new Set<DeviceType>();

    for (const device of DEVICE_CATALOG) {
      expect(ids.has(device.id)).toBe(false);
      ids.add(device.id);
      expect(device.title.trim().length).toBeGreaterThan(0);
      expect(device.brand.trim().length).toBeGreaterThan(0);
      expect(device.width).toBeGreaterThanOrEqual(200);
      expect(device.height).toBeGreaterThanOrEqual(200);
      categories.add(device.icon);
    }

    expect(categories).toEqual(new Set<DeviceType>(['mobile', 'tablet', 'laptop', 'desktop']));
  });

  it('includes required device families (iPhone, iPad, Pixel, Galaxy, Surface, MacBook, 1080p, 1440p, 4K)', () => {
    expect(filterCatalogDevices(DEVICE_CATALOG, 'iphone').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, 'ipad').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, 'pixel').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, 'galaxy').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, 'surface').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, 'macbook').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, '1920x1080').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, '2560x1440').length).toBeGreaterThan(0);
    expect(filterCatalogDevices(DEVICE_CATALOG, '3840x2160').length).toBeGreaterThan(0);
  });
});

describe('catalog search and category filtering', () => {
  it('normalizes dimension separators consistently', () => {
    expect(normalizeSearchQuery('393 × 852')).toBe('393x852');
    expect(normalizeSearchQuery('  393 X 852  ')).toBe('393x852');
    expect(normalizeSearchQuery('1440 * 900')).toBe('1440x900');
  });

  it('filters catalog by device name, brand keyword, and dimension strings', () => {
    const pixelMatches = filterCatalogDevices(DEVICE_CATALOG, 'pixel', 'all');
    expect(pixelMatches.length).toBeGreaterThan(0);
    expect(pixelMatches.every((d) => d.brand === 'Google')).toBe(true);

    const exactDim = filterCatalogDevices(DEVICE_CATALOG, '393x852', 'all');
    expect(exactDim.some((d) => d.width === 393 && d.height === 852)).toBe(true);

    const spacedDim = filterCatalogDevices(DEVICE_CATALOG, '393 × 852', 'all');
    expect(spacedDim).toEqual(exactDim);

    const singleDim = filterCatalogDevices(DEVICE_CATALOG, '1440', 'all');
    expect(singleDim.some((d) => d.width === 1440 || d.height === 1440)).toBe(true);
  });

  it('filters catalog by category chip combined with search query', () => {
    const tablets = filterCatalogDevices(DEVICE_CATALOG, '', 'tablet');
    expect(tablets.length).toBeGreaterThan(0);
    expect(tablets.every((d) => d.icon === 'tablet')).toBe(true);

    const desktop1440 = filterCatalogDevices(DEVICE_CATALOG, '1440', 'desktop');
    expect(desktop1440.length).toBeGreaterThan(0);
    expect(desktop1440.every((d) => d.icon === 'desktop')).toBe(true);

    const noMatch = filterCatalogDevices(DEVICE_CATALOG, 'pixel', 'desktop');
    expect(noMatch).toEqual([]);
  });
});

describe('popup preset filtering', () => {
  it('filters saved presets by title, category, and width/height without mutating order', () => {
    const originalIds = DEFAULT_PRESETS.map((p) => p.id);

    const mobileOnly = filterPresets(DEFAULT_PRESETS, '', 'mobile');
    expect(mobileOnly.length).toBeGreaterThan(0);
    expect(mobileOnly.every((p) => p.icon === 'mobile')).toBe(true);

    const byDim = filterPresets(DEFAULT_PRESETS, '393x852', 'all');
    expect(byDim).toHaveLength(1);
    expect(byDim[0].id).toBe('mobile-pro');

    const bySingleDim = filterPresets(DEFAULT_PRESETS, '1440', 'all');
    expect(bySingleDim.some((p) => p.width === 1440)).toBe(true);

    const byTitleAndCategory = filterPresets(DEFAULT_PRESETS, 'ipad', 'tablet');
    expect(byTitleAndCategory.length).toBeGreaterThan(0);
    expect(byTitleAndCategory.every((p) => p.icon === 'tablet')).toBe(true);

    expect(filterPresets(DEFAULT_PRESETS, 'nonexistent-device', 'all')).toEqual([]);
    expect(DEFAULT_PRESETS.map((p) => p.id)).toEqual(originalIds);
  });
});

describe('catalog to preset conversion and duplicate detection', () => {
  it('converts a catalog device to a valid Preset and detects Added state', () => {
    const pixel = DEVICE_CATALOG.find((d) => d.id === 'cat-pixel-7');
    expect(pixel).toBeDefined();

    expect(isCatalogDeviceAdded(pixel!, DEFAULT_PRESETS)).toBe(false);

    const preset = createPresetFromCatalogDevice(pixel!, DEFAULT_PRESETS);
    expect(sanitizePreset(preset)).toEqual(preset);
    expect(isCatalogDeviceAdded(pixel!, [...DEFAULT_PRESETS, preset])).toBe(true);

    // Different device with same dimensions (412x915) should not be falsely marked Added
    const s24Ultra = DEVICE_CATALOG.find((d) => d.id === 'cat-galaxy-s24-ultra');
    expect(s24Ultra).toBeDefined();
    expect(isCatalogDeviceAdded(s24Ultra!, [...DEFAULT_PRESETS, preset])).toBe(false);
  });
});
