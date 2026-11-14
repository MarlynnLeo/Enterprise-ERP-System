/**
 * markdownRenderer.js
 * @description 移动端专用的轻量安全 Markdown 渲染器，零外部依赖
 * 内置 HTML 字符转义、XSS 链接协议防护，并支持标准工业级报表排版（表格、代码块、列表、粗体、引用等）
 * 遵循制造业严谨商务风格：自动滤除 Emoji 表情符号与模型内部工具指令代码，确保视觉清爽专业
 */

import { AI_CHAT_CONFIG } from '@/constants/aiConstants'

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const SAFE_ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  colon: ':',
  tab: '\t',
  newline: '\n',
}

function decodeHtmlEntitiesOnce(value) {
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1]?.toLowerCase() === 'x'
      const codePoint = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10)
      return Number.isSafeInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }
    const lower = entity.toLowerCase()
    return Object.prototype.hasOwnProperty.call(SAFE_ENTITY_MAP, lower)
      ? SAFE_ENTITY_MAP[lower]
      : match
  })
}

/**
 * 校验 URL 安全性，阻止 javascript:、data:、vbscript: 及协议相对路径等 XSS 向量
 */
function isSafeUrl(rawUrl) {
  if (!rawUrl) return false
  // 两轮实体解码（覆盖数字与命名实体如 &colon;、&#x3a;），防双重编码绕过
  const decodedOnce = decodeHtmlEntitiesOnce(rawUrl)
  const decoded = decodeHtmlEntitiesOnce(decodedOnce)
    .replace(/[\u00ad\u200b-\u200f\u2028-\u202f\ufeff]/g, '')
    .trim()
    .toLowerCase()

  if (/[\\\u0000-\u0020\u007f]/.test(decoded)) return false
  // 严禁 javascript:, data:, vbscript: 及协议相对路径 //
  if (decoded.startsWith('//')) return false
  if (/^(javascript|data|vbscript)\s*:/i.test(decoded)) return false

  // 仅允许 https://, http:// 或站内安全相对路径 /, ./, ../, #
  return /^(https?:\/\/|\/|\.\/|\.\.\/|#)/i.test(decoded)
}

function inlineFormat(escapedText) {
  if (!escapedText) return ''

  // 1. 提取行内代码块存为占位符，防止代码块内部的符号被粗体/斜体破坏
  const codeTokens = []
  let processed = escapedText.replace(/`([^`]+)`/g, (_, codeContent) => {
    const token = `__MD_INLINE_CODE_${codeTokens.length}__`
    codeTokens.push(`<code class="md-inline-code">${codeContent}</code>`)
    return token
  })

  // 2. 粗体、斜体、删除线
  processed = processed
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/~~(.*?)~~/g, '<del>$1</del>')

  // 3. 安全链接解析：只有合法安全协议才渲染为 a 标签（区分站内路由与外部链接）
  processed = processed.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (fullMatch, linkText, url) => {
    const rawUrl = url.trim()
    if (isSafeUrl(rawUrl)) {
      const isInternal = rawUrl.startsWith('/') && !rawUrl.startsWith('//')
      if (isInternal) {
        return `<a href="${rawUrl}" data-internal-route="true" class="md-link md-internal-link">${linkText}</a>`
      }
      return `<a href="${rawUrl}" target="_blank" rel="noopener noreferrer" class="md-link">${linkText}</a>`
    }
    return fullMatch
  })

  // 4. 还原行内代码
  for (let idx = 0; idx < codeTokens.length; idx++) {
    processed = processed.replace(`__MD_INLINE_CODE_${idx}__`, codeTokens[idx])
  }

  return processed
}

function isTableSeparator(line) {
  if (!line) return false
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  const parts = trimmed.split('|').filter((p) => p.trim().length > 0)
  return parts.length > 0 && parts.every((p) => /^[:\s-]+$/.test(p.trim()))
}

function parseCells(row) {
  let cleaned = row.trim()
  if (cleaned.startsWith('|')) cleaned = cleaned.slice(1)
  if (cleaned.endsWith('|')) cleaned = cleaned.slice(0, -1)
  return cleaned.split('|').map((c) => c.trim())
}

export function parseMarkdownToHtml(md) {
  if (!md) return ''

  // 1. 深度过滤任何 DSML 标签、调用块及相关伪代码标签，防止模型内部指令外溢
  const raw = String(md)
    .replace(/<[^\w>]*DSML[^\w>]*calls>[\s\S]*?<\/[^\w>]*DSML[^\w>]*calls>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*invoke[\s\S]*?<\/[^\w>]*DSML[^\w>]*invoke>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*parameter[\s\S]*?<\/[^\w>]*DSML[^\w>]*parameter>/gi, '')
    .replace(/<[^\w>]*DSML[\s\S]*?>/gi, '')
    // 过滤任何 Emoji 表情符号，保持严谨清爽的工业制造商务排版
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F]/gu, '')

  if (!raw.trim()) {
    return `<p class="md-empty-fallback">${AI_CHAT_CONFIG.EMPTY_CONTENT_FALLBACK}</p>`
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const output = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // 1. 代码块
    if (trimmed.startsWith('```')) {
      const rawLang = trimmed.slice(3).trim()
      const lang = rawLang.replace(/[^a-zA-Z0-9_-]/g, '')
      i++
      const codeLines = []
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(escapeHtml(lines[i]))
        i++
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++
      }
      output.push(`<pre class="md-code-block"><code class="language-${lang}">${codeLines.join('\n')}</code></pre>`)
      continue
    }

    // 2. 表格解析
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = parseCells(trimmed)
      i += 2 // 跳过表头和分隔线
      const bodyRows = []
      while (i < lines.length && lines[i].trim().includes('|') && !isTableSeparator(lines[i])) {
        bodyRows.push(parseCells(lines[i]))
        i++
      }

      let tableHtml = '<div class="md-table-wrap"><table class="md-table"><thead><tr>'
      for (const h of headerCells) {
        tableHtml += `<th>${inlineFormat(escapeHtml(h))}</th>`
      }
      tableHtml += '</tr></thead><tbody>'
      for (const row of bodyRows) {
        tableHtml += '<tr>'
        for (let c = 0; c < headerCells.length; c++) {
          tableHtml += `<td>${inlineFormat(escapeHtml(row[c] || ''))}</td>`
        }
        tableHtml += '</tr>'
      }
      tableHtml += '</tbody></table></div>'
      output.push(tableHtml)
      continue
    }

    // 3. 引用块
    if (trimmed.startsWith('>')) {
      const quoteLines = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      const quoteContent = quoteLines.map((l) => inlineFormat(escapeHtml(l))).join('<br/>')
      output.push(`<blockquote class="md-quote">${quoteContent}</blockquote>`)
      continue
    }

    // 4. 无序列表
    if (/^[-*]\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''))
        i++
      }
      let listHtml = '<ul class="md-ul">'
      for (const item of items) {
        listHtml += `<li>${inlineFormat(escapeHtml(item))}</li>`
      }
      listHtml += '</ul>'
      output.push(listHtml)
      continue
    }

    // 5. 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i++
      }
      let listHtml = '<ol class="md-ol">'
      for (const item of items) {
        listHtml += `<li>${inlineFormat(escapeHtml(item))}</li>`
      }
      listHtml += '</ol>'
      output.push(listHtml)
      continue
    }

    // 6. 标题 (#, ##, ###, ####)
    if (trimmed.startsWith('#### ')) {
      output.push(`<h4 class="md-h4">${inlineFormat(escapeHtml(trimmed.slice(5)))}</h4>`)
      i++
      continue
    }
    if (trimmed.startsWith('### ')) {
      output.push(`<h3 class="md-h3">${inlineFormat(escapeHtml(trimmed.slice(4)))}</h3>`)
      i++
      continue
    }
    if (trimmed.startsWith('## ')) {
      output.push(`<h2 class="md-h2">${inlineFormat(escapeHtml(trimmed.slice(3)))}</h2>`)
      i++
      continue
    }
    if (trimmed.startsWith('# ')) {
      output.push(`<h1 class="md-h1">${inlineFormat(escapeHtml(trimmed.slice(2)))}</h1>`)
      i++
      continue
    }

    // 7. 分割线
    if (/^---+$|^\*\*\*+$/.test(trimmed)) {
      output.push('<hr class="md-hr"/>')
      i++
      continue
    }

    // 8. 普通段落
    if (trimmed) {
      output.push(`<p class="md-p">${inlineFormat(escapeHtml(trimmed))}</p>`)
    }
    i++
  }

  return output.join('')
}

export function renderMarkdown(md) {
  return parseMarkdownToHtml(md)
}

export default parseMarkdownToHtml
