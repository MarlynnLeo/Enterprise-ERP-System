import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref, Teleport } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import BatchActionBar from '@/components/common/BatchActionBar.vue'

const auth = vi.hoisted(() => ({ permissionsLoaded: true, hasPermission: vi.fn(() => true) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('pinia', () => ({ getActivePinia: () => ({}) }))
vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/button/index', async () => {
  const { defineComponent, h } = await import('vue')
  return { ElButton: defineComponent({
    name: 'ElButton', props: ['disabled', 'loading', 'type', 'size', 'icon'], emits: ['click'],
    setup: (props, { emit, slots }) => () => h('button', { disabled: props.disabled || props.loading, onClick: event => emit('click', event) }, slots.default?.())
  }) }
})
const DialogStub = defineComponent({
  name: 'AppDialog', props: ['modelValue', 'title'],
  setup: (props, { slots }) => () => props.modelValue ? h('section', { role: 'dialog' }, [h('h2', props.title), slots.default?.(), slots.footer?.()]) : null
})
const wrappers = []
const createBar = props => {
  const wrapper = mount(BatchActionBar, { props, global: { stubs: { AppDialog: DialogStub } } })
  wrappers.push(wrapper)
  return wrapper
}
const button = (wrapper, text) => wrapper.findAll('button').find(node => node.text().startsWith(text))
const createCachedBar = props => {
  const active = ref(true)
  const TeleportDialogStub = defineComponent({
    name: 'AppDialog', inheritAttrs: false, props: ['modelValue', 'title'],
    setup: (dialogProps, { slots }) => () => dialogProps.modelValue
      ? h(Teleport, { to: 'body' }, h('section', { role: 'dialog' }, [h('h2', dialogProps.title), slots.default?.(), slots.footer?.()])) : null
  })
  const OtherPage = defineComponent({ name: 'OtherPage', setup: () => () => h('main', '另一个页面') })
  const Host = defineComponent({
    setup: () => () => h(KeepAlive, null, { default: () => active.value ? h(BatchActionBar, props) : h(OtherPage) })
  })
  const wrapper = mount(Host, { attachTo: document.body, global: { stubs: { AppDialog: TeleportDialogStub } } })
  wrappers.push(wrapper)
  return { wrapper, active, bar: wrapper.findComponent(BatchActionBar) }
}
const clickDialogButton = async text => {
  const node = [...document.querySelectorAll('[role="dialog"] button')].find(item => item.textContent.startsWith(text))
  expect(node).toBeDefined()
  node.click()
  await flushPromises()
}
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()); auth.hasPermission.mockReturnValue(true) })

