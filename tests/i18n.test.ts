import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDocumentLanguage, createTranslator, resolveDocumentLang } from '../src/shared/i18n';

describe('i18n document language', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves explicit zh and en settings to BCP 47 tags', () => {
    expect(resolveDocumentLang('zh')).toBe('zh-CN');
    expect(resolveDocumentLang('en')).toBe('en');
  });

  it('resolves auto setting based on navigator.language', () => {
    vi.stubGlobal('navigator', { language: 'zh-TW' });
    expect(resolveDocumentLang('auto')).toBe('zh-CN');

    vi.stubGlobal('navigator', { language: 'en-US' });
    expect(resolveDocumentLang('auto')).toBe('en');
  });

  it('applies resolved language to document.documentElement.lang', () => {
    const fakeDoc = { documentElement: { lang: 'zh-CN' } } as unknown as Document;

    expect(applyDocumentLanguage('en', fakeDoc)).toBe('en');
    expect(fakeDoc.documentElement.lang).toBe('en');

    expect(applyDocumentLanguage('zh', fakeDoc)).toBe('zh-CN');
    expect(fakeDoc.documentElement.lang).toBe('zh-CN');
  });

  it('provides bilingual saveFailedNotice translations', () => {
    const zh = createTranslator('zh');
    const en = createTranslator('en');

    expect(zh('saveFailedNotice')).toBeTruthy();
    expect(en('saveFailedNotice')).toBeTruthy();
    expect(zh('saveFailedNotice')).not.toBe(en('saveFailedNotice'));
  });
});
