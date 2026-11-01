import { defineComponent, h, nextTick, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'

const ElDialogStub = defineComponent({
  name: 'ElDialogStub',
  props: {
    modelValue: Boolean,
    width: [String, Number],
    fullscreen: Boolean
  },
  emits: ['update:modelValue'],
  template: '<section><slot name="header"/><slot/><slot name="footer"/></section>'
})

const ElButtonStub = defineComponent({
  name: 'ElButtonStub',
  emits: ['click'],
  template: '<button type="button" @click="$emit(\'click\')"><slot/></button>'
})

const mountDialog = (props = {}, slots = {}) =>
  mount(AppDialog, {
    props: { modelValue: true, ...props },
    slots,
    global: {
      stubs: {
        'el-dialog': ElDialogStub,
        'el-button': ElButtonStub,
        teleport: true
      },
      directives: {
        loading: {}
      }
    }
  })

describe('AppDialog interaction contract', () => {
  test('uses an explicit width instead of the default view width', () => {
    const wrapper = mountDialog({ mode: 'view', width: '960px', title: 'BOM' })
    expect(wrapper.findComponent(ElDialogStub).props('width')).toBe('960px')
  })

  test('content-width only affects body padding, not chrome width', () => {
    const wrapper = mountDialog({ mode: 'view', contentWidth: 'wide', title: 'Detail' })
    expect(wrapper.findComponent(ElDialogStub).props('width')).toBe('fit-content')
  })

  test('uses adaptive fit-content by default and forwards close state', async () => {
    const wrapper = mountDialog({ mode: 'view', title: 'Detail' })
    const dialog = wrapper.findComponent(ElDialogStub)

    expect(dialog.props('width')).toBe('fit-content')
    dialog.vm.$emit('update:modelValue', false)
    await nextTick()

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  test.each(['form', 'view', 'preview'])('%s waits for its first complete content and keeps the dialog during later loading', async mode => {
    const wrapper = mountDialog({ mode, loading: true }, { default: '<p>已加载内容</p>' })
    const dialog = wrapper.findComponent(ElDialogStub)
    expect(dialog.props('modelValue')).toBe(false)
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载')
    await wrapper.setProps({ loading: false })
    expect(dialog.props('modelValue')).toBe(true)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    await wrapper.setProps({ loading: true })
    expect(dialog.props('modelValue')).toBe(true)
    expect(wrapper.text()).toContain('已加载内容')
    expect(wrapper.get('.app-dialog__content').attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[inert]').exists()).toBe(true)
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(true)
    wrapper.unmount()
  })

  test('uses detail and navigation loading for first opening and ignores completion after cancellation', async () => {
    const wrapper = mountDialog({ mode: 'view', detailLoading: true })
    const dialog = wrapper.findComponent(ElDialogStub)
    expect(dialog.props('modelValue')).toBe(false)
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    await wrapper.setProps({ modelValue: false, detailLoading: false })
    expect(dialog.props('modelValue')).toBe(false)
    await wrapper.setProps({ modelValue: true, detailNavigation: { loading: true } })
    expect(dialog.props('modelValue')).toBe(false)
    await wrapper.setProps({ detailNavigation: { loading: false } })
    expect(dialog.props('modelValue')).toBe(true)
    wrapper.unmount()
  })

  test('resets readiness on close so reopening cannot show the previous record during loading', async () => {
    const wrapper = mountDialog({ mode: 'view' })
    const dialog = wrapper.findComponent(ElDialogStub)
    expect(dialog.props('modelValue')).toBe(true)
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true, loading: true })
    expect(dialog.props('modelValue')).toBe(false)
    await wrapper.setProps({ loading: false })
    expect(dialog.props('modelValue')).toBe(true)
    wrapper.unmount()
  })

  test('pending cancellation respects before-close and forwards dialog attributes', async () => {
    let finishClose
    const beforeClose = vi.fn(done => { finishClose = done })
    const wrapper = mountDialog({ loading: true, beforeClose, 'data-dialog-owner': 'preview' })
    expect(wrapper.findComponent(ElDialogStub).attributes('data-dialog-owner')).toBe('preview')
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    expect(beforeClose).toHaveBeenCalledOnce()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    finishClose()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  test('Escape cancels pending loading with the same close policy as a presented dialog', async () => {
    const wrapper = mount(AppDialog, {
      attachTo: document.body,
      props: { modelValue: true, loading: true, closeOnPressEscape: false },
      global: { stubs: { 'el-dialog': ElDialogStub, 'el-button': ElButtonStub } },
    })
    await nextTick()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.setProps({ closeOnPressEscape: true })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  test('reserves action space while refreshing and removes unsafe record buttons', async () => {
    const wrapper = mountDialog({ mode: 'view', detailRecord: { id: 1 } }, {
      'record-actions': () => h('button', { class: 'record-action' }, '编辑')
    })
    const actions = wrapper.get('.app-dialog__record-actions')
    vi.spyOn(actions.element, 'getBoundingClientRect').mockReturnValue({ width: 144, height: 32 })
    await wrapper.setProps({ detailLoading: true })
    expect(actions.element.style.minWidth).toBe('144px')
    expect(actions.element.style.minHeight).toBe('32px')
    expect(wrapper.find('.record-action').exists()).toBe(false)
    await wrapper.setProps({ detailLoading: false })
    expect(actions.element.style.minWidth).toBe('')
    expect(wrapper.find('.record-action').exists()).toBe(true)
    wrapper.unmount()
  })

  test('preview fullscreen button changes the dialog state', async () => {
    const wrapper = mountDialog({ mode: 'preview', title: 'Preview' })
    expect(wrapper.findComponent(ElDialogStub).props('fullscreen')).toBe(false)

    await wrapper.get('button').trigger('click')

    expect(wrapper.findComponent(ElDialogStub).props('fullscreen')).toBe(true)
    expect(wrapper.findComponent(ElDialogStub).props('width')).toBe('100%')
  })

  test('uses one explicit navigation bar and retains footer and scoped record actions', async () => {
    const previous = vi.fn()
    const next = vi.fn()
    const sourceNavigation = vi.fn()
    const record = { id: 7 }
    const wrapper = mountDialog({
      mode: 'view', detailRecord: record,
      detailSource: { getDetailNavigation: sourceNavigation },
      detailNavigation: { hasPrevious: false, hasNext: true, previous, next }
    }, {
      'record-actions': ({ row }) => h('button', { class: 'record-action' }, `编辑 ${row.id}`),
      footer: () => h('button', { class: 'print-action' }, '打印')
    })
    expect(wrapper.findAll('.app-dialog__navigation')).toHaveLength(1)
    const buttons = wrapper.findAll('.app-dialog__navigation button')
    expect(buttons[0].attributes()).toHaveProperty('disabled')
    expect(buttons[1].attributes()).not.toHaveProperty('disabled')
    await buttons[1].trigger('click')
    expect(next).toHaveBeenCalledOnce()
    expect(sourceNavigation).not.toHaveBeenCalled()
    expect(wrapper.get('.record-action').text()).toBe('编辑 7')
    expect(wrapper.get('.print-action').text()).toBe('打印')
    await wrapper.setProps({ detailLoading: true })
    expect(wrapper.findAll('.app-dialog__navigation button').every(button => 'disabled' in button.attributes())).toBe(true)
    expect(wrapper.find('.record-action').exists()).toBe(false)
  })

  test('accepts a component ref as source and keeps actions reactive for the current record', async () => {
    const record = ref({ id: 1, status: '草稿' })
    const recordSource = ref(null)
    const detailSource = {
      getDetailNavigation: () => ({ hasPrevious: false, hasNext: false }),
      getDetailRecord: row => row,
      getDetailKey: row => row.id,
      hasRecordActions: () => true,
      renderRecordActions: row => h('button', { class: 'source-action' }, `${row.id} ${row.status}`)
    }
    const ListSource = defineComponent({
      setup(_, { expose }) {
        expose(detailSource)
        return () => null
      }
    })
    const Harness = defineComponent({
      components: { AppDialog, ListSource },
      setup: () => ({ record, recordSource }),
      template: '<ListSource ref="recordSource"/><AppDialog mode="view" :model-value="true" :detail-source="recordSource" :detail-record="record"/>'
    })
    const wrapper = mount(Harness, {
      global: { stubs: { 'el-dialog': ElDialogStub, 'el-button': ElButtonStub }, directives: { loading: {} } }
    })
    await nextTick()
    expect(wrapper.get('.source-action').text()).toBe('1 草稿')
    record.value.status = '已确认'
    await nextTick()
    expect(wrapper.get('.source-action').text()).toBe('1 已确认')
    record.value = { id: 2, status: '草稿' }
    await nextTick()
    expect(wrapper.get('.source-action').text()).toBe('2 草稿')
    await wrapper.get('.app-dialog__footer-actions button').trigger('click')
    expect(wrapper.getComponent(AppDialog).emitted('update:modelValue')).toEqual([[false]])
    wrapper.unmount()
  })

  test.each(['form', 'preview'])('%s mode hides detail navigation and record actions', mode => {
    const source = reactive({ getDetailNavigation: vi.fn(), hasRecordActions: () => true })
    const wrapper = mountDialog({ mode, detailRecord: { id: 1 }, detailSource: source,
      detailNavigation: { hasNext: true, next: vi.fn() } }, {
      'record-actions': () => h('button', '编辑')
    })
    expect(wrapper.find('.app-dialog__navigation').exists()).toBe(false)
    expect(wrapper.find('.app-dialog__record-actions').exists()).toBe(false)
    expect(source.getDetailNavigation).not.toHaveBeenCalled()
  })
})
