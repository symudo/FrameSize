import type { DeviceType, Preset, ResizeTarget } from './types';

export type CatalogCategory = 'all' | DeviceType;

export interface CatalogDevice {
  readonly id: string;
  readonly title: string;
  readonly brand: string;
  readonly width: number;
  readonly height: number;
  readonly icon: DeviceType;
  readonly target: ResizeTarget;
  readonly keywords?: readonly string[];
}

export const CATALOG_CATEGORIES: readonly CatalogCategory[] = [
  'all',
  'mobile',
  'tablet',
  'laptop',
  'desktop',
];

export const DEVICE_CATALOG: readonly CatalogDevice[] = [
  // Mobile — Apple iPhone
  {
    id: 'cat-iphone-se',
    title: 'iPhone SE (3rd gen)',
    brand: 'Apple',
    width: 375,
    height: 667,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone', 'small', 'compact'],
  },
  {
    id: 'cat-iphone-14',
    title: 'iPhone 14',
    brand: 'Apple',
    width: 390,
    height: 844,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone', 'iphone 13'],
  },
  {
    id: 'cat-iphone-15-pro',
    title: 'iPhone 15 / 15 Pro',
    brand: 'Apple',
    width: 393,
    height: 852,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone', 'iphone 16', 'dynamic island'],
  },
  {
    id: 'cat-iphone-16-pro',
    title: 'iPhone 16 Pro',
    brand: 'Apple',
    width: 402,
    height: 874,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone'],
  },
  {
    id: 'cat-iphone-15-pro-max',
    title: 'iPhone 15 Pro Max',
    brand: 'Apple',
    width: 430,
    height: 932,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone', 'plus', 'large'],
  },
  {
    id: 'cat-iphone-16-pro-max',
    title: 'iPhone 16 Pro Max',
    brand: 'Apple',
    width: 440,
    height: 956,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['ios', 'phone', 'large'],
  },

  // Mobile — Google Pixel
  {
    id: 'cat-pixel-7',
    title: 'Google Pixel 7',
    brand: 'Google',
    width: 412,
    height: 915,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 'pixel 8'],
  },
  {
    id: 'cat-pixel-8-pro',
    title: 'Google Pixel 8 Pro',
    brand: 'Google',
    width: 448,
    height: 998,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 'large'],
  },
  {
    id: 'cat-pixel-9',
    title: 'Google Pixel 9',
    brand: 'Google',
    width: 412,
    height: 924,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone'],
  },
  {
    id: 'cat-pixel-9-pro',
    title: 'Google Pixel 9 Pro',
    brand: 'Google',
    width: 427,
    height: 952,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone'],
  },

  // Mobile — Samsung Galaxy & Other Android
  {
    id: 'cat-galaxy-s24',
    title: 'Samsung Galaxy S24',
    brand: 'Samsung',
    width: 360,
    height: 780,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 's23', 'compact'],
  },
  {
    id: 'cat-galaxy-s24-plus',
    title: 'Samsung Galaxy S24+',
    brand: 'Samsung',
    width: 384,
    height: 832,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 'plus'],
  },
  {
    id: 'cat-galaxy-s24-ultra',
    title: 'Samsung Galaxy S24 Ultra',
    brand: 'Samsung',
    width: 412,
    height: 915,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 's23 ultra', 'large'],
  },
  {
    id: 'cat-galaxy-a54',
    title: 'Samsung Galaxy A54',
    brand: 'Samsung',
    width: 360,
    height: 800,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 'midrange'],
  },
  {
    id: 'cat-galaxy-z-fold5-cover',
    title: 'Samsung Galaxy Z Fold5 (Cover)',
    brand: 'Samsung',
    width: 344,
    height: 882,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone', 'foldable', 'narrow'],
  },
  {
    id: 'cat-oneplus-12',
    title: 'OnePlus 12',
    brand: 'OnePlus',
    width: 412,
    height: 919,
    icon: 'mobile',
    target: 'viewport',
    keywords: ['android', 'phone'],
  },

  // Tablet — Apple iPad, Samsung Galaxy Tab, Microsoft Surface
  {
    id: 'cat-ipad-mini',
    title: 'iPad Mini (6th gen)',
    brand: 'Apple',
    width: 744,
    height: 1133,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'compact'],
  },
  {
    id: 'cat-ipad-classic',
    title: 'iPad (Portrait)',
    brand: 'Apple',
    width: 768,
    height: 1024,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'classic'],
  },
  {
    id: 'cat-ipad-air',
    title: 'iPad Air (11")',
    brand: 'Apple',
    width: 820,
    height: 1180,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'ipad 10'],
  },
  {
    id: 'cat-ipad-pro-11',
    title: 'iPad Pro 11"',
    brand: 'Apple',
    width: 834,
    height: 1194,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'pro'],
  },
  {
    id: 'cat-ipad-pro-12-9',
    title: 'iPad Pro 12.9"',
    brand: 'Apple',
    width: 1024,
    height: 1366,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'pro', 'large'],
  },
  {
    id: 'cat-ipad-landscape',
    title: 'iPad (Landscape)',
    brand: 'Apple',
    width: 1024,
    height: 768,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['ipados', 'pad', 'horizontal'],
  },
  {
    id: 'cat-galaxy-tab-s9',
    title: 'Samsung Galaxy Tab S9',
    brand: 'Samsung',
    width: 800,
    height: 1280,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['android', 'tab', 'tablet'],
  },
  {
    id: 'cat-surface-pro-9',
    title: 'Microsoft Surface Pro 9',
    brand: 'Microsoft',
    width: 912,
    height: 1368,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['windows', 'surface', '2-in-1'],
  },
  {
    id: 'cat-surface-duo',
    title: 'Microsoft Surface Duo',
    brand: 'Microsoft',
    width: 540,
    height: 720,
    icon: 'tablet',
    target: 'viewport',
    keywords: ['android', 'surface', 'foldable'],
  },

  // Laptop — MacBook, Surface, Standard
  {
    id: 'cat-laptop-hd',
    title: 'Laptop HD (720p)',
    brand: 'Generic',
    width: 1280,
    height: 720,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['notebook', 'hd', '720p'],
  },
  {
    id: 'cat-chromebook-wxga',
    title: 'Chromebook / WXGA',
    brand: 'Google',
    width: 1280,
    height: 800,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['chromeos', 'notebook', '16:10'],
  },
  {
    id: 'cat-laptop-standard',
    title: 'Laptop Standard (1366)',
    brand: 'Generic',
    width: 1366,
    height: 768,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['notebook', 'windows'],
  },
  {
    id: 'cat-macbook-air-13',
    title: 'MacBook Air 13"',
    brand: 'Apple',
    width: 1440,
    height: 900,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['macos', 'macbook', 'm1', 'wide'],
  },
  {
    id: 'cat-macbook-air-13-m3',
    title: 'MacBook Air 13" (M2/M3)',
    brand: 'Apple',
    width: 1470,
    height: 956,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['macos', 'macbook', 'm2', 'm3'],
  },
  {
    id: 'cat-surface-laptop-5',
    title: 'Microsoft Surface Laptop 5',
    brand: 'Microsoft',
    width: 1504,
    height: 1002,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['windows', 'surface', '3:2'],
  },
  {
    id: 'cat-macbook-pro-14',
    title: 'MacBook Pro 14"',
    brand: 'Apple',
    width: 1512,
    height: 982,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['macos', 'macbook', 'retina'],
  },
  {
    id: 'cat-macbook-pro-16',
    title: 'MacBook Pro 16"',
    brand: 'Apple',
    width: 1728,
    height: 1117,
    icon: 'laptop',
    target: 'viewport',
    keywords: ['macos', 'macbook', 'retina', 'large'],
  },

  // Desktop — 1080p, 1440p, Ultrawide, 4K, 5K
  {
    id: 'cat-desktop-hd-plus',
    title: 'Desktop HD+ (900p)',
    brand: 'Generic',
    width: 1600,
    height: 900,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['monitor', 'screen', '16:9'],
  },
  {
    id: 'cat-desktop-1080p',
    title: 'Desktop Full HD (1080p)',
    brand: 'Generic',
    width: 1920,
    height: 1080,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['fhd', '1080p', 'monitor', 'screen'],
  },
  {
    id: 'cat-desktop-wuxga',
    title: 'Desktop WUXGA (1200p)',
    brand: 'Generic',
    width: 1920,
    height: 1200,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['16:10', 'monitor', 'screen'],
  },
  {
    id: 'cat-imac-24',
    title: 'Apple iMac 24" (4.5K)',
    brand: 'Apple',
    width: 2240,
    height: 1260,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['macos', 'imac', 'retina', 'monitor'],
  },
  {
    id: 'cat-desktop-1440p',
    title: 'Desktop QHD (1440p)',
    brand: 'Generic',
    width: 2560,
    height: 1440,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['qhd', 'wqhd', '2k', '1440p', 'monitor', 'studio display'],
  },
  {
    id: 'cat-desktop-ultrawide',
    title: 'Ultrawide QHD (21:9)',
    brand: 'Generic',
    width: 3440,
    height: 1440,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['uwqhd', 'ultrawide', '21:9', '1440p', 'monitor'],
  },
  {
    id: 'cat-desktop-4k',
    title: 'Desktop 4K UHD (2160p)',
    brand: 'Generic',
    width: 3840,
    height: 2160,
    icon: 'desktop',
    target: 'viewport',
    keywords: ['4k', 'uhd', '2160p', 'monitor', 'hi-res'],
  },
];

