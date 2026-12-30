import { describe, expect, it } from 'vitest';
import { isInjectableWebUrl, resolvePageStatus } from '../src/shared/pageStatus';

describe('pageStatus', () => {
  describe('isInjectableWebUrl', () => {
    it('returns true for standard http and https web URLs', () => {
      expect(isInjectableWebUrl('https://example.com')).toBe(true);
      expect(isInjectableWebUrl('http://localhost:3000/dashboard?tab=1')).toBe(true);
      expect(isInjectableWebUrl('https://github.com/symudo/FrameSize')).toBe(true);
      expect(isInjectableWebUrl('https://chrome.google.com/docs')).toBe(true);
      expect(isInjectableWebUrl('https://microsoftedge.microsoft.com/features')).toBe(true);
    });

    it('returns false for browser internal schemes and non-http(s) URLs', () => {
      expect(isInjectableWebUrl('chrome://extensions')).toBe(false);
      expect(isInjectableWebUrl('chrome://settings/appearance')).toBe(false);
      expect(isInjectableWebUrl('edge://settings')).toBe(false);
      expect(isInjectableWebUrl('about:addons')).toBe(false);
      expect(isInjectableWebUrl('about:blank')).toBe(false);
      expect(isInjectableWebUrl('chrome-extension://abcdefg/popup/index.html')).toBe(false);
      expect(isInjectableWebUrl('moz-extension://1234-5678/options/index.html')).toBe(false);
      expect(isInjectableWebUrl('view-source:https://example.com')).toBe(false);
      expect(isInjectableWebUrl('file:///Users/test/index.html')).toBe(false);
      expect(isInjectableWebUrl('data:text/html,<h1>Hi</h1>')).toBe(false);
    });

    it('returns false for browser extension store URLs', () => {
      expect(isInjectableWebUrl('https://chromewebstore.google.com/detail/framesize/abc')).toBe(false);
      expect(isInjectableWebUrl('https://chrome.google.com/webstore')).toBe(false);
      expect(isInjectableWebUrl('https://chrome.google.com/webstore/category/extensions')).toBe(false);
      expect(isInjectableWebUrl('https://microsoftedge.microsoft.com/addons')).toBe(false);
      expect(isInjectableWebUrl('https://microsoftedge.microsoft.com/addons/detail/xyz')).toBe(false);
      expect(isInjectableWebUrl('https://addons.mozilla.org/en-US/firefox/addon/framesize/')).toBe(false);
      expect(isInjectableWebUrl('https://addons.opera.com/en/extensions/')).toBe(false);
    });

    it('returns false for missing, empty, or malformed URLs', () => {
      expect(isInjectableWebUrl(undefined)).toBe(false);
      expect(isInjectableWebUrl(null)).toBe(false);
      expect(isInjectableWebUrl('')).toBe(false);
      expect(isInjectableWebUrl('   ')).toBe(false);
      expect(isInjectableWebUrl('not-a-valid-url')).toBe(false);
    });
  });

  describe('resolvePageStatus', () => {
    it('returns ready whenever content script metrics are available', () => {
      expect(resolvePageStatus('https://example.com', true)).toBe('ready');
      expect(resolvePageStatus('http://localhost:5173', true)).toBe('ready');
      expect(resolvePageStatus(undefined, true)).toBe('ready');
    });

    it('returns needs-reload for injectable web URLs when metrics are missing', () => {
      expect(resolvePageStatus('https://example.com', false)).toBe('needs-reload');
      expect(resolvePageStatus('http://127.0.0.1:8080/', false)).toBe('needs-reload');
    });

    it('returns restricted for internal pages, extension stores, and empty URLs when metrics are missing', () => {
      expect(resolvePageStatus('chrome://extensions', false)).toBe('restricted');
      expect(resolvePageStatus('edge://extensions', false)).toBe('restricted');
      expect(resolvePageStatus('about:addons', false)).toBe('restricted');
      expect(resolvePageStatus('https://chromewebstore.google.com/', false)).toBe('restricted');
      expect(resolvePageStatus('https://addons.mozilla.org/en-US/firefox/', false)).toBe('restricted');
      expect(resolvePageStatus('', false)).toBe('restricted');
      expect(resolvePageStatus(undefined, false)).toBe('restricted');
    });
  });
});
