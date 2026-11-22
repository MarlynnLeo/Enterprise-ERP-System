/**
 * index.js
 * @description 应用程序入口文件
  * @date 2025-08-27
 * @version 1.0.0
 */

import { createI18n } from 'vue-i18n'
import zhCN from './zhCN'
import { getPreferredLanguage } from '@/utils/language'

// 从localStorage获取保存的语言，如果没有则使用浏览器语言
const savedLanguage = getPreferredLanguage()

const localeMessageLoaders = {
  'zh-CN': () => Promise.resolve(zhCN),
  en: () => import('./en').then((module) => module.default),
  ko: () => import('./ko').then((module) => module.default)
}

const loadedLocales = new Set(['zh-CN'])
const pendingLocaleLoads = new Map()

// Vue I18n 11 evaluates message ASTs directly and supports the production
// script-src policy without unsafe-eval or an application-specific compiler.
// Non-default locales (en / ko) are loaded on demand to keep initial route chunks small.
const i18n = createI18n({
  legacy: false,
  locale: savedLanguage,
  fallbackLocale: 'zh-CN',
  missingWarn: false,
  fallbackWarn: false,
  messages: {
    'zh-CN': zhCN
  }
})

export const ensureLocaleMessages = async (langCode) => {
  if (!langCode || loadedLocales.has(langCode)) return true
  const loader = localeMessageLoaders[langCode]
  if (!loader) return false
  if (!pendingLocaleLoads.has(langCode)) {
    const task = loader()
      .then((messages) => {
        i18n.global.setLocaleMessage(langCode, messages)
        loadedLocales.add(langCode)
        return true
      })
      .finally(() => {
        pendingLocaleLoads.delete(langCode)
      })
    pendingLocaleLoads.set(langCode, task)
  }
  return pendingLocaleLoads.get(langCode)
}

export default i18n
