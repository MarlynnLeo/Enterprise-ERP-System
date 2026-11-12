import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { normalizeMobileAiReceipts } from '@/constants/aiConstants'
import AiReceiptDetails from '@/components/AiReceiptDetails.vue'

const toast = vi.hoisted(() => vi.fn())
vi.mock('vant', () => ({ showToast: toast }))
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')

const material = (overrides = {}) => ({
  id: 91, code: '00100302001', name: '报警指示灯', specs: 'HRF-HD6P2YBW-RW-0M DH',
  unitName: '个', status: 0, stockQuantity: 0, safetyStock: 0,
  categoryName: '指示灯', productCategoryName: 'HRF', materialSourceName: '自制',
  locationName: '成品库', productionGroupName: '生产一组', managerName: '测试负责人',
  categoryId: 12, unitId: 2, managerUsername: 'INTERNAL-USER',
  price: '***', costPrice: 0, hasBom: 0, remark: '逐条保留\n多行档案说明',
  drawingRevision: 'B2', technical: { rating: '6.2A', connector: { pinCount: 3 }, apiKey: 'HIDDEN-KEY' },
  attachments: [{ name: '图纸', revision: 'A1', password: 'HIDDEN-PASSWORD' }],
  deletedAt: null, ...overrides,
})
const resultFor = (list) => ({ success: true, type: 'materials', data: { list, total: list.length, page: 1, pageSize: 8 } })
const receiptFor = (list) => normalizeMobileAiReceipts({ toolUsed: 'query_materials', toolResult: resultFor(list) })[0]

afterEach(() => {
  vi.unstubAllGlobals()
  toast.mockClear()
  if (execCommandDescriptor) Object.defineProperty(document, 'execCommand', execCommandDescriptor)
  else delete document.execCommand
})

