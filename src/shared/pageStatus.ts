import type { PageStatus } from './types';

const RESTRICTED_STORE_HOSTS = new Set([
  'chromewebstore.google.com',
  'addons.mozilla.org',
  'addons.opera.com',
]);

function isExtensionStoreUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (RESTRICTED_STORE_HOSTS.has(host)) {
    return true;
  }

  const pathname = parsed.pathname.toLowerCase();
  if (host === 'chrome.google.com' && (pathname === '/webstore' || pathname.startsWith('/webstore/'))) {
    return true;
  }

  if (
    host === 'microsoftedge.microsoft.com' &&
    (pathname === '/addons' || pathname.startsWith('/addons/'))
  ) {
    return true;
  }

  return false;
}

/**
 * 判断标签页 URL 是否属于可注入 content.js 的常规网页（http/https 且非浏览器扩展商店）。
 */
export function isInjectableWebUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (isExtensionStoreUrl(parsed)) {
    return false;
  }

  return true;
}

/**
 * 结合内容脚本探测结果与标签页 URL，明确区分：
 * - ready: 已收到 content.js 回传的精确视口指标
 * - needs-reload: 普通 http(s) 网页，但扩展刚安装/更新后尚未刷新注入 content.js
 * - restricted: 浏览器内置页、扩展商店或无有效 URL，无法注入 content.js
 */
export function resolvePageStatus(url: string | undefined | null, hasMetrics: boolean): PageStatus {
  if (hasMetrics) return 'ready';
  return isInjectableWebUrl(url) ? 'needs-reload' : 'restricted';
}
