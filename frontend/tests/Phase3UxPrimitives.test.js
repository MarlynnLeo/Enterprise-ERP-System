import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import MasterDataSelect from '@/components/common/MasterDataSelect.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import LayoutContent from '@/components/layout/LayoutContent.vue'
import { useVisibilityInterval } from '@/composables/useVisibilityInterval'
import { ALL_DATA_YEARS, resetDataYearToCurrent, selectedDataYear } from '@/utils/dataYear'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))

const SelectStub = {
  props: ['modelValue', 'remoteMethod', 'loading'],
  emits: ['update:modelValue', 'visible-change', 'focus', 'change'],
  template: `
    <div>
      <input aria-label="远程搜索" @focus="$emit('focus')" @input="remoteMethod?.($event.target.value)" />
      <select :value="modelValue" @change="$emit('update:modelValue', Number($event.target.value)); $emit('change', Number($event.target.value))">
        <slot />
      </select>
    </div>
  `,
}
const OptionStub = { props: ['value', 'label'], template: '<option :value="value">{{ label }}</option>' }

let wrapper
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.useRealTimers()
  resetDataYearToCurrent()
})

describe('MasterDataSelect & Phase 3 UX primitives', () => {
  test('MasterDataSelect debounces non-empty search, retains selectedItems and ignores stale responses', async () => {
    vi.useFakeTimers()
    let resolveSlow
    const fetchOptions = vi.fn((kw) => {
      if (kw === 'OLD') {
        return new Promise((r) => {
          resolveSlow = r
        })
      }
      return Promise.resolve([{ id: 2, code: 'M02', name: '新物料' }])
    })

    wrapper = mount(MasterDataSelect, {
      props: {
        modelValue: 99,
        selectedItems: [{ id: 99, code: 'M99', name: '已预选物料' }],
        fetchOptions,
      },
      global: {
        stubs: { ElSelect: SelectStub, ElOption: OptionStub },
      },
    })

    const input = wrapper.get('input[aria-label="远程搜索"]')
    await input.trigger('focus')
    await flushPromises()
    expect(fetchOptions).toHaveBeenCalledTimes(1)

    await input.setValue('O')
    await input.setValue('OL')
    await input.setValue('OLD')
    expect(fetchOptions).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    expect(fetchOptions).toHaveBeenCalledTimes(2)

    await input.setValue('NEW')
    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    expect(fetchOptions).toHaveBeenCalledTimes(3)

    resolveSlow([{ id: 88, code: 'M88', name: '过期响应' }])
    await flushPromises()

    const html = wrapper.html()
    expect(html).toContain('M99 - 已预选物料')
    expect(html).toContain('M02 - 新物料')
    expect(html).not.toContain('过期响应')
  })

  test('useVisibilityInterval pauses when hidden or KeepAlive-deactivated and cleans up on unmount', async () => {
    vi.useFakeTimers()
    const tick = vi.fn()
    const visible = ref(true)
    const Poller = defineComponent({
      setup() {
        useVisibilityInterval(tick, 1000)
        return () => h('div', 'poller')
      },
    })
    const Host = defineComponent({
      setup() {
        return () => h(KeepAlive, null, { default: () => (visible.value ? h(Poller) : h('div', 'idle')) })
      },
    })

    wrapper = mount(Host)
    await vi.advanceTimersByTimeAsync(2500)
    expect(tick).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(3000)
    expect(tick).toHaveBeenCalledTimes(2)

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1100)
    expect(tick).toHaveBeenCalledTimes(3)

    visible.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(3000)
    expect(tick).toHaveBeenCalledTimes(3)
  })

  test('EmptyState displays year shortcut and switches to ALL_DATA_YEARS', async () => {
    wrapper = mount(EmptyState, {
      props: { description: '暂无采购订单' },
      global: { stubs: { 'el-empty': { props: ['description'], template: '<div>{{ description }}</div>' } } },
    })

    expect(wrapper.text()).toContain(`当前仅展示 ${selectedDataYear.value} 年数据`)
    await wrapper.get('button.erp-empty-year-btn').trigger('click')
    expect(selectedDataYear.value).toBe(ALL_DATA_YEARS)
    expect(wrapper.find('.erp-empty-year-hint').exists()).toBe(false)
  })

  test('LayoutContent KeepAlive evicts closed tab instances and excludes /create routes', async () => {
    const mounts = { list: 0, create: 0 }
    const unmounts = { list: 0, create: 0 }
    const makePage = (key) =>
      defineComponent({
        setup() {
          mounts[key] += 1
          return () => h('div', key)
        },
        beforeUnmount() {
          unmounts[key] += 1
        },
      })

    const Shell = defineComponent({
      setup() {
        return () => h(LayoutContent, { tabbed: true })
      },
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: Shell,
          children: [
            { path: 'orders', component: makePage('list') },
            { path: 'orders/create', component: makePage('create') },
          ],
        },
      ],
    })

    await router.push('/orders')
    await router.isReady()
    wrapper = mount(RouterView, {
      global: {
        plugins: [router],
        stubs: { 'el-main': { template: '<main><slot /></main>' } },
      },
    })
    expect(mounts.list).toBe(1)

    await router.push('/orders/create')
    await flushPromises()
    expect(mounts.create).toBe(1)

    await router.push('/orders')
    await flushPromises()
    expect(mounts.list).toBe(1)
    expect(unmounts.create).toBe(1)

    window.dispatchEvent(new CustomEvent('erp:tabs-closed', { detail: { paths: ['/orders'] } }))
    await nextTick()
    await router.push('/orders/create')
    await flushPromises()
    await router.push('/orders')
    await flushPromises()
    expect(mounts.list).toBe(2)
  })
})
