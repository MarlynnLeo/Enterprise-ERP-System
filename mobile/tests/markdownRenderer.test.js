import { describe, expect, test } from 'vitest';
import { parseMarkdownToHtml } from '@/utils/markdownRenderer';

function documentFor(markdown) {
  const element = document.createElement('div');
  element.innerHTML = parseMarkdownToHtml(markdown);
  return element;
}

describe('AI Markdown rendering', () => {
  test.each(['#part-01', '##### text', '#', '###'])('renders non-heading %s without getting stuck', text => {
    expect(documentFor(text).textContent).toBe(text);
  });
  test.each(['javascript:alert(1)', 'data:text/html,unsafe', 'jav&#x61;script:alert(1)', 'javascript&#58;alert(1)', '//untrusted.test'])('does not create an active %s link', url => {
    expect(documentFor(`[open](${url})`).querySelector('a')).toBeNull();
  });
  test('escapes raw HTML and does not create image or form elements', () => {
    const text = '<img src=x onerror=alert(1)><form action="/delete">unsafe</form>';
    const element = documentFor(text);
    expect(element.querySelector('img,form')).toBeNull();
    expect(element.textContent).toBe(text);
  });
  test('preserves JSON as content instead of inventing a BOM navigation link', () => {
    const text = '{"tool":"system_navigation","args":{"pageName":"采购订单"}}';
    const element = documentFor(text);
    expect(element.textContent).toBe(text);
    expect(element.querySelector('a')).toBeNull();
  });
  test('renders real links safely and keeps inline code literal', () => {
    const element = documentFor('[文档](https://example.com/help) `**literal** <b>code</b>`');
    expect(element.querySelector('a').getAttribute('href')).toBe('https://example.com/help');
    expect(element.querySelector('a').getAttribute('rel')).toContain('noopener');
    expect(element.querySelector('code').textContent).toBe('**literal** <b>code</b>');
    expect(element.querySelector('b')).toBeNull();
  });
  test('renders headings and report tables', () => {
    const element = documentFor('## 库存\n\n|物料|数量|\n|---|---|\n|A|**2**|');
    expect(element.querySelector('h2').textContent).toBe('库存');
    expect(element.querySelectorAll('td')).toHaveLength(2);
    expect(element.querySelector('td strong').textContent).toBe('2');
  });
  test('escapes code fence language attributes', () => {
    const element = documentFor('```js" onclick="alert(1)\n<script>alert(1)</script>\n```');
    expect(element.querySelector('[onclick],script')).toBeNull();
    expect(element.querySelector('code').textContent).toContain('<script>');
  });
  test('preserves dollar replacement patterns inside inline code and blocks code tokens in link URLs', () => {
    const element = documentFor('Price pattern: `$& $$ $1` and [bad](https://example.com/`code`)');
    expect(element.querySelector('code').textContent).toBe('$& $$ $1');
    expect(element.querySelector('a')).toBeNull();
  });
});

