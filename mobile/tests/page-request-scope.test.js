import { defineComponent, effectScope, h, KeepAlive, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { useDebounceFn, useDebouncedRef } from '@/composables/useDebounce'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keyed invalidation cannot revive old tokens and preserves independent requests', () => {
  const scope = effectScope()
  let requests
  scope.run(() => {
    requests = usePageRequestScope()
  })
  const old = requests.start('materials'),
    warehouse = requests.start('warehouses')
  requests.invalidate('materials')
  const current = requests.start('materials')
  expect(old()).toBe(false)
  expect(current()).toBe(true)
  expect(warehouse()).toBe(true)
  requests.invalidate()
  expect(current()).toBe(false)
  expect(warehouse()).toBe(false)
  scope.stop()
})

it('effect scope disposal permanently stops requests and invokes leave once', () => {
  const scope = effectScope(),
    leave = vi.fn()
  let requests
  scope.run(() => {
    requests = usePageRequestScope({ onLeave: leave })
  })
  const current = requests.start('data')
  scope.stop()
  expect(current()).toBe(false)
  expect(requests.start('data')()).toBe(false)
  requests.invalidate()
  expect(current()).toBe(false)
  expect(leave).toHaveBeenCalledTimes(1)
})

it('initial KeepAlive activation does not resume, and inactive tokens stay invalid after reactivation', async () => {
  const visible = ref(true),
    resume = vi.fn(),
    leave = vi.fn()
  let requests
  const page = defineComponent({
    setup() {
      requests = usePageRequestScope({ onResume: resume, onLeave: leave })
      return () => h('div')
    }
  })
  const other = defineComponent({ render: () => h('span') })
  const host = defineComponent({
    setup: () => () => h(KeepAlive, null, { default: () => (visible.value ? h(page) : h(other)) })
  })
  const wrapper = mount(host)
  try {
    const old = requests.start('data')
    expect(resume).not.toHaveBeenCalled()
    visible.value = false
    await nextTick()
    const hidden = requests.start('data')
    expect(old()).toBe(false)
    expect(hidden()).toBe(false)
    visible.value = true
    await nextTick()
    const current = requests.start('data')
    expect(resume).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledTimes(1)
    expect(old()).toBe(false)
    expect(hidden()).toBe(false)
    expect(current()).toBe(true)
  } finally {
    wrapper.unmount()
  }
  expect(requests.start('data')()).toBe(false)
  expect(leave).toHaveBeenCalledTimes(2)
})

it('function debounce has explicit cancellation and cannot schedule after scope disposal', () => {
  vi.useFakeTimers()
  const scope = effectScope(),
    callback = vi.fn()
  let debounced
  scope.run(() => {
    debounced = useDebounceFn(callback, 400)
  })
  debounced('old')
  debounced('current')
  vi.advanceTimersByTime(400)
  expect(callback).toHaveBeenCalledExactlyOnceWith('current')
  debounced('canceled')
  debounced.cancel()
  vi.advanceTimersByTime(400)
  debounced('disposed')
  scope.stop()
  debounced('after disposal')
  vi.advanceTimersByTime(400)
  expect(callback).toHaveBeenCalledTimes(1)
})

it('debounced refs release their queued callback when their scope stops', async () => {
  vi.useFakeTimers()
  const scope = effectScope(),
    source = ref('original')
  let debounced
  scope.run(() => {
    debounced = useDebouncedRef(source, 400)
  })
  source.value = 'queued'
  await nextTick()
  scope.stop()
  vi.advanceTimersByTime(400)
  expect(debounced.value).toBe('original')
})