describe('batch action interaction', () => {
  test('explains unavailable operations without requiring the disabled button to open a dialog', async () => {
    const wrapper = createBar({ rows: [{ id: 1, status: 'approved' }], actions: [{
      key: 'delete', label: '删除', canRun: () => false, skipReason: () => '已审核单据不可删除', execute: vi.fn()
    }] })
    expect(button(wrapper, '批量删除').attributes('disabled')).toBeDefined()
    await button(wrapper, '不可用原因').trigger('click')
    expect(wrapper.get('[role="dialog"]').text()).toContain('已审核单据不可删除')
  })

  test('shows uncertain writes for reconciliation and retries only definite failures', async () => {
    const execute = vi.fn(async row => {
      if (row.id === 1) throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })
      if (row.id === 2 && execute.mock.calls.length === 2) throw new Error('当前状态不允许')
      return { success: true }
    })
    const wrapper = createBar({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }], actions: [{ key: 'push', label: '下推', execute }] })
    await button(wrapper, '批量下推').trigger('click')
    await button(wrapper, '确认下推').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('待核对 1 条')
    expect(wrapper.emitted('complete')[0][0].unknown.map(result => result.row.id)).toEqual([1])
    await button(wrapper, '重试失败项').trigger('click')
    await button(wrapper, '确认下推').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2, 3, 2])
    expect(wrapper.text()).toContain('待核对 1 条')
    expect(button(wrapper, '重试失败项')).toBeUndefined()
  })

  test('prepares every selected record and accepts each detail quantity in one confirmation', async () => {
    const execute = vi.fn()
    const wrapper = createBar({ rows: [{ id: 1 }, { id: 2 }], actions: [{ key: 'receive', label: '到货', execute,
      prepare: async row => ({ ...row, items: [{ id: row.id, materialName: `物料${row.id}`, remaining: row.id * 5, receiveQuantity: row.id * 5 }] }),
      quantityItems: row => row.items || [], quantityKey: 'receiveQuantity', maxQuantity: item => item.remaining
    }] })
    await button(wrapper, '批量到货').trigger('click')
    await flushPromises()
    const inputs = wrapper.findAll('input[type="number"]')
    expect(inputs).toHaveLength(2)
    await inputs[0].setValue('3')
    await inputs[1].setValue('7')
    await button(wrapper, '确认到货').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.items[0].receiveQuantity)).toEqual([3, 7])
  })

  test('confirms once for the checked snapshot, refreshes once and retries only failed records', async () => {
    const execute = vi.fn(async row => { if (row.id === 2 && execute.mock.calls.length === 2) throw new Error('记录被占用'); return { success: true } })
    const refresh = vi.fn()
    const wrapper = createBar({ rows: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], actions: [{ key: 'delete', label: '删除', execute }], refresh })
    await button(wrapper, '批量删除').trigger('click')
    expect(execute).not.toHaveBeenCalled()
    await wrapper.setProps({ rows: [{ id: 3, name: 'C' }] })
    await button(wrapper, '确认删除').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2])
    expect(refresh).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('成功 1 条，失败 1 条')
    expect(wrapper.emitted('complete')[0][0].failures[0].row.id).toBe(2)
    await button(wrapper, '重试失败项').trigger('click')
    await button(wrapper, '确认删除').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2, 2])
    expect(wrapper.text()).toContain('删除 · 2 条记录')
    expect(wrapper.text()).toContain('成功 2 条，失败 0 条')
    expect(wrapper.emitted('complete')[1][0].successes.map(result => result.row.id)).toEqual([1, 2])
  })

  test('retains successful and skipped records in the result window after retrying a record without an id', async () => {
    const calls = []
    const execute = vi.fn(async row => {
      calls.push(row.name)
      if (row.name === 'B' && calls.length === 2) throw new Error('记录被占用')
      return { success: true }
    })
    const wrapper = createBar({ rows: [{ name: 'A', status: 'draft' }, { name: 'B', status: 'draft' }, { name: 'C', status: 'completed' }],
      actions: [{ key: 'delete', label: '删除', canRun: row => row.status === 'draft', execute }] })
    await button(wrapper, '批量删除').trigger('click')
    await button(wrapper, '确认删除').trigger('click')
    await flushPromises()
    await button(wrapper, '重试失败项').trigger('click')
    await button(wrapper, '确认删除').trigger('click')
    await flushPromises()
    expect(calls).toEqual(['A', 'B', 'B'])
    expect(wrapper.text()).toContain('删除 · 3 条记录')
    expect(wrapper.text()).toContain('成功 2 条，失败 0 条，跳过 1 条')
    expect(wrapper.emitted('complete')[1][0].results.map(result => [result.key, result.status])).toEqual([
      ['0', 'success'], ['1', 'success'], ['2', 'skipped']
    ])
  })

  test('retries a failed write with the confirmed reason, quantities and idempotency key without preparing it again', async () => {
    const prepare = vi.fn(async row => ({ ...row, items: [{ id: row.id, materialName: `物料${row.id}`, remaining: 10, receiveQuantity: 10 }] }))
    const attempts = new Map()
    const writes = []
    const execute = vi.fn(async (row, values) => {
      const payload = JSON.stringify({ id: row.id, quantity: row.items[0].receiveQuantity, reason: values.reason })
      if (!attempts.has(payload)) attempts.set(payload, `arrival-${attempts.size + 1}`)
      writes.push({ payload, key: attempts.get(payload) })
      if (row.id === 2 && writes.length === 2) throw new Error('网络中断')
      return { success: true }
    })
    const wrapper = createBar({ rows: [{ id: 1 }, { id: 2 }], actions: [{ key: 'receive', label: '到货', prepare, execute,
      fields: [{ key: 'reason', label: '到货原因', type: 'textarea', required: true }],
      quantityItems: row => row.items || [], quantityKey: 'receiveQuantity', maxQuantity: item => item.remaining
    }] })
    await button(wrapper, '批量到货').trigger('click')
    await flushPromises()
    await wrapper.get('textarea').setValue('本次到货')
    const quantities = wrapper.findAll('input[type="number"]')
    await quantities[0].setValue('3')
    await quantities[1].setValue('7')
    await button(wrapper, '确认到货').trigger('click')
    await flushPromises()
    await button(wrapper, '重试失败项').trigger('click')
    await flushPromises()
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(wrapper.get('textarea').element.value).toBe('本次到货')
    expect(wrapper.get('input[type="number"]').element.value).toBe('7')
    expect(wrapper.get('textarea').attributes('disabled')).toBeDefined()
    expect(wrapper.get('input[type="number"]').attributes('disabled')).toBeDefined()
    await button(wrapper, '确认到货').trigger('click')
    await flushPromises()
    expect(writes).toHaveLength(3)
    expect(writes[2]).toEqual(writes[1])
    expect(wrapper.text()).toContain('成功 2 条，失败 0 条')
  })

  test('prepares only the record that failed to load on retry and retains the prior successful write', async () => {
    const prepare = vi.fn(async row => {
      if (row.id === 2 && prepare.mock.calls.length === 2) throw new Error('读取失败')
      return { ...row, items: [{ id: row.id, remaining: 5, quantity: 5 }] }
    })
    const execute = vi.fn()
    const wrapper = createBar({ rows: [{ id: 1 }, { id: 2 }], actions: [{ key: 'receive', label: '到货', prepare, execute,
      quantityItems: row => row.items || [], maxQuantity: item => item.remaining
    }] })
    await button(wrapper, '批量到货').trigger('click')
    await flushPromises()
    await button(wrapper, '确认到货').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1])
    await button(wrapper, '重试失败项').trigger('click')
    await flushPromises()
    expect(prepare.mock.calls.map(([row]) => row.id)).toEqual([1, 2, 2])
    await button(wrapper, '确认到货').trigger('click')
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2])
    expect(wrapper.text()).toContain('到货 · 2 条记录')
    expect(wrapper.text()).toContain('成功 2 条，失败 0 条')
  })

  test('closes the teleported window when a cached page leaves and ignores its late preparation response', async () => {
    let releaseOldRead
    const prepare = vi.fn(row => prepare.mock.calls.length === 1
      ? new Promise(resolve => { releaseOldRead = resolve })
      : Promise.resolve({ ...row, items: [{ id: row.id, remaining: 8, quantity: 8 }] }))
    const { wrapper, active } = createCachedBar({ rows: [{ id: 1 }, { id: 2 }], actions: [{ key: 'receive', label: '到货', prepare, execute: vi.fn(),
      quantityItems: row => row.items || [], maxQuantity: item => item.remaining
    }] })
    await button(wrapper, '批量到货').trigger('click')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    active.value = false
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    active.value = true
    await nextTick()
    await button(wrapper, '批量到货').trigger('click')
    await flushPromises()
    releaseOldRead({ id: 1, items: [{ id: 1, remaining: 99, quantity: 99 }] })
    await flushPromises()
    expect(prepare.mock.calls.map(([row]) => row.id)).toEqual([1, 1, 2])
    expect([...document.querySelectorAll('[role="dialog"] input[type="number"]')].map(input => input.value)).toEqual(['8', '8'])
  })

  test('keeps an in-flight batch locked across page deactivation and preserves its successful results', async () => {
    const releases = []
    const execute = vi.fn(() => new Promise(resolve => releases.push(resolve)))
    const { wrapper, active, bar } = createCachedBar({ rows: [{ id: 1 }, { id: 2 }], actions: [{ key: 'delete', label: '删除', execute }] })
    await button(wrapper, '批量删除').trigger('click')
    await clickDialogButton('确认删除')
    expect(execute).toHaveBeenCalledOnce()
    active.value = false
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    active.value = true
    await nextTick()
    expect(button(wrapper, '批量删除').attributes('disabled')).toBeDefined()
    await button(wrapper, '批量删除').trigger('click')
    expect(execute).toHaveBeenCalledOnce()
    releases[0]({ success: true })
    await flushPromises()
    expect(execute).toHaveBeenCalledTimes(2)
    releases[1]({ success: true })
    await flushPromises()
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2])
    expect(bar.emitted('complete')[0][0].results.map(result => result.status)).toEqual(['success', 'success'])
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(button(wrapper, '批量删除').attributes('disabled')).toBeUndefined()
  })

  test('requires one shared reason and skips records that cannot be voided', async () => {
    const execute = vi.fn()
    const wrapper = createBar({ rows: [{ id: 1, status: 'draft' }, { id: 2, status: 'completed' }], actions: [{
      key: 'void', label: '作废', canRun: row => row.status === 'draft', execute,
      fields: [{ key: 'reason', label: '作废原因', type: 'textarea', required: true }]
    }] })
    await button(wrapper, '批量作废').trigger('click')
    expect(button(wrapper, '确认作废').attributes('disabled')).toBeDefined()
    await wrapper.get('textarea').setValue('重复录入')
    await button(wrapper, '确认作废').trigger('click')
    await flushPromises()
    expect(execute).toHaveBeenCalledExactlyOnceWith({ id: 1, status: 'draft' }, { reason: '重复录入' })
    expect(wrapper.text()).toContain('跳过 1 条')
  })

  test('a double submit cannot duplicate API calls and revoked permission blocks confirmation', async () => {
    let release
    const execute = vi.fn(() => new Promise(resolve => { release = resolve }))
    const wrapper = createBar({ rows: [{ id: 1 }], actions: [{ key: 'approve', label: '审核', permission: 'finance:approve', execute }] })
    await button(wrapper, '批量审核').trigger('click')
    auth.hasPermission.mockReturnValue(false)
    await button(wrapper, '确认审核').trigger('click')
    expect(execute).not.toHaveBeenCalled()
    auth.hasPermission.mockReturnValue(true)
    await button(wrapper, '确认审核').trigger('click')
    await button(wrapper, '确认审核').trigger('click')
    expect(execute).toHaveBeenCalledOnce()
    release({ success: true })
    await flushPromises()
  })

  test('refresh failure keeps successful writes successful and does not offer duplicate retries', async () => {
    const wrapper = createBar({ rows: [{ id: 1 }], actions: [{ key: 'delete', label: '删除', execute: vi.fn() }], refresh: async () => { throw new Error('网络中断') } })
    await button(wrapper, '批量删除').trigger('click')
    await button(wrapper, '确认删除').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('成功 1 条，失败 0 条')
    expect(wrapper.text()).toContain('列表刷新失败')
    expect(button(wrapper, '重试失败项')).toBeUndefined()
  })

  test('deduplicates toolbar badge counts by action.getKey when multiple detail lines share one document', async () => {
    const wrapper = createBar({
      rows: [
        { id: 1, rowKey: '1:10', isPosted: false },
        { id: 1, rowKey: '1:11', isPosted: false },
        { id: 2, rowKey: '2:20', isPosted: true },
        { id: 2, rowKey: '2:21', isPosted: true },
      ],
      actions: [{
        key: 'delete',
        label: '删除凭证',
        getKey: row => String(row.id),
        canRun: row => !row.isPosted,
        execute: vi.fn(),
      }],
    })
    expect(button(wrapper, '批量删除凭证').text().replace(/\s+/g, '')).toBe('批量删除凭证（1/2）')
  })
})
