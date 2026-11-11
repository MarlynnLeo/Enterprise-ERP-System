import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { normalizeMobileAiReceipts } from '../src/constants/aiConstants'
import AiReceiptDetails from '../src/components/AiReceiptDetails.vue'

const finished = (code, specs) => ({
  toolUsed: 'clone_material_and_bom',
  toolResult: {
    success: true, executed: true, requiresUserAction: true, type: 'material_cloned',
    data: {
      newMaterial: { code, name: '成品测试物料', specs, unit: '个' },
      sourceMaterial: { code: 'SOURCE-1', name: '参考成品', specs: '参考型号' },
      referenceMother: { code: 'SOURCE-1', name: '参考成品', specs: '参考型号', autoMatched: true },
      bomCloned: true, bomId: 91, version: 'V1.0', status: 'draft', approvalStatus: 'unapproved',
      clonedDetailsCount: 2,
      items: [
        { id: 1, materialCode: 'PART-01', materialName: '零用量上盖', specs: 'CAP-1', quantity: 0, baseQuantity: 1, unit: '个', level: 1, parentId: 0, hasSubBom: 0 },
        { id: 2, materialCode: 'WIRE-02', materialName: '电缆', specs: '2M', quantity: 6, baseQuantity: 2, unit: '米', level: 2, parentId: 1 },
      ],
    },
  },
})