const CATEGORY_ALIASES: Record<DeviceType, readonly string[]> = {
  mobile: ['mobile', 'phone', 'smartphone', '手机'],
  tablet: ['tablet', 'pad', '平板'],
  laptop: ['laptop', 'notebook', '笔记本'],
  desktop: ['desktop', 'monitor', 'display', 'screen', '桌面', '显示器'],
};

/**
 * Normalizes a user search string so dimension queries like
 * "393 × 852", "393 x 852", "393*852", and "393x852" match consistently.
 */
export function normalizeSearchQuery(query: string): string {
  return query
    .trim()
    .toLowerCase()
    .replace(/\s*[×*x]\s*(?=\d)/g, 'x')
    .replace(/(?<=\d)\s*[×*x]\s*/g, 'x')
    .replace(/\s+/g, ' ');
}

function buildDimensionHaystack(width: number | null, height: number | null): string {
  const parts: string[] = [];
  if (width !== null) parts.push(String(width));
  if (height !== null) parts.push(String(height));
  if (width !== null && height !== null) {
    parts.push(`${width}x${height}`);
  }
  return parts.join(' ');
}

function matchesSearchTokens(haystack: string, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return tokens.every((token) => haystack.includes(token));
}

export function filterCatalogDevices(
  devices: readonly CatalogDevice[],
  query: string,
  category: CatalogCategory = 'all'
): CatalogDevice[] {
  const normalizedQuery = normalizeSearchQuery(query);

  return devices.filter((device) => {
    if (category !== 'all' && device.icon !== category) {
      return false;
    }
    if (!normalizedQuery) return true;

    const haystack = [
      device.title,
      device.brand,
      device.icon,
      ...CATEGORY_ALIASES[device.icon],
      ...(device.keywords ?? []),
      buildDimensionHaystack(device.width, device.height),
    ]
      .join(' ')
      .toLowerCase();

    return matchesSearchTokens(haystack, normalizedQuery);
  });
}

