import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { ElLink } from 'element-plus/es/components/link/index'
import { describe, expect, test, vi } from 'vitest'

const collectSourceFiles = (directory) => {
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...collectSourceFiles(fullPath))
    else if (/\.(vue|js)$/.test(entry.name)) files.push(fullPath)
  }
  return files
}

describe('el-link underline API usage', () => {
  test('never passes deprecated boolean underline props in frontend templates', () => {
    const srcRoot = resolve(process.cwd(), 'src')
    const offenders = []
    for (const filePath of collectSourceFiles(srcRoot)) {
      const content = readFileSync(filePath, 'utf8')
      if (/<el-link\b[^>]*:underline\s*=\s*["'](?:true|false)["']/s.test(content)) {
        offenders.push(filePath)
      }
    }
    expect(offenders).toEqual([])
  })

  test('renders real ElLink with underline="never" without Element Plus deprecation warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mount(ElLink, {
      props: { type: 'primary', underline: 'never' },
      slots: { default: '查看凭证' }
    })
    try {
      expect(wrapper.text()).toBe('查看凭证')
      expect(wrapper.classes()).not.toContain('is-underline')
      expect(warnSpy.mock.calls.flat().join('\n')).not.toContain('underline option (boolean)')
    } finally {
      wrapper.unmount()
      warnSpy.mockRestore()
    }
  })
})