describe('mobile material query archive display and copying', () => {
  it('labels the exact filter independently for an empty query and a later two-material query', () => {
    const receipts = normalizeMobileAiReceipts({ toolResult: [
      { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW-RW-0M DH' }, result: resultFor([]) },
      { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW' }, result: resultFor([material(), material({ code: 'OLD-2' })]) },
    ] })
    const views = receipts.map(receipt => mount(AiReceiptDetails, { props: { receipt } }))
    expect(views[0].get('.query-condition').text()).toContain('HRF-HD6P2YBW-RW-0M DH')
    expect(views[0].findAll('.tool-query-row')).toHaveLength(0)
    expect(views[1].get('.query-condition').text()).toBe('查询条件：检索词：HRF-HD6P2YBW')
    expect(views[1].findAll('.tool-query-row')).toHaveLength(2)
    views.forEach(view => view.unmount())
  })
  it('keeps a short record summary and every public archive field in its own collapsed details', () => {
    const original = material()
    const before = structuredClone(original)
    const receipt = receiptFor([original])
    const row = receipt.queryDetails.sections[0].rows[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })

    expect(row.summaryFields.map(field => field.label)).toEqual(['编码', '名称', '规格', '单位', '状态', '库存数量'])
    expect(wrapper.get('.tool-query-row > .query-row-summary').text()).not.toContain('drawingRevision')
    const details = wrapper.get('.tool-query-row-full-details')
    expect(details.attributes('open')).toBeUndefined()
    expect(details.text()).toContain('drawingRevisionB2')
    expect(details.text()).toContain('technical · rating6.2A')
    expect(details.text()).toContain('technical · connector · pinCount3')
    expect(details.text()).toContain('attachments')
    expect(details.text()).toContain('revision：A1')
    expect(wrapper.findAll('table')).toHaveLength(0)
    expect(row.fields).toEqual([...row.summaryFields, ...row.detailFields].sort((a, b) => row.fields.indexOf(a) - row.fields.indexOf(b)))
    expect(wrapper.text()).not.toMatch(/INTERNAL-USER|categoryId|单位ID|deletedAt|HIDDEN-KEY|HIDDEN-PASSWORD/)
    expect(original).toEqual(before)
    wrapper.unmount()
  })

  it('copies one complete archive as labeled lines without another record or hidden controls', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const receipt = receiptFor([material(), material({ code: '00200000002', name: '另一个物料' })])
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    await wrapper.get('[aria-label="复制完整明细 00100302001"]').trigger('click')

    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain('物料档案：00100302001 · 报警指示灯\n')
    expect(copied).toContain('\n状态：停用\n')
    expect(copied).toContain('\n库存数量：0\n')
    expect(copied).toContain('\n单价：***\n')
    expect(copied).toContain('\n已建BOM：否\n')
    expect(copied).toContain('\ndrawingRevision：B2\n')
    expect(copied).toContain('technical · connector · pinCount：3')
    expect(copied).toContain('说明：逐条保留\n  多行档案说明')
    expect(copied).not.toMatch(/00200000002|另一个物料|HIDDEN-KEY|HIDDEN-PASSWORD|复制编码|填入下一问|查看完整/)
    expect(toast).toHaveBeenCalledWith('完整明细已复制')
    wrapper.unmount()
  })

  it('preserves linked business names and additional fields returned beside those names', () => {
    const receipt = receiptFor([material({ unit: { id: 2, name: '个', description: '计量单位说明' }, specification: '型号别名' })])
    const fields = receipt.queryDetails.sections[0].rows[0].fields
    expect(fields).toContainEqual({ label: '单位 · 变更说明', value: '计量单位说明' })
    expect(fields).toContainEqual({ label: '规格（返回别名）', value: '型号别名' })
    expect(fields.filter(field => field.label === '单位' && field.value === '个')).toHaveLength(1)
  })

  it('does not show the same returned collection twice when aliases differ only in property order', () => {
    const first = material()
    const reverse = Object.fromEntries(Object.entries(first).reverse())
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'query_materials', toolResult: {
      success: true, type: 'materials', data: { list: [first], items: [reverse], total: 1 },
    } })[0]
    expect(receipt.queryDetails.sections).toHaveLength(1)
    expect(receipt.queryDetails.scope).toContain('1 条记录')
  })

  it('retains public relation attributes even when their business name is missing', () => {
    const receipt = receiptFor([material({ categoryName: undefined, category: { id: 12, description: '待补分类名称' },
      engineeringNote: null, verified: false })])
    const fields = receipt.queryDetails.sections[0].rows[0].fields
    expect(fields).toContainEqual({ label: '物料分类 · 变更说明', value: '待补分类名称' })
    expect(fields).toContainEqual({ label: 'engineeringNote', value: '—' })
    expect(fields).toContainEqual({ label: 'verified', value: '否' })
    expect(fields.some(field => field.label.endsWith(' · ID'))).toBe(false)
  })

  it('keeps collection aliases with genuinely different returned records distinct', () => {
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'query_materials', toolResult: {
      success: true, type: 'materials', data: { list: [material()], items: [material({ stockQuantity: 2 })] },
    } })[0]
    expect(receipt.queryDetails.sections).toHaveLength(2)
    expect(receipt.queryDetails.sections.map(section => section.rows[0].fields.find(field => field.label === '库存数量')?.value)).toEqual(['0', '2'])
  })

  it('keeps an empty exact query, a different query and a failed execution as separate facts', () => {
    const receipts = normalizeMobileAiReceipts({ toolUsed: 'query_materials, query_materials, query_materials', toolResult: [
      { tool: 'query_materials', args: { keyword: 'HRF-HD6P2YBW-RW-0M DH' }, result: resultFor([]) },
      { tool: 'query_materials', args: { keyword: 'HRF-HD6' }, result: resultFor([material({ specs: '旧型号一' }), material({ code: 'OLD-2', specs: '旧型号二' })]) },
      { tool: 'query_materials', args: { keyword: 'HRF' }, result: { success: false, message: '真实查询失败' } },
    ] })
    expect(receipts).toHaveLength(3)
    expect(receipts[0].queryDetails.sections[0].rows).toEqual([])
    expect(receipts[1].queryDetails.sections[0].rows).toHaveLength(2)
    expect(receipts[2].state.code).toBe('failed')
    expect(receipts[2].message).toBe('真实查询失败')
  })

  it('reports a clipboard failure while leaving the complete details available', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('clipboard unavailable'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = mount(AiReceiptDetails, { props: { receipt: receiptFor([material()]) } })
    await wrapper.get('[aria-label="复制完整明细 00100302001"]').trigger('click')
    expect(toast).toHaveBeenCalledWith('复制失败，请展开完整明细后选择文字复制')
    expect(wrapper.get('.tool-query-row-full-details').text()).toContain('drawingRevisionB2')
    wrapper.unmount()
  })

  it.each([true, false])('cleans up the HTTP clipboard fallback after copy returns %s', async (success) => {
    vi.stubGlobal('navigator', {})
    let copied = ''
    const execCommand = vi.fn(() => {
      copied = document.body.querySelector('textarea')?.value || ''
      return success
    })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    const wrapper = mount(AiReceiptDetails, { props: { receipt: receiptFor([material()]) } })
    await wrapper.get('[aria-label="复制完整明细 00100302001"]').trigger('click')
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copied).toContain('物料档案：00100302001 · 报警指示灯\n')
    expect(document.body.querySelector('textarea')).toBeNull()
    expect(toast).toHaveBeenCalledWith(success ? '完整明细已复制' : '复制失败，请展开完整明细后选择文字复制')
    wrapper.unmount()
  })
})
