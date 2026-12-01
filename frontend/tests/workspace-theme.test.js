import fs from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { describe, expect, test } from 'vitest'
import { getAccessibleTextColor } from '@/config/themePresets'
import { collectRootTokens, hasRuleDeclarations } from '../../scripts/check-theme-tokens.mjs'

const readStyles = (name) => postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/themes/pc', `${name}.css`), 'utf8'))
const hexChannels = (color) => color.slice(1).match(/../g).map((channel) => parseInt(channel, 16))
const luminance = (channels) => channels.map((channel) => {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0)
const contrastRatio = (foreground, background) => {
  const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
  return (values[0] + 0.05) / (values[1] + 0.05)
}

describe('classic theme component contracts', () => {
  test('input appearance does not bypass native disabled and validation states', () => {
    const overrides = []
    for (const name of ['theme-compat', 'theme-components', 'workspace']) {
      readStyles(name).walkRules((rule) => {
        if (!/\.el-(?:input__wrapper|textarea__inner)/.test(rule.selector)) return
        rule.walkDecls((decl) => {
          if (decl.important && ['background', 'background-color', 'color', 'box-shadow'].includes(decl.prop)) {
            overrides.push(`${rule.selector}: ${decl}`)
          }
        })
      })
    }
    expect(overrides).toEqual([])
  })

  test('pagination hover rules preserve active and disabled states', () => {
    const violations = []
    readStyles('theme-components').walkRules((rule) => {
      if (!rule.selector.includes('.el-pagination') || !rule.selector.includes(':hover')) return
      for (const selector of rule.selectors) {
        if (selector.includes('li') && (!selector.includes(':not(.is-active)') || !selector.includes(':not(.is-disabled)'))) {
          violations.push(selector)
        }
        if (selector.includes('button') && !selector.includes(':not(:disabled)')) violations.push(selector)
      }
    })
    expect(violations).toEqual([])
  })

  test('input group seams stay owned by Element Plus', () => {
    for (const name of ['workspace', 'theme-components']) {
      const overrides = []
      readStyles(name).walkRules((rule) => {
        if (!/\.el-(?:input__wrapper|textarea__inner)/.test(rule.selector)) return
        rule.walkDecls('border-radius', (decl) => {
          if (decl.important) overrides.push(decl.toString())
        })
      })
      expect(overrides).toEqual([])
    }
    const tokens = collectRootTokens([readStyles('workspace')], 'workspace')
    expect(tokens.get('--theme-input-radius')).toBe('var(--radius-sm)')
  })

  test('filled buttons retain readable text on normal and pressed surfaces', () => {
    const tokens = collectRootTokens([readStyles('workspace')], 'workspace')
    for (const type of ['primary', 'success', 'warning', 'danger', 'info']) {
      const text = tokens.get(`--color-on-${type}`)
      for (const suffix of ['', type === 'primary' ? '-dark-2' : '-dark']) {
        expect(getAccessibleTextColor(tokens.get(`--color-${type}${suffix}`))).toBe(text)
      }
    }
  })

  test('primary button white text remains readable across normal and hover gradient stops', () => {
    const tokens = collectRootTokens([readStyles('workspace')], 'workspace')
    const foreground = hexChannels(tokens.get('--color-on-primary'))
    const background = hexChannels(tokens.get('--color-primary'))
    for (const token of ['--theme-button-primary-image', '--theme-button-primary-hover-image']) {
      for (const stop of tokens.get(token).matchAll(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/g)) {
        const alpha = Number(stop[4])
        const surface = background.map((channel, index) => channel * (1 - alpha) + Number(stop[index + 1]) * alpha)
        expect(contrastRatio(foreground, surface), `${token}: ${stop[0]}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('shared labels and navigation text do not bypass configured font sizes', () => {
    const shared = readStyles('theme-components')
    const dialog = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/dialog-system.css'), 'utf8'))
    const navigation = fs.readFileSync(resolve(process.cwd(), 'src/components/layout/WorkspaceNavigation.vue'), 'utf8')
    const navigationStyles = postcss.parse(navigation.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1])
    const violations = []
    for (const styles of [shared, dialog, navigationStyles]) {
      styles.walkRules((rule) => {
        if (!/\.(?:el-form-item__label|el-dropdown-menu__item|el-divider__text|stat-label|stat-title|stat-card__label|favorite-label|favorite-add-btn|workspace-panel__count-badge)\b/.test(rule.selector)) return
        if (/icon/.test(rule.selector)) return
        rule.walkDecls('font-size', (decl) => {
          if (/^\d+px$/.test(decl.value)) violations.push(`${rule.selector}: ${decl.value}`)
        })
      })
    }
    expect(violations).toEqual([])
  })

  test('global and workspace focus states suppress blue focus outlines across regions', () => {
    const styleFiles = [
      'src/assets/main.css',
      'src/assets/common-styles.css',
      'src/assets/themes/pc/theme-components.css',
      'src/assets/themes/pc/workspace.css',
      'src/assets/stat-cards.css',
      'src/assets/ui-utilities.css',
      'src/views/workspace-layout.css'
    ]
    const mainCss = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/main.css'), 'utf8'))
    expect(hasRuleDeclarations(mainCss, ':focus', { outline: 'none' })).toBe(true)
    expect(hasRuleDeclarations(mainCss, ':focus-visible', { outline: 'none' })).toBe(true)

    const indexHtml = fs.readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    const inlineCss = postcss.parse(indexHtml.match(/<style[^>]*>([\s\S]*?)<\/style>/)[1])
    expect(hasRuleDeclarations(inlineCss, ':focus', { outline: 'none' })).toBe(true)
    expect(hasRuleDeclarations(inlineCss, ':focus-visible', { outline: 'none' })).toBe(true)

    const businessTableSource = fs.readFileSync(resolve(process.cwd(), 'src/components/common/BusinessTable.vue'), 'utf8')
    expect(businessTableSource).not.toMatch(/business-table__toolbar-actions[^>]*tabindex/)

    const violations = []
    for (const file of styleFiles) {
      const sheet = postcss.parse(fs.readFileSync(resolve(process.cwd(), file), 'utf8'))
      sheet.walkRules((rule) => {
        if (!/:focus(?:-visible|-within)?\b/.test(rule.selector)) return
        rule.walkDecls(/^outline(?:-color)?$/, (decl) => {
          if (!/^(?:none|0)$/.test(decl.value.trim())) {
            violations.push(`${file} -> ${rule.selector}: ${decl.prop}: ${decl.value}`)
          }
        })
      })
    }
    expect(violations).toEqual([])
  })

  test('selected dropdown and tab colors preserve disabled options', () => {
    const violations = []
    for (const name of ['theme-compat', 'theme-components', 'workspace']) {
      readStyles(name).walkRules((rule) => {
        for (const selector of rule.selectors) {
          if (!/\.el-(?:select-dropdown__item|dropdown-menu__item|tabs__item)/.test(selector) || !/is-(?:selected|active)/.test(selector)) continue
          if (!selector.includes(':not(.is-disabled)')) violations.push(`${name}: ${selector}`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  test('Element Plus typography resolves through the configured theme scale', () => {
    const tokens = collectRootTokens([readStyles('theme-compat'), readStyles('workspace')], 'workspace')
    for (const [native, theme] of [
      ['--el-font-size-extra-small', '--font-size-xs'],
      ['--el-font-size-small', '--font-size-sm'],
      ['--el-font-size-base', '--font-size-base'],
      ['--el-font-size-medium', '--font-size-lg'],
      ['--el-font-size-large', '--font-size-xl'],
      ['--el-font-size-extra-large', '--font-size-xxl']
    ]) expect(tokens.get(native), native).toBe(`var(${theme})`)

    const compat = readStyles('theme-compat')
    expect(hasRuleDeclarations(compat, '[data-theme] .el-dialog', {
      '--el-dialog-content-font-size': 'var(--el-font-size-base)'
    })).toBe(true)
    expect(hasRuleDeclarations(compat, '[data-theme] .el-form-item', {
      '--font-size': 'var(--el-font-size-base)'
    })).toBe(true)
    expect(hasRuleDeclarations(compat, '[data-theme] .el-form-item--small', {
      '--font-size': 'var(--el-font-size-extra-small)'
    })).toBe(true)
    expect(hasRuleDeclarations(compat, '[data-theme] .el-form-item__error', {
      'font-size': 'var(--el-font-size-extra-small)'
    })).toBe(true)
  })

  test('scaled and wrapped dialog validation messages reserve their own layout space', () => {
    expect(hasRuleDeclarations(readStyles('workspace'), ':root[data-theme="workspace"] .el-dialog .el-form-item__error:not(.el-form-item__error--inline)', {
      position: 'static',
      'flex-basis': '100%',
      'line-height': 'var(--line-height-base)',
      'overflow-wrap': 'anywhere'
    })).toBe(true)
  })

  test('control borders remain owned by Element Plus validation and focus states', () => {
    for (const name of ['workspace', 'theme-components']) {
      const resets = []
      readStyles(name).walkRules((rule) => {
        if (!/\.el-(?:input__wrapper|select__wrapper|textarea__inner|range-editor)/.test(rule.selector)) return
        rule.walkDecls('box-shadow', (decl) => {
          if (decl.important) resets.push(`${rule.selector}: ${decl.value}`)
        })
      })
      expect(resets).toEqual([])
    }
  })

  test('text uses configurable typography and table palettes have a single alias direction', () => {
    const violations = []
    readStyles('workspace').walkDecls((decl) => {
      if (decl.prop === 'font-size' && /^\d+px$/.test(decl.value) && !/icon/.test(decl.parent.selector)) violations.push(decl.toString())
      if (decl.prop.startsWith('--erp-table-') && /var\(--el-table-/.test(decl.value)) violations.push(decl.toString())
    })
    expect(violations).toEqual([])
  })

  test('form controls, labels, table headers, dividers and scrollable dialog bodies avoid Windows text blur', () => {
    const shared = readStyles('theme-components')
    const dialog = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/dialog-system.css'), 'utf8'))
    const common = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/common-styles.css'), 'utf8'))

    expect(hasRuleDeclarations(shared, '[data-theme] .el-input__wrapper', {
      transform: 'none'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-select__wrapper', {
      transform: 'none',
      isolation: 'isolate'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-select__placeholder', {
      top: '0',
      bottom: '0',
      height: 'fit-content',
      'margin-block': 'auto',
      transform: 'none'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-collapse-item__wrap', {
      'will-change': 'auto'
    })).toBe(true)

    expect(hasRuleDeclarations(shared, '[data-theme] .el-form-item__label', {
      color: 'var(--color-text-regular)',
      'font-weight': '500',
      'font-size': 'var(--font-size-sm, 13px)'
    })).toBe(true)

    const importantLabelDecls = []
    shared.walkRules((rule) => {
      if (!rule.selectors.includes('[data-theme] .el-form-item__label')) return
      rule.walkDecls((decl) => {
        if (decl.important) importantLabelDecls.push(decl.toString())
      })
    })
    expect(importantLabelDecls).toEqual([])

    expect(hasRuleDeclarations(shared, '.el-divider__text', { 'font-weight': '500' })).toBe(true)
    expect(hasRuleDeclarations(common, ':is(.module-page, .business-table) .journal-table.el-table .el-table__header th.el-table__cell', {
      'font-weight': '500'
    })).toBe(true)
    expect(hasRuleDeclarations(dialog, '.el-dialog.app-dialog--modal:not(.is-fullscreen) .el-dialog__body', {
      'background-color': 'inherit'
    })).toBe(true)
  })

  test('shared utility and theme component stylesheets maintain single ownership without fully shadowed duplicates', () => {
    const collectTopLevelSelectors = (stylesheet) => {
      const map = new Map()
      stylesheet.walkRules((rule) => {
        if (rule.parent.type === 'atrule') return
        const decls = []
        rule.walkDecls((decl) => decls.push({ prop: decl.prop, important: Boolean(decl.important) }))
        for (const raw of postcss.list.comma(rule.selector)) {
          const selector = raw.replace(/\s+/g, ' ').trim()
          if (!map.has(selector)) map.set(selector, [])
          map.get(selector).push(decls)
        }
      })
      return map
    }

    const findFullyShadowed = (earlier, later) => {
      const earlierMap = collectTopLevelSelectors(earlier)
      const laterMap = collectTopLevelSelectors(later)
      const shadowed = []
      for (const [selector, blocks] of earlierMap.entries()) {
        if (!laterMap.has(selector)) continue
        const laterDecls = laterMap.get(selector).flat()
        const laterImp = new Set(laterDecls.filter((d) => d.important).map((d) => d.prop))
        const laterAll = new Set(laterDecls.map((d) => d.prop))
        for (const decls of blocks) {
          if (decls.length && decls.every((d) => laterAll.has(d.prop) && (!d.important || laterImp.has(d.prop)))) {
            shadowed.push(selector)
          }
        }
      }
      return shadowed
    }

    const uiUtilities = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/ui-utilities.css'), 'utf8'))
    const themeUtilities = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/theme-utilities.css'), 'utf8'))
    const dialog = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/dialog-system.css'), 'utf8'))
    const common = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/common-styles.css'), 'utf8'))
    const compat = readStyles('theme-compat')
    const shared = readStyles('theme-components')

    expect(findFullyShadowed(uiUtilities, themeUtilities)).toEqual([])
    expect(findFullyShadowed(compat, shared)).toEqual([])

    const duplicateUiSelectors = [...collectTopLevelSelectors(uiUtilities).entries()]
      .filter(([, blocks]) => blocks.length > 1)
      .map(([selector]) => selector)
    expect(duplicateUiSelectors).toEqual([])

    const duplicateDividerOwners = []
    for (const [name, stylesheet] of [['dialog-system.css', dialog], ['common-styles.css', common]]) {
      stylesheet.walkRules((rule) => {
        if (/\.el-divider(?:--horizontal|__text)\b/.test(rule.selector)) {
          duplicateDividerOwners.push(`${name}: ${rule.selector}`)
        }
      })
    }
    expect(duplicateDividerOwners).toEqual([])
  })

  test('bordered descriptions in detail dialogs preserve visible grid borders and distinct cell surfaces', () => {
    const tokens = collectRootTokens([readStyles('workspace')], 'workspace')
    expect(tokens.get('--color-border-base')).not.toBe(tokens.get('--color-bg-section'))
    expect(tokens.get('--color-bg-section')).not.toBe(tokens.get('--color-bg-base'))

    const dialog = postcss.parse(fs.readFileSync(resolve(process.cwd(), 'src/assets/dialog-system.css'), 'utf8'))
    const shared = readStyles('theme-components')
    expect(hasRuleDeclarations(dialog, '.app-dialog-view-body .el-descriptions', {
      '--el-descriptions-table-border': '1px solid var(--color-border-base, var(--el-border-color, #e2e8f0))'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-descriptions__label', {
      background: 'var(--color-bg-section)'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-descriptions__content', {
      background: 'var(--color-bg-base)'
    })).toBe(true)
    expect(hasRuleDeclarations(shared, '[data-theme] .el-descriptions__body .el-descriptions__table.is-bordered .el-descriptions__cell', {
      border: '1px solid var(--color-border-base)'
    })).toBe(true)
  })
})
