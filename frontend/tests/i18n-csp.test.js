// @vitest-environment node
import { describe, expect, test, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import i18n, { ensureLocaleMessages } from '../src/locales/index.js'
import zhCN from '../src/locales/zhCN.js'
import en from '../src/locales/en.js'
import ko from '../src/locales/ko.js'

const locales = { 'zh-CN': zhCN, en, ko }

function messageEntries(messages, prefix = '') {
  return Object.entries(messages).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return typeof value === 'string' ? [[path, value]] : messageEntries(value, path)
  })
}

describe('Vue I18n runtime under the production CSP', () => {
  test.each(Object.keys(locales))('compiles every %s message without dynamic code evaluation', async locale => {
    await ensureLocaleMessages(locale)
    const blockedFunction = vi.spyOn(globalThis, 'Function').mockImplementation(() => {
      throw new EvalError('unsafe-eval blocked by CSP')
    })
    const blockedEval = vi.spyOn(globalThis, 'eval').mockImplementation(() => {
      throw new EvalError('unsafe-eval blocked by CSP')
    })
    i18n.global.locale.value = locale
    for (const [key, message] of messageEntries(locales[locale])) {
      const names = [...message.matchAll(/\{(\w+)\}/g)].map(match => match[1])
      const values = Object.fromEntries(names.map(name => [name, '示例']))
      const expected = message.replace(/\{(\w+)\}/g, '示例')
      expect(i18n.global.t(key, values), `${locale}:${key}`).toBe(expected)
    }
    expect(blockedFunction).not.toHaveBeenCalled()
    expect(blockedEval).not.toHaveBeenCalled()
  })

  test('supports named parameters, plural messages and linked messages without the removed custom compiler', () => {
    vi.spyOn(globalThis, 'Function').mockImplementation(() => {
      throw new EvalError('unsafe-eval blocked by CSP')
    })
    const instance = createI18n({
      legacy: false, locale: 'en',
      messages: { en: { greeting: 'Hello {name}', copies: 'one copy | {count} copies', linked: '@:greeting' } }
    })
    expect(instance.global.t('greeting', { name: 'ERP' })).toBe('Hello ERP')
    expect(instance.global.t('copies', { count: 3 }, 3)).toBe('3 copies')
    expect(instance.global.t('linked', { name: 'ERP' })).toBe('Hello ERP')
    instance.dispose()
  })
})
