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
