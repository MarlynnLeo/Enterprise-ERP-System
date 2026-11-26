import fs from 'node:fs'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { JSDOM } from 'jsdom'
import selectorParser from 'postcss-selector-parser'
import { afterAll, afterEach, describe, expect, test } from 'vitest'
import { THEME_PRESET_LIST, getAccessibleTextColor } from '@/config/themePresets'
import { collectRootTokens, hasRuleDeclarations } from '../../scripts/check-theme-tokens.mjs'

const readPcCss = (file) => postcss.parse(fs.readFileSync(resolve(process.cwd(), file), 'utf8'), { from: file })
const readMobileCss = (name) => postcss.parse(fs.readFileSync(resolve(process.cwd(), '..', 'mobile/src/styles/themes', `${name}.css`), 'utf8'))

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
const document = dom.window.document

const compareSpecificity = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
function specificity(node) {
  if (node.type === 'id') return [1, 0, 0]
  if (node.type === 'class' || node.type === 'attribute') return [0, 1, 0]
  if (node.type === 'tag') return [0, 0, 1]
  if (node.type === 'pseudo') {
    if (node.value.startsWith('::') || [':before', ':after', ':first-line', ':first-letter'].includes(node.value)) return [0, 0, 1]
    if (node.value === ':where') return [0, 0, 0]
    if ([':is', ':not', ':has'].includes(node.value)) return node.nodes.map(specificity).sort(compareSpecificity).at(-1)
    return [0, 1, 0]
  }
  return (node.nodes || []).map(specificity).reduce((sum, item) => sum.map((n, i) => n + item[i]), [0, 0, 0])
}

function winningDecl(sheets, targetSelector, prop) {
  const el = document.querySelector(targetSelector)
  let winner = null
  for (const sheet of sheets) {
    sheet.walkRules((rule) => {
      if (rule.parent?.type === 'atrule') return
      const decls = rule.nodes.filter((n) => n.type === 'decl' && n.prop === prop)
      if (!decls.length) return
      for (const sel of selectorParser().astSync(rule.selector).nodes) {
        const text = sel.toString()
        if (/:{1,2}(?:before|after|hover|focus-visible)\b/.test(text)) continue
        let matched = false
        try { matched = el.matches(text) } catch { continue }
        if (!matched) continue
        for (const d of decls) {
          const candidate = { value: d.value, important: Boolean(d.important), specificity: specificity(sel) }
          if (
            !winner ||
            Number(candidate.important) > Number(winner.important) ||
            (candidate.important === winner.important && compareSpecificity(candidate.specificity, winner.specificity) >= 0)
          ) {
            winner = candidate
          }
        }
      }
    })
  }
  return winner
}

afterEach(() => {
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
})
afterAll(() => dom.window.close())

