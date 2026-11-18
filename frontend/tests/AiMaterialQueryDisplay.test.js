import { afterEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import { formatAiRecordDetails } from '@/utils/aiAgentPresentation';

const messages = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock('element-plus', () => ({ ElMessage: messages }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }));
const views = [];
const mountResult = props => { const view = mount(AiAgentResult, { props }); views.push(view); return view; };
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
afterEach(() => {
  views.splice(0).forEach(view => view.unmount());
  vi.unstubAllGlobals();
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else delete document.execCommand;
});
const material = () => ({ code: 'FG-1', name: '按钮开关', specs: 'HRF-HD6P2YBW-RW-0M DH',
  unit: '个', status: 1, safetyStock: 0, supplier: { name: '供应商甲', delivery: { remark: '按批次检验' } },
  qualityPlan: { checks: [{ steps: [{ note: '完整深层说明' }] }] },
  ...Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`extraField${index + 1}`, `附加信息${index + 1}`])),
});

test('material details remain outside the summary table and preserve every returned public field', async () => {
  const view = mountResult({ tool: 'query_materials', result: { success: true, data: [material()] } });
  const table = view.get('table');
  expect(table.element.querySelectorAll('details, dl, table')).toHaveLength(0);
  expect(table.findAll('th').length).toBeLessThanOrEqual(13);
  expect(table.get('tbody tr').findAll('td')).toHaveLength(table.findAll('th').length);
  expect(table.text()).not.toContain('附加信息70');
  await table.get('.ai-row-details-toggle').trigger('click');
  const details = view.get('.ai-record-full-details');
  expect(details.element.open).toBe(true);
  expect(details.element.closest('table')).toBeNull();
  expect(details.text()).toContain('FG-1 · 完整明细');
  expect(details.text()).toContain('附加信息70');
  expect(details.text()).toContain('按批次检验');
  expect(details.text()).toContain('完整深层说明');
  expect(details.element.querySelectorAll('table')).toHaveLength(0);
});

test('copying one record emits labeled lines with nested context rather than a large table', async () => {
  const writeText = vi.fn().mockResolvedValue();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const record = { ...material(), confirmationToken: 'hidden-token', nested: { parts: [{ code: 'PART-9', amount: 0 }] } };
  const view = mountResult({ tool: 'query_materials', result: { success: true, data: [record] } });
  await view.get('.ai-row-details-toggle').trigger('click');
  await view.get('.ai-row-details-copy').trigger('click');
  await flushPromises();
  const text = writeText.mock.calls[0][0];
  expect(text).toContain('编码：FG-1\n');
  expect(text).toContain('extraField70：附加信息70');
  expect(text).toContain('供应商 · delivery · 备注：按批次检验');
  expect(text).toContain('nested · parts · 第 1 项 · 编码：PART-9');
  expect(text).not.toContain('hidden-token');
  expect(text).not.toContain('<table');
});

test('different query scopes, zero matches, two old materials and actual failures remain separate', () => {
  const calls = [
    { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW-RW-0M DH' }, result: { success: true, message: '找到0条物料', data: [] } },
    { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW' }, result: { success: true, message: '找到2条物料', data: [{ code: 'OLD-1' }, { code: 'OLD-2' }] } },
    { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW' }, result: { success: false, message: '查询超时' } },
  ];
  const view = mountResult({ result: calls });
  const panels = view.findAll('.ai-result-panel');
  expect(panels).toHaveLength(3);
  expect(panels[0].text()).toContain('查询条件：检索词: HRF-HD6P2YBW-RW-0M DH');
  expect(panels[0].text()).toContain('找到0条物料');
  expect(panels[1].text()).toContain('查询条件：检索词: HRF-HD6P2YBW');
  expect(panels[1].text()).toContain('OLD-2');
  expect(panels[2].get('.ai-result-error').text()).toBe('查询超时');
});

test('only exactly repeated material reads share a card and disclose their execution count', () => {
  const call = { tool: 'query_materials', args: { keyword: '同一型号' }, result: { success: true, data: [{ code: 'FG-1' }] } };
  const view = mountResult({ result: [call, structuredClone(call), { ...call, args: { keyword: '另一个型号' } }] });
  expect(view.findAll('.ai-result-panel')).toHaveLength(2);
  expect(view.findAll('.ai-result-panel')[0].text()).toContain('相同条件与结果返回 2 次');
});

test('changing the table page keeps details and copied values attached to the selected record', async () => {
  const writeText = vi.fn().mockResolvedValue();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const records = Array.from({ length: 26 }, (_, index) => ({ ...material(), code: `MAT-${index + 1}` }));
  const view = mountResult({ tool: 'query_materials', result: { success: true, data: records } });
  await view.findAll('.ai-row-details-toggle')[0].trigger('click');
  await view.get('.ai-table-next').trigger('click');
  expect(view.get('.ai-row-details-toggle').attributes('aria-expanded')).toBe('false');
  await view.get('.ai-row-details-toggle').trigger('click');
  expect(view.get('.ai-record-full-details').get('summary').text()).toBe('MAT-26 · 完整明细');
  await view.get('.ai-row-details-copy').trigger('click');
  await flushPromises();
  expect(writeText.mock.calls[0][0]).toContain('编码：MAT-26');
});

test('clipboard failure keeps the full material details available for manual copying', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('unavailable')) } });
  const view = mountResult({ tool: 'query_materials', result: { success: true, data: [material()] } });
  await view.get('.ai-row-details-toggle').trigger('click');
  await view.get('.ai-row-details-copy').trigger('click');
  await flushPromises();
  expect(view.get('.ai-record-full-details').element.open).toBe(true);
  expect(view.get('.ai-record-full-details').text()).toContain('附加信息70');
  expect(messages.warning).toHaveBeenCalledWith('复制失败，请手动选择完整明细复制');
});

test.each([true, false])('HTTP copy fallback cleans up its textarea when copying returns %s', async success => {
  vi.stubGlobal('navigator', {});
  const execCommand = vi.fn(() => success);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  const view = mountResult({ tool: 'query_materials', result: { success: true, data: [material()] } });
  await view.get('.ai-row-details-copy').trigger('click');
  await flushPromises();
  expect(execCommand).toHaveBeenCalledWith('copy');
  expect(document.querySelectorAll('textarea')).toHaveLength(0);
  expect(success ? messages.success : messages.warning).toHaveBeenCalled();
});

test('plain text copy preserves deep arrays and empty values without flattening them into columns', () => {
  const text = formatAiRecordDetails({ code: 'FG-1', children: [{ values: [{ zero: 0, empty: '', enabled: false }] }] });
  expect(text).toContain('children · 第 1 项 · values · 第 1 项 · zero：0');
  expect(text).toContain('empty：—');
  expect(text).toContain('enabled：false');
});
