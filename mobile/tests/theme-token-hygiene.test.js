import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function walkFiles(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, result)
    } else if (entry.name.endsWith('.vue') || entry.name.endsWith('.css') || entry.name.endsWith('.scss')) {
      result.push(fullPath)
    }
  }
  return result
}

describe('Mobile theme token hygiene and SSR baseline', () => {
  test('matches index.html splash background to classic workspace --bg-primary', () => {
    const indexHtml = fs.readFileSync(path.join(mobileRoot, 'index.html'), 'utf8')
    const workspaceCss = fs.readFileSync(path.join(mobileRoot, 'src/styles/themes/workspace.css'), 'utf8')
    const bgMatch = workspaceCss.match(/--bg-primary:\s*(#[0-9a-fA-F]{6})/)
    expect(bgMatch).toBeTruthy()
    expect(indexHtml).toContain(`background: ${bgMatch[1]};`)
    expect(indexHtml).not.toContain('#f4f7fb')
  })

  test('provides CSS fallback values for semantic --ds-*-text and --module-*-text tokens in _base.css', () => {
    const baseCss = fs.readFileSync(path.join(mobileRoot, 'src/styles/themes/_base.css'), 'utf8')
    for (const token of [
      '--ds-blue-text',
      '--ds-green-text',
      '--ds-red-text',
      '--ds-yellow-text',
      '--ds-orange-text',
      '--ds-purple-text',
      '--module-red-text',
      '--module-orange-text'
    ]) {
      expect(baseCss).toContain(`${token}:`)
    }
  })

  test('keeps SCSS variables aligned to workspace theme and rem font scaling', () => {
    const variablesScss = fs.readFileSync(path.join(mobileRoot, 'src/assets/styles/variables.scss'), 'utf8')
    expect(variablesScss).toContain('themes/workspace.css')
    expect(variablesScss).toMatch(/\$font-size-sm:\s*0\.875rem;/)
    expect(variablesScss).not.toMatch(/\$font-size-(?:xs|sm|md|lg|xl|xxl):\s*\d+px/)
  })

  test('forbids undefined legacy CSS variables in mobile views, components and styles', () => {
    const files = walkFiles(path.join(mobileRoot, 'src'))
    const forbiddenVarPattern = /var\(--(?:primary-color|active-color|bg-card)\b/

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      expect(content, `${file} references undefined CSS variable`).not.toMatch(forbiddenVarPattern)
    }
  })
})