export function filterPresets(
  presets: readonly Preset[],
  query: string,
  category: CatalogCategory = 'all'
): Preset[] {
  const normalizedQuery = normalizeSearchQuery(query);

  return presets.filter((preset) => {
    if (category !== 'all' && preset.icon !== category) {
      return false;
    }
    if (!normalizedQuery) return true;

    const haystack = [
      preset.title,
      preset.icon,
      preset.target,
      preset.shortcut ?? '',
      ...CATEGORY_ALIASES[preset.icon],
      buildDimensionHaystack(preset.width, preset.height),
    ]
      .join(' ')
      .toLowerCase();

    return matchesSearchTokens(haystack, normalizedQuery);
  });
}

export function isCatalogDeviceAdded(
  device: CatalogDevice,
  presets: readonly Preset[]
): boolean {
  const targetTitle = device.title.trim().toLowerCase();
  return presets.some(
    (p) =>
      p.id === device.id ||
      (p.width === device.width &&
        p.height === device.height &&
        p.icon === device.icon &&
        p.title.trim().toLowerCase() === targetTitle)
  );
}

export function createPresetFromCatalogDevice(
  device: CatalogDevice,
  existingPresets: readonly Preset[] = []
): Preset {
  const existingIds = new Set(existingPresets.map((p) => p.id));
  const id = existingIds.has(device.id)
    ? `${device.id}_${Date.now().toString(36)}`
    : device.id;

  return {
    id,
    title: device.title,
    width: device.width,
    height: device.height,
    target: device.target,
    icon: device.icon,
    alignment: 'center',
  };
}
