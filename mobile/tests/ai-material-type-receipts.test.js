import { expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import { normalizeMobileAiReceipts } from '../src/constants/aiConstants'
import AiReceiptDetails from '../src/components/AiReceiptDetails.vue'

const receipt = (materialType) => ({
  toolUsed: 'clone_material_and_bom',
  toolResult: {
    success: true,
    executed: true,
    type: 'material_cloned',
    requiresUserAction: true,
    data: {
      newMaterial: {
        code: '300120002',
        name: '合成装配档案',
        specs: 'PART-42 NEW',
        unit: '个',
        ...(materialType ? { materialType } : {})
      },
      sourceMaterial: {
        code: '300120001',
        name: '参考装配档案',
        specs: 'PART-42',
        unit: '个',
        materialType: 'component'
      },
      bomId: 902,
      version: 'V1.1',
      bomCloned: true,
      status: 'draft',
      approvalStatus: 'unapproved',
      detailsCount: 1,
      items: [
        {
          materialCode: 'STOP-01',
          materialName: '历史关键件',
          quantity: 4,
          baseQuantity: 1,
          unit: '个',
          isCritical: true
        }
      ],
      bomDependencyReview: {
        message: '历史停用子件 STOP-01 已原样保留，审核前需处理。',
        requiresResolutionBeforeApproval: true
      }
    }
  }
})
const mountReceipt = (value) =>
  mount(AiReceiptDetails, { props: { receipt: normalizeMobileAiReceipts(value)[0] } })

test.each([
  ['component', '零部件'],
  ['semi_finished', '半成品'],
  ['finished_goods', '成品'],
  ['raw_material', '原材料'],
  ['packaging', '包装物']
])(
  'the actual mobile receipt presents a %s BOM clone with the correct type and review warning',
  (type, label) => {
    const wrapper = mountReceipt(receipt(type))
    expect(wrapper.get('.material-role').text()).toBe(`新增${label}`)
    expect(wrapper.get('.tool-mutation-summary h4').text()).toBe(`${label}与 BOM 保存结果`)
    const first = wrapper.get('.mutation-materials li')
    expect(first.text()).toContain('物料类型' + label)
    expect(first.text()).toContain('300120002')
    expect(first.text()).toContain('PART-42 NEW')
    expect(wrapper.get('.mutation-warning').text()).toContain('STOP-01')
    expect(wrapper.text()).toContain('未审核')
    expect(wrapper.findAll('.tool-mutation-row')).toHaveLength(1)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    wrapper.unmount()
  }
)

test('independent component creation shows its type and says it did not copy a BOM', () => {
  const wrapper = mountReceipt({
    toolUsed: 'create_material',
    toolResult: {
      success: true,
      executed: true,
      type: 'material_created',
      requiresUserAction: false,
      data: {
        code: '300130002',
        name: '自制定位件',
        specs: 'PIN-42 NEW',
        unit: '个',
        material_type: 'component',
        status: 1,
        materialSource: '自制',
        bomCloned: false,
        bomAction: '仅创建物料档案，未复制BOM'
      }
    }
  })
  const form = wrapper.get('[aria-label="物料建档结果表单"]')
  const fields = Object.fromEntries(
    form.findAll('dt').map((dt) => [dt.text(), dt.element.nextElementSibling.textContent])
  )
  expect(fields['物料类型']).toBe('零部件')
  expect(fields['BOM处理']).toBe('仅创建物料档案，未复制BOM')
  expect(wrapper.get('.tool-mutation-summary h4').text()).toBe('零部件建档结果')
  expect(form.text()).toContain('300130002')
  expect(form.text()).toContain('PIN-42 NEW')
  expect(wrapper.findAll('.tool-mutation-row')).toHaveLength(0)
  expect(wrapper.text()).not.toContain('BOM 已生成草稿')
  wrapper.unmount()
})

test('old mobile records cannot infer a new target type from a reference or a numeric code', () => {
  const value = receipt()
  value.toolResult.data.sourceMaterial.materialType = 'finished_goods'
  const wrapper = mountReceipt(value)
  expect(wrapper.get('.material-role').text()).toBe('新物料')
  expect(wrapper.get('.mutation-materials li').text()).not.toContain('物料类型')
  expect(wrapper.get('.mutation-warning').text()).toContain('STOP-01')
  wrapper.unmount()
})

test('typed unexecuted receipts keep the existing non-success display guard', () => {
  const value = receipt('component')
  value.toolResult.executed = false
  const wrapper = mountReceipt(value)
  expect(wrapper.find('.tool-mutation-summary').exists()).toBe(false)
  wrapper.unmount()
})
