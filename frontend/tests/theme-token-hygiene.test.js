import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { chartTheme, getCssTokenValue } from '@/utils/designTokens'

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walkFiles(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, result)
    } else if (entry.name.endsWith('.vue') || entry.name.endsWith('.css')) {
      result.push(fullPath)
    }
  }
  return result
}

describe('PC theme token hygiene and cascade guards', () => {
  test('aligns JS fallback tokens with classic workspace CSS palette', () => {
    const workspaceCss = fs.readFileSync(
      path.join(frontendRoot, 'src/assets/themes/pc/workspace.css'),
      'utf8'
    )
    const expectedPairs = [
      ['primary', '--color-primary'],
      ['success', '--color-success'],
      ['warning', '--color-warning'],
      ['danger', '--color-danger'],
      ['info', '--color-info'],
      ['textPrimary', '--color-text-primary'],
      ['textSecondary', '--color-text-regular'],
      ['textMuted', '--color-text-secondary'],
      ['border', '--color-border-base'],
      ['borderLight', '--color-border-lighter'],
      ['surface', '--color-bg-base'],
      ['page', '--color-bg-page']
    ]

    for (const [tokenKey, cssVar] of expectedPairs) {
      const escaped = cssVar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const match = workspaceCss.match(new RegExp(`${escaped}\\s*:\\s*(#[0-9A-Fa-f]{6})`))
      expect(match, `Missing ${cssVar} in workspace.css`).toBeTruthy()
      expect(getCssTokenValue(tokenKey).toUpperCase()).toBe(match[1].toUpperCase())
    }

    const theme = chartTheme()
    expect(theme.palette.length).toBeGreaterThanOrEqual(6)
    expect(theme.palette[0].toUpperCase()).toBe('#2563EB')
  })

  test('keeps theme-compat dialog header/footer free of !important overrides and preserves --theme-dialog-bg', () => {
    const compatCss = fs.readFileSync(
      path.join(frontendRoot, 'src/assets/themes/pc/theme-compat.css'),
      'utf8'
    )
    const headerFooterBlock = compatCss.match(
      /\[data-theme\] \.el-dialog \.el-dialog__header[\s\S]*?\[data-theme\] \.el-dialog__footer\s*\{[\s\S]*?\}/
    )
    expect(headerFooterBlock).toBeTruthy()
    expect(headerFooterBlock[0]).not.toMatch(/!important/)

    expect(compatCss).not.toMatch(
      /\[data-theme\] \.el-dialog,\s*\[data-theme\] \.el-drawer\s*\{\s*background-color:\s*var\(--color-bg-section\)/
    )
  })

  test('avoids transition: all in shell and classic panel stylesheets', () => {
    for (const relPath of ['src/views/workspace-layout.css', 'src/assets/classic-price-panel.css']) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8')
      expect(content, `${relPath} should use explicit transition properties`).not.toMatch(/transition\s*:\s*all\b/)
    }
  })

  test('prevents undefined legacy CSS variables and bare <el-empty> in active views', () => {
    const files = walkFiles(path.join(frontendRoot, 'src'))
    const forbiddenVarPattern = /var\(--(?:color-bg(?=[,);\s])|color-bg-card|color-fill-light|color-fill-lighter|color-primary-light-6|shadow-xs)\b/

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      expect(content, `${file} references undefined CSS variable`).not.toMatch(forbiddenVarPattern)
    }

    const viewFiles = walkFiles(path.join(frontendRoot, 'src/views')).filter((f) => f.endsWith('.vue'))
    for (const viewFile of viewFiles) {
      const content = fs.readFileSync(viewFile, 'utf8')
      expect(content, `${viewFile} should use <EmptyState> instead of <el-empty>`).not.toMatch(/<el-empty\b/)
    }
  })
})
