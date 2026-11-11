// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import postcss from 'postcss'
import { describe, expect, test } from 'vitest'
import { bundledVantIconFont } from '../vite.config.js'

describe('Vant icons under the production font CSP', () => {
  test.each(['lib/index.css', 'es/icon/index.css', 'lib/icon/index.css'])(
    'keeps the bundled font and every icon mapping without a CDN fallback: %s',
    async (entry) => {
      const path = resolve('node_modules/vant', entry)
      const source = await readFile(path, 'utf8')
      const result = bundledVantIconFont().transform(source, path)
      const fontData = /data:font\/woff2[^,]*,([A-Za-z0-9+/=]+)/
      expect(result.code.match(fontData)?.[1]).toBe(source.match(fontData)?.[1])
      expect(result.code).not.toMatch(/at\.alicdn\.com/)

      const before = postcss.parse(source)
      const after = postcss.parse(result.code)
      for (const css of [before, after]) {
        css.walkAtRules('font-face', (face) => {
          face.walkDecls('src', (declaration) => declaration.remove())
        })
      }
      expect(after.toString()).toBe(before.toString())
    }
  )

  test('leaves application CSS and unrelated fonts untouched', () => {
    const plugin = bundledVantIconFont()
    const source = '@font-face {font-family: other; src: url(/fonts/other.woff2)}'
    expect(plugin.transform(source, resolve('src/styles/icons.css'))).toBeNull()
    expect(plugin.transform(source, resolve('node_modules/vant/lib/index.css'))).toBeNull()
  })

  test('fails the build if an upgrade removes the bundled font', () => {
    const source = '@font-face {font-family: vant-icon; src: url(//cdn.example/icon.woff)}'
    expect(() => bundledVantIconFont().transform(source,
      resolve('node_modules/vant/lib/index.css'))).toThrow('missing its bundled WOFF2 font')
  })
})
