/**
 * markdownRenderer.js
 * @description 轻量化零外部依赖的 Markdown 渲染器，支持表格、加粗、引用块、代码块、列表与段落
 * 基于项目已有 dompurify 实现企业级 XSS 安全过滤
 */

import { escapeHtml, sanitizeHtml } from './htmlSecurity';

function isSafeUrl(rawUrl) {
  if (!rawUrl) return false;
  const decoded = String(rawUrl).trim().toLowerCase();
  if (/[\\\u0000-\u0020\u007f]/.test(decoded)) return false;
  if (decoded.startsWith('//')) return false;
  if (/^(javascript|data|vbscript)\s*:/i.test(decoded)) return false;
  return /^(https?:\/\/|\/|\.\/|\.\.\/|#)/i.test(decoded);
}

function inlineFormat(text) {
  if (!text) return '';
  const codeTokens = [];
  let processed = escapeHtml(text).replace(/`([^`]+)`/g, (_, codeContent) => {
    const token = `__MD_INLINE_CODE_${codeTokens.length}__`;
    codeTokens.push(`<code class="md-inline-code">${codeContent}</code>`);
    return token;
  });

  processed = processed
    // 粗体: **text**
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    // 斜体: *text*
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    // 删除线: ~~text~~
    .replace(/~~(.*?)~~/g, '<del>$1</del>')
    // 链接: [text](url)（区分站内 SPA 路由与外部链接）
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (fullMatch, linkText, url) => {
      const rawUrl = String(url || '').trim();
      if (!isSafeUrl(rawUrl)) return fullMatch;
      if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
        return `<a href="${rawUrl}" data-internal-route="true" class="md-link md-internal-link">${linkText}</a>`;
      }
      return `<a href="${rawUrl}" target="_blank" rel="noopener noreferrer" class="md-link">${linkText}</a>`;
    });

  for (let idx = 0; idx < codeTokens.length; idx++) {
    processed = processed.replace(`__MD_INLINE_CODE_${idx}__`, codeTokens[idx]);
  }
  return processed;
}

function isTableSeparator(line) {
  if (!line) return false;
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('---')) return false;
  const parts = trimmed.split('|').filter((p) => p.trim().length > 0);
  return parts.length > 0 && parts.every((p) => /^[:\s-]+$/.test(p.trim()));
}

function parseCells(row) {
  let cleaned = row.trim();
  if (cleaned.startsWith('|')) cleaned = cleaned.slice(1);
  if (cleaned.endsWith('|')) cleaned = cleaned.slice(0, -1);
  return cleaned.split('|').map((c) => c.trim());
}

export function parseMarkdownToHtml(md) {
  if (!md) return '';
  // 仅移除模型协议标记，普通 HTML 与 JSON 都作为用户可读的文本保留。
  const raw = String(md)
    .replace(/<[^\w>]*DSML[^\w>]*calls>[\s\S]*?<\/[^\w>]*DSML[^\w>]*calls>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*invoke[\s\S]*?<\/[^\w>]*DSML[^\w>]*invoke>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*parameter[\s\S]*?<\/[^\w>]*DSML[^\w>]*parameter>/gi, '')
    .replace(/<[^\w>]*DSML[\s\S]*?>/gi, '')
    .replace(/<[|｜][\s\S]*?[|｜]>/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F]/gu, '');

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const output = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. 代码块
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().replace(/[^a-zA-Z0-9_-]/g, '');
      i++;
      const codeLines = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      const escapedCode = codeLines
        .join('\n')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      output.push(`<pre class="md-code-block"><code class="language-${lang}">${escapedCode}</code></pre>`);
      continue;
    }

    // 2. 表格解析（支持标准 | 表头 | 表头 | 与无外边线表头）
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = parseCells(trimmed);
      i += 2; // 跳过表头和分隔线
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !isTableSeparator(lines[i])) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }

      let tableHtml = '<div class="md-table-wrap"><table class="md-table"><thead><tr>';
      for (const h of headerCells) {
        tableHtml += `<th>${inlineFormat(h)}</th>`;
      }
      tableHtml += '</tr></thead><tbody>';
      for (const row of bodyRows) {
        tableHtml += '<tr>';
        for (let c = 0; c < headerCells.length; c++) {
          tableHtml += `<td>${inlineFormat(row[c] || '')}</td>`;
        }
        tableHtml += '</tr>';
      }
      tableHtml += '</tbody></table></div>';
      output.push(tableHtml);
      continue;
    }

    // 3. 引用块
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const quoteText = quoteLines.map((l) => inlineFormat(l)).join('<br/>');
      output.push(`<blockquote class="md-blockquote">${quoteText}</blockquote>`);
      continue;
    }

    // 4. 标题 (H1-H4)
    if (trimmed.startsWith('#### ')) {
      output.push(`<h4 class="md-h4">${inlineFormat(trimmed.slice(5))}</h4>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('### ')) {
      output.push(`<h3 class="md-h3">${inlineFormat(trimmed.slice(4))}</h3>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      output.push(`<h2 class="md-h2">${inlineFormat(trimmed.slice(3))}</h2>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      output.push(`<h1 class="md-h1">${inlineFormat(trimmed.slice(2))}</h1>`);
      i++;
      continue;
    }

    // 5. 无序列表
    if (/^[-*+]\s+/.test(trimmed)) {
      const listItems = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      let ulHtml = '<ul class="md-ul">';
      for (const item of listItems) {
        ulHtml += `<li>${inlineFormat(item)}</li>`;
      }
      ulHtml += '</ul>';
      output.push(ulHtml);
      continue;
    }

    // 6. 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const listItems = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      let olHtml = '<ol class="md-ol">';
      for (const item of listItems) {
        olHtml += `<li>${inlineFormat(item)}</li>`;
      }
      olHtml += '</ol>';
      output.push(olHtml);
      continue;
    }

    // 7. 空行
    if (!trimmed) {
      i++;
      continue;
    }

    // 8. 普通段落
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !(lines[i].trim().includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    output.push(`<p class="md-p">${pLines.map((l) => inlineFormat(l)).join('<br/>')}</p>`);
  }

  return output.join('\n');
}

export function renderMarkdown(md) {
  if (!md) return '';
  const parsed = parseMarkdownToHtml(md);
  return sanitizeHtml(parsed, {
    ADD_TAGS: [
      'table',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'blockquote',
      'code',
      'pre',
      'strong',
      'em',
      'del',
      'ul',
      'ol',
      'li',
      'h1',
      'h2',
      'h3',
      'h4',
      'div',
      'p',
      'br',
      'span',
      'a',
    ],
    ADD_ATTR: ['class', 'href', 'target', 'rel', 'data-internal-route'],
  });
}

export default renderMarkdown;
