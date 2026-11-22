import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, test, vi } from 'vitest'

const { receivedProps, mockMethods } = vi.hoisted(() => ({
  receivedProps: [],
  mockMethods: {
    focus: vi.fn(),
    blur: vi.fn(),
    handleOpen: vi.fn(),
    handleClose: vi.fn()
  }
}))

vi.mock('element-plus/es/components/date-picker/index', () => ({
  ElDatePicker: defineComponent({
    name: 'ElDatePicker',
    inheritAttrs: false,
    setup(_props, { attrs, expose, slots }) {
      expose(mockMethods)
      return () => {
        receivedProps.push({ ...attrs })
        return h('div', { class: 'mock-el-date-picker', 'data-unlink-panels': String(attrs.unlinkPanels) }, slots.default?.())
      }
    }
  })
}))

import ErpDatePicker, { RANGE_DATE_PICKER_TYPES } from '@/components/ui/ErpDatePicker'
import { resolveElementPlusComponent } from '../vite.config.mjs'

describe('ErpDatePicker range defaults', () => {
  test('enables unlinkPanels by default for every range picker type', () => {
    for (const type of RANGE_DATE_PICKER_TYPES) {
      receivedProps.length = 0
      const wrapper = mount(ErpDatePicker, {
        attrs: { type, rangeSeparator: '至' }
      })
      expect(receivedProps.at(-1)).toMatchObject({ type, unlinkPanels: true })
      wrapper.unmount()
    }
  })

  test('respects explicit unlink-panels=false opt-out in camelCase or kebab-case', () => {
    receivedProps.length = 0
    const camelWrapper = mount(ErpDatePicker, {
      attrs: { type: 'daterange', unlinkPanels: false }
    })
    expect(receivedProps.at(-1).unlinkPanels).toBe(false)
    camelWrapper.unmount()

    receivedProps.length = 0
    const kebabWrapper = mount(ErpDatePicker, {
      attrs: { type: 'daterange', 'unlink-panels': false }
    })
    expect(receivedProps.at(-1)['unlink-panels']).toBe(false)
    expect(receivedProps.at(-1).unlinkPanels).toBeUndefined()
    kebabWrapper.unmount()
  })

  test('does not alter non-range date picker types', () => {
    for (const type of ['date', 'datetime', 'month', 'year']) {
      receivedProps.length = 0
      const wrapper = mount(ErpDatePicker, {
        attrs: { type }
      })
      expect(receivedProps.at(-1).unlinkPanels).toBeUndefined()
      wrapper.unmount()
    }
  })

  test('exposes native ElDatePicker imperative methods', () => {
    const wrapper = mount(ErpDatePicker, { attrs: { type: 'daterange' } })
    wrapper.vm.focus()
    wrapper.vm.blur()
    wrapper.vm.handleOpen()
    wrapper.vm.handleClose()
    expect(mockMethods.focus).toHaveBeenCalledTimes(1)
    expect(mockMethods.blur).toHaveBeenCalledTimes(1)
    expect(mockMethods.handleOpen).toHaveBeenCalledTimes(1)
    expect(mockMethods.handleClose).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  test('vite resolver routes ElDatePicker through ErpDatePicker while preserving CSS side effects', () => {
    expect(resolveElementPlusComponent('ElDatePicker')).toEqual({
      name: 'ErpDatePicker',
      from: '@/components/ui/ErpDatePicker',
      sideEffects: 'element-plus/es/components/date-picker/style/css'
    })
  })
})
