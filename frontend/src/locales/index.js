/**
 * index.js
 * @description 应用程序入口文件
  * @date 2025-08-27
 * @version 1.0.0
 */

import { createI18n } from 'vue-i18n'
import zhCN from './zhCN'
import en from './en'
import ko from './ko'
import { getPreferredLanguage } from '@/utils/language'

// 从localStorage获取保存的语言，如果没有则使用浏览器语言
const savedLanguage = getPreferredLanguage()

// Vue I18n 11 evaluates message ASTs directly and supports the production
// script-src policy without unsafe-eval or an application-specific compiler.
const i18n = createI18n({
  legacy: false,
  locale: savedLanguage,
  fallbackLocale: 'zh-CN',
  missingWarn: false,
  fallbackWarn: false,
  messages: {
    'zh-CN': zhCN,
    en,
    ko
  }
})

export default i18n