describe('classic stat-card and compact layout parity across enabled themes', () => {
  const baseSheets = [
    readPcCss('src/assets/common-styles.css'),
    readPcCss('src/assets/themes/pc/theme-compat.css'),
    readPcCss('src/assets/themes/pc/theme-components.css'),
    readPcCss('src/assets/themes/pc/workspace.css'),
    readPcCss('src/assets/stat-cards.css')
  ]

  const sheetsForPreset = (presetId) => (
    presetId === 'workspace'
      ? baseSheets
      : [...baseSheets, readPcCss(`src/assets/themes/pc/${presetId}.css`)]
  )

  test.each(THEME_PRESET_LIST)('$id renders module and overview stat cards with identical classic compact strip geometry', ({ id }) => {
    document.documentElement.dataset.theme = id
    document.body.innerHTML = `
      <div class="module-page">
        <div class="el-card header-card"><div class="el-card__body"><div class="header-content"></div></div></div>
        <div class="el-row statistics-row">
          <div class="el-col"><div class="el-card stat-card"><div class="el-card__body">
            <span class="stat-card-auto-icon"></span>
            <div class="stat-label">总数</div>
            <div class="stat-value text-primary">128</div>
          </div></div></div>
        </div>
      </div>
      <div class="module-page overview-page">
        <div class="el-row stats-row">
          <div class="el-col"><div class="el-card stat-card"><div class="el-card__body">
            <span class="stat-icon"></span>
            <div class="stat-value">64</div>
            <div class="stat-label">概览数</div>
          </div></div></div>
        </div>
      </div>
    `

    const sheets = sheetsForPreset(id)
    expect(winningDecl(sheets, '.module-page .statistics-row', 'gap')?.value).toBe('0')
    expect(winningDecl(sheets, '.module-page .stat-card', 'min-height')?.value).toBe('52px')
    expect(winningDecl(sheets, '.module-page .stat-card > .el-card__body', 'min-height')?.value).toBe('48px')
    expect(winningDecl(sheets, '.module-page .stat-card > .el-card__body', 'padding')?.value).toBe('12px 16px')
    expect(winningDecl(sheets, '.module-page .stat-card .stat-card-auto-icon', 'display')?.value).toBe('none')
    expect(winningDecl(sheets, '.module-page .stat-card .stat-label', 'order')?.value).toBe('1')
    expect(winningDecl(sheets, '.module-page .stat-card .stat-value', 'order')?.value).toBe('2')
    expect(winningDecl(sheets, '.module-page .stat-card .stat-value.text-primary', 'color')?.value).toContain('--color-primary-text')

    expect(winningDecl(sheets, '.overview-page .stats-row', 'gap')?.value).toBe('0')
    expect(winningDecl(sheets, '.overview-page .stats-row > .el-col > .el-card.stat-card', 'min-height')?.value).toBe('52px')
    expect(winningDecl(sheets, '.overview-page .stats-row > .el-col > .el-card.stat-card', 'height')?.value).toBe('auto')
    expect(winningDecl(sheets, '.overview-page .el-card.stat-card > .el-card__body', 'min-height')?.value).toBe('48px')
    expect(winningDecl(sheets, '.overview-page .el-card.stat-card .stat-icon', 'display')?.value).toBe('none')

    expect(winningDecl(sheets, '.module-page > .el-card.header-card', 'border')?.value).toBe('0')
    expect(winningDecl(sheets, '.module-page > .el-card.header-card > .el-card__body', 'padding')?.value).toBe('4px 0')
  })

  test.each(THEME_PRESET_LIST)('$id declares accessible --color-on-* tokens for all semantic fills', ({ id }) => {
    const tokens = collectRootTokens([readPcCss(`src/assets/themes/pc/${id}.css`)], id)
    for (const type of ['primary', 'success', 'warning', 'danger', 'info']) {
      const fill = tokens.get(`--color-${type}`)
      const onColor = tokens.get(`--color-on-${type}`)
      expect(onColor, `${id} --color-on-${type}`).toBe(getAccessibleTextColor(fill))
    }
  })

  test('workspace-layout active rail and menu items use theme-aware --shell-sidebar-active-text', () => {
    const layout = readPcCss('src/views/workspace-layout.css')
    expect(hasRuleDeclarations(layout, '.workspace-layout .workspace-module.is-selected', {
      color: 'var(--shell-sidebar-active-text, var(--color-primary-text, var(--color-primary)))'
    })).toBe(true)
    expect(hasRuleDeclarations(layout, '.workspace-layout .workspace-panel__menu .app-menu-item.is-active', {
      color: 'var(--shell-sidebar-active-text, var(--color-primary-text, var(--color-primary)))'
    })).toBe(true)
  })

  test.each(['workspace', 'kacon', 'dark'])('mobile %s theme keeps consistent Vant surface and status tokens', (name) => {
    const tokens = collectRootTokens([readMobileCss(name)], name)
    expect(tokens.get('--van-background')).toBe('var(--bg-primary)')
    expect(tokens.get('--van-background-2')).toBe('var(--bg-secondary)')
    expect(tokens.get('--van-card-background')).toBe('var(--surface-elevated)')
    for (const statusToken of ['--status-pending', '--status-in-progress', '--status-completed', '--status-failed', '--color-on-primary']) {
      expect(tokens.get(statusToken), `${name} ${statusToken}`).toBeTruthy()
    }
  })
})
