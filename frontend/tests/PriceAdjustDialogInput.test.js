import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'
import PriceAdjustDialog from '@/views/finance/pricing/components/PriceAdjustDialog.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

test('BOM adjustment identifies the material and keeps the pending request form locked', async () => {
  const wrapper = mount(PriceAdjustDialog, {
    props: { modelValue: true, form: { materialCode: 'M-001', materialName: '螺丝', originalPrice: 5, adjustedPrice: 6, adjustmentReason: '核对报价' } },
    global: { stubs: financeStubs, directives: financeDirectives },
  })
  try {
    expect(wrapper.get('[data-field="物料编码"] input').element.value).toBe('M-001')
    expect(wrapper.get('[data-field="物料名称"] input').element.value).toBe('螺丝')
    await wrapper.setProps({ submitting: true })
    const buttons = wrapper.findAll('button')
    expect(buttons.every(button => button.element.disabled)).toBe(true)
    wrapper.vm.handleClose()
    wrapper.vm.handleSave()
    wrapper.vm.updateFormField('adjustedPrice', 10)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.emitted('update:form')).toBeUndefined()
    expect(wrapper.emitted('save')).toBeUndefined()
  } finally { wrapper.unmount() }
})
