// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postcss from 'postcss'
import pxToViewport from 'postcss-px-to-viewport-8-plugin'
import { describe, expect, test } from 'vitest'
import postcssConfig from '../postcss.config.js'

describe('mobile theme typography in compiled CSS', () => {
  test('keeps readable text floors in CSS pixels through the production viewport converter', async () => {
    const path = resolve('src/styles/themes/_vant.css')
    const source = await readFile(path, 'utf8')
    const result = await postcss([
      pxToViewport(postcssConfig.plugins['postcss-px-to-viewport-8-plugin'])
    ]).process(source, { from: path })
    const tokens = new Map()
    result.root.walkDecls(declaration => tokens.set(declaration.prop, declaration.value))

    for (const name of ['--van-font-size-xs', '--van-font-size-sm']) {
      expect(tokens.get(name)).toMatch(/^max\(12px,\s*[\d.]+rem\)$/)
    }
    expect(tokens.get('--van-line-height-xs')).toMatch(/^max\(14px,\s*[\d.]+rem\)$/)
    expect(tokens.get('--van-font-size-md')).toBe('0.875rem')
    expect(result.warnings()).toEqual([])
  })

  test('keeps the navigation bar touch height stable in the compiled viewport layout', async () => {
    const path = resolve('src/styles/design-tokens.css')
    const result = await postcss([
      pxToViewport(postcssConfig.plugins['postcss-px-to-viewport-8-plugin'])
    ]).process(await readFile(path, 'utf8'), { from: path })
    const heights = []
    result.root.walkDecls('--van-nav-bar-height', declaration => heights.push(declaration.value))
    expect(heights).toEqual(['48px'])
    expect(result.warnings()).toEqual([])
  })
})
