import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcDir = path.resolve(__dirname, '../src')

const ALLOWED_CTX_PROPS = new Set([
  '$t', '$te', '$tm', '$rt', '$d', '$n', '$i18n',
  '$route', '$router', '$store', '$pinia',
  '$el', '$data', '$props', '$attrs', '$slots', '$refs', '$parent', '$root', '$emit', '$forceUpdate', '$nextTick', '$watch',
  '$message', '$confirm', '$alert', '$prompt', '$notify', '$loading',
  'hasPermission', '$hasPermission',
])

function walkVueFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) results.push(...walkVueFiles(fullPath))
    else if (entry.name.endsWith('.vue')) results.push(fullPath)
  }
  return results
}

describe('Vue SFC template binding & compilation safety', () => {
  test('every <script setup> template compiles cleanly without undefined _ctx bindings (such as Promise)', () => {
    const violations = []
    for (const file of walkVueFiles(srcDir)) {
      const rel = path.relative(srcDir, file).replace(/\\/g, '/')
      const source = fs.readFileSync(file, 'utf8')
      const { descriptor, errors } = parse(source, { filename: file })
      if (errors.length > 0) {
        violations.push(`${rel}: parse error: ${errors.map((e) => e.message).join('; ')}`)
        continue
      }
      if (!descriptor.scriptSetup || descriptor.script || !descriptor.template) continue

      const compiledScript = compileScript(descriptor, { id: rel })
      const compiledTemplate = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: rel,
        scoped: descriptor.styles.some((s) => s.scoped),
        compilerOptions: { bindingMetadata: compiledScript.bindings },
      })

      if (compiledTemplate.errors?.length) {
        violations.push(`${rel}: template error: ${compiledTemplate.errors.map((e) => (typeof e === 'string' ? e : e.message)).join('; ')}`)
        continue
      }

      const missing = new Set()
      for (const match of compiledTemplate.code.matchAll(/\b_ctx\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
        const prop = match[1]
        if (ALLOWED_CTX_PROPS.has(prop) || prop.startsWith('$') || prop.startsWith('_')) continue
        if (compiledScript.bindings && Object.hasOwn(compiledScript.bindings, prop)) continue
        missing.add(prop)
      }
      if (missing.size > 0) {
        violations.push(`${rel}: undefined template binding(s): ${[...missing].join(', ')}`)
      }
    }

    expect(violations).toEqual([])
  }, 30000)
})