describe('移动端已执行业务回执明细', () => {
  it.each([
    ['100302002', 'KTC-50 BF06'],
    ['100201002', 'HRF-M5B 3M HD01'],
    ['100202002', 'HRF-HD6 BF01'],
  ])('renders the saved code and draft BOM for %s (%s)', (code, specs) => {
    const receipt = normalizeMobileAiReceipts(finished(code, specs))[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).toContain(code)
    expect(wrapper.text()).toContain(specs)
    expect(wrapper.text()).toContain('SOURCE-1')
    expect(wrapper.text()).toContain('未审核')
    expect(wrapper.text()).toContain('PART-01')
    expect(wrapper.text()).toContain('WIRE-02')
    expect(wrapper.findAll('.tool-mutation-row')).toHaveLength(2)
    expect(wrapper.text()).toContain('基数')
    expect(wrapper.find('.tool-mutation-row').text()).toContain('0')
    expect(wrapper.find('.tool-mutation-row').text()).toContain('引用子BOM否')
    expect(wrapper.findAll('.tool-mutation-row')[1].text()).toContain('单台用量3')
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['30010110012502', 'PVC-CAP BF01', '个'],
    ['300201002', 'RVV-4C 2M', '米'],
    ['300301002', 'TEST-SCREW-M4 ZINC', '个'],
  ])('renders inherited standalone material attributes for %s', async (code, specs, unit) => {
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_material', toolResult: {
      success: true, executed: true, type: 'material_created', requiresUserAction: false,
      data: { id: 51, code, name: '测试零件', specs, unit, status: 1, safetyStock: 0,
        category: '测试零件分类', productCategory: '零部件', materialSource: '外购', location: '零件库',
        referenceMaterial: { code: 'PART-SOURCE', name: '原零件', specs: '参考型号', unit },
        codeRule: '分类前缀 + 三位序号', bomAction: '创建物料档案' },
    } })[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    for (const value of [code, specs, unit, 'PART-SOURCE', '测试零件分类', '外购', '零件库', '启用']) {
      expect(wrapper.text()).toContain(value)
    }
    await wrapper.get(`[aria-label="填入下一问 ${code}"]`).trigger('click')
    expect(wrapper.emitted('select-code')).toEqual([[code]])
    await wrapper.get(`[aria-label="复制编码 ${code}"]`).trigger('click')
    expect(wrapper.emitted('copy-code')).toEqual([[code]])
    expect(wrapper.find('.tool-mutation-items').exists()).toBe(false)
    wrapper.unmount()
  })

  it('groups a saved material archive and reference into read-only fields with both code actions', async () => {
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_material', toolResult: {
      success: true, executed: true, type: 'material_created', requiresUserAction: false,
      warnings: ['请核对仓库是否符合实际存放位置'],
      data: {
        code: '102804067', name: '带灯自复按钮开关', specs: 'T16-371HCPY/D4', unit: '个', safetyStock: 0, status: 1,
        category: '电器件', productCategory: '按钮开关', materialSource: '采购', location: '成品库',
        inspectionMethod: '免检', supplier: '温州金宏电器有限公司', productionGroup: '电器装配组', manager: '王国柱',
        inspectionMethodWarning: '沿用参考物料的历史检验方式（已停用），请核对检验设置',
        referenceMaterial: { code: '102804052', name: '带灯自复按钮开关', specs: 'T16-371HCPY 3.3VDC', unit: '个' },
        codeRule: '沿用分类编码前缀并顺延序号', bomAction: '仅创建物料档案，无需建立 BOM'
      }
    } })[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const form = wrapper.get('[aria-label="物料建档结果表单"]')
    expect(form.findAll('legend').map(legend => legend.text())).toEqual([
      '基础资料', '分类与采购', '参考物料（仅供建档参考）', '建档说明'
    ])
    const basic = form.get('[data-group="basic"]')
    expect(basic.text()).toContain('规格T16-371HCPY/D4')
    expect(basic.text()).toContain('安全库存0')
    expect(basic.text()).toContain('状态启用')
    const classification = form.get('[data-group="classification"]')
    for (const value of ['电器件', '按钮开关', '采购', '成品库', '免检', '温州金宏电器有限公司', '电器装配组', '王国柱']) {
      expect(classification.text()).toContain(value)
    }
    expect(form.get('[data-group="reference-material"]').text()).toContain('规格T16-371HCPY 3.3VDC')
    expect(form.get('[data-group="notes"]').text()).toContain('编码规则沿用分类编码前缀并顺延序号')
    expect(form.get('[data-group="notes"]').text()).toContain('BOM处理仅创建物料档案，无需建立 BOM')
    for (const code of ['102804067', '102804052']) {
      await form.get(`[aria-label="复制编码 ${code}"]`).trigger('click')
      await form.get(`[aria-label="填入下一问 ${code}"]`).trigger('click')
    }
    expect(wrapper.emitted('copy-code')).toEqual([['102804067'], ['102804052']])
    expect(wrapper.emitted('select-code')).toEqual([['102804067'], ['102804052']])
    expect(wrapper.find('.mutation-facts').exists()).toBe(false)
    expect(wrapper.find('.mutation-materials').exists()).toBe(false)
    expect(wrapper.find('input, select, textarea, .tool-confirm-btn').exists()).toBe(false)
    expect(wrapper.get('.mutation-warning').text()).toContain('请核对仓库')
    expect(wrapper.findAll('.mutation-warning').map(warning => warning.text())).toContain('沿用参考物料的历史检验方式（已停用），请核对检验设置')
    wrapper.unmount()
  })

  it('normalizes saved material aliases and related names without losing zero or exposing internal fields', () => {
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_material', toolResult: {
      success: true, executed: true, type: 'material_created',
      data: {
        material_code: 'PART-01', material_name: '零件', specification: '完整型号 / 长规格 / D4',
        unit: { name: '个', secret: 'PRIVATE-UNIT' }, safety_stock: 0, status: '0',
        category_name: '电器件', product_category: { name: '按钮' }, material_source_name: '外购',
        location_name: '零件库', supplier: { name: '零件供应商', apiKey: 'PRIVATE-KEY' },
        manager_name: '王国柱', inspection_method: { name: '免检' },
        reference_material: { code: 'REF-01', material_code: 'REF-01', name: '参考零件', material_name: '参考零件', unit_name: '个', auto_matched: false },
        secret: 'PRIVATE-SECRET'
      }
    } })[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const form = wrapper.get('[aria-label="物料建档结果表单"]')
    expect(form.get('[data-group="basic"]').findAll('dd').map(field => field.text())).toEqual([
      'PART-01', '零件', '完整型号 / 长规格 / D4', '个', '0', '停用'
    ])
    expect(form.get('[data-group="classification"]').findAll('dd').map(field => field.text())).toEqual([
      '电器件', '按钮', '外购', '零件库', '免检', '零件供应商', '王国柱'
    ])
    const reference = form.get('[data-group="reference-material"]')
    expect(reference.findAll('dt').map(field => field.text())).toEqual(['编码', '名称', '规格', '单位', '自动匹配'])
    expect(reference.findAll('dd').map(field => field.text())).toEqual(['REF-01', '参考零件', '—', '个', '否'])
    expect(form.find('[data-group="notes"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/PRIVATE-|secret|apiKey|\[object Object\]/)
    wrapper.unmount()
  })

  it.each([
    { success: false }, { executed: false }, { executed: undefined },
    { requiresConfirmation: true }, { confirmationRequired: true }, { awaitingConfirmation: true },
    { status: 'pending_confirmation' }, { outcomeUnknown: true }, { outcome: 'unknown' }, { transactionCommitted: false }
  ])('does not show a saved material form for an unfinished or uncertain result: %j', state => {
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_material', toolResult: {
      success: true, executed: true, type: 'material_created', ...state,
      data: { code: 'NOT-SAVED', name: '未确认物料', safetyStock: 0 }
    } })[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(receipt.mutationDetails.formGroups).toEqual([])
    expect(wrapper.find('.tool-mutation-summary').exists()).toBe(false)
    wrapper.unmount()
  })

  it('describes only returned rows when a saved BOM response is truncated and retains zero adjustments', () => {
    const payload = finished('FINISHED-1', 'MODEL-1')
    payload.toolResult.data.clonedDetailsCount = 49
    payload.toolResult.data.adjustments = [{ materialCode: 'PART-01', oldQty: 2, newQty: 0, unit: '个' }]
    const receipt = normalizeMobileAiReceipts(payload)[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).toContain('已展示返回的 2 条 BOM 明细，保存共 49 条')
    expect(wrapper.text()).toContain('完整明细请到 BOM 页面核对')
    expect(wrapper.text()).toContain('克隆时用量调整')
    expect(wrapper.text()).toContain('调整后单台用量0')
    wrapper.unmount()
  })

  it.each([
    { success: false, executed: false, type: 'material_cloned' },
    { success: false, executed: true, type: 'material_cloned' },
    { success: true, executed: false, type: 'mutation_preview' },
    { success: true, executed: false, type: 'operation_recovery' },
  ])('keeps unconfirmed or failed results outside saved mutation details: %j', state => {
    const payload = finished('NOT-SAVED-1', 'MODEL-1')
    Object.assign(payload.toolResult, state)
    const receipt = normalizeMobileAiReceipts(payload)[0]
    expect(receipt.mutationDetails?.materials || []).toHaveLength(0)
    expect(receipt.mutationDetails?.sections || []).toHaveLength(0)
  })

  it('uses only business fields for successful receipt details and accepts canonical snake case inputs', () => {
    const payload = finished('FINISHED-1', 'MODEL-1')
    payload.toolResult.data.newMaterial = { code: 'FINISHED-1', name: '已保存成品', specs: 'MODEL-1', apiKey: 'PRIVATE-KEY' }
    payload.toolResult.data.items = [{ material_code: 'PART-01', material_name: '已保存子件', quantity: 0, base_quantity: 2, unit_name: '个', parent_id: 0, confirmation_token: 'PRIVATE-TOKEN' }]
    payload.toolResult.data.secret = 'PRIVATE-SECRET'
    const receipt = normalizeMobileAiReceipts(payload)[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).toContain('PART-01')
    expect(wrapper.text()).toContain('基数2')
    expect(wrapper.text()).not.toMatch(/PRIVATE-|apiKey|confirmation_token|secret/)
    wrapper.unmount()
  })

  it('shows numeric sub-BOM flags as business labels and retains the referenced BOM number', () => {
    const payload = finished('FINISHED-1', 'MODEL-1')
    payload.toolResult.data.items[0] = { materialCode: 'ASSEMBLY-1', quantity: 6, baseQuantity: 2, unit: '个', hasSubBom: 1, refBomId: 500 }
    const receipt = normalizeMobileAiReceipts(payload)[0]
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const text = wrapper.find('.tool-mutation-row').text()
    expect(text).toContain('BOM用量6')
    expect(text).toContain('基数2')
    expect(text).toContain('单台用量3')
    expect(text).toContain('引用子BOM是')
    expect(text).toContain('引用BOM编号500')
    wrapper.unmount()
  })

  it('does not turn missing quantity or base values into a calculated zero', () => {
    const payload = finished('FINISHED-1', 'MODEL-1')
    payload.toolResult.data.items = [{ materialCode: 'PART-01', quantity: '', baseQuantity: 2 },
      { materialCode: 'PART-02', quantity: 6 }]
    const receipt = normalizeMobileAiReceipts(payload)[0]
    expect(receipt.mutationDetails.sections[0].rows.every(row => !row.fields.some(field => field.label === '单台用量'))).toBe(true)
  })
})
