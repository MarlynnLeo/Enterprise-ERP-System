import { KeepAlive, defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, Picker, Popup, Switch, showToast } from 'vant'
import { qualityApi } from '@/api'
import SamplingConfig from '@/components/quality/SamplingConfig.vue'

const session = vi.hoisted(() => ({ auth: null, generation: 0 }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => session.auth }))
vi.mock('@/api', () => ({ qualityApi: { getAqlStandards: vi.fn() } }))
vi.mock('vant', async (importOriginal) => ({ ...(await importOriginal()), showToast: vi.fn() }))

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}
const rule = (id = 1, overrides = {}) => ({
  id,
  name: `AQL-${id}`,
  batchMin: 51,
  batchMax: 150,
  sampleSize: 20,
  aqlLevel: 1,
  acceptLimit: 1,
  rejectLimit: 2,
  ...overrides
})
const rules = [
  rule(),
  rule(2, { batchMin: 151, batchMax: 300, sampleSize: 32 }),
  rule(3, { batchMin: 2, batchMax: 5, sampleSize: 3 })
]
const record = (overrides) => ({
  id: 42,
  quantity: 100,
  status: 'in_progress',
  isFullInspection: false,
  isAql: true,
  note: '原记录',
  ...overrides
})
const failure = { response: { status: 400, data: { message: '旧抽样查询错误' } } }
let host
let page
let inspection
let editable
let visible
beforeEach(() => {
  vi.clearAllMocks()
  session.generation = 0
  session.auth = reactive({
    userId: 7,
    user: { id: 7 },
    getSessionGeneration: () => session.generation
  })
  qualityApi.getAqlStandards.mockReset().mockResolvedValue({ data: rules })
})
afterEach(() => {
  host?.unmount()
  host = undefined
  page = undefined
})
async function open(overrides = {}) {
  inspection = ref(record(overrides))
  editable = ref(true)
  visible = ref(true)
  const Away = defineComponent({ render: () => h('div', '其它页面') })
  const Host = defineComponent({
    setup: () => () =>
      h(KeepAlive, null, {
        default: () =>
          visible.value
            ? h(SamplingConfig, {
                inspection: inspection.value,
                editable: editable.value,
                'onUpdate:inspection': (value) => {
                  inspection.value = value
                }
              })
            : h(Away)
      })
  })
  host = mount(Host, { attachTo: document.body })
  page = host.findComponent(SamplingConfig)
  await flushPromises()
}
async function setVisible(value) {
  visible.value = value
  await flushPromises()
}
async function query() {
  const field = page
    .findAllComponents(Field)
    .find((candidate) => candidate.props('label') === 'AQL标准')
  expect(field).toBeDefined()
  await field.trigger('click')
  await flushPromises()
}
function columns() {
  return page.findComponent(Picker).props('columns')
}
async function closeOverlay() {
  page.findComponent(Popup).vm.$emit('update:show', false)
  await flushPromises()
}
async function select(option = columns()[0]) {
  page.findComponent(Picker).vm.$emit('confirm', { selectedOptions: [option] })
  await flushPromises()
}

describe('quality AQL picker ownership with real Vue and Vant', () => {
  test('preserves batch matching and the actual sampling payload', async () => {
    await open()
    await query()
    expect(columns().map((option) => option.value)).toEqual([1])
    await select()
    expect(inspection.value).toMatchObject({
      id: 42,
      quantity: 100,
      note: '原记录',
      isFullInspection: false,
      isAql: true,
      aqlStandardId: 1,
      aqlStandardName: 'AQL-1',
      sampleQuantity: 20,
      aqlLevel: 1,
      acceptLimit: 1,
      rejectLimit: 2
    })
    expect(page.vm.showPicker).toBe(false)
  })

  test('preserves the single-item batch exception and caps the sample to the batch quantity', async () => {
    await open({ quantity: 1 })
    await query()
    expect(columns().map((option) => option.value)).toEqual([3])
    expect(columns()[0].text).toContain('n=1')
    await select()
    expect(inspection.value.sampleQuantity).toBe(1)
  })

  test.each(['success', 'error'])(
    'new queries reject an older %s before writing options or notifying',
    async (outcome) => {
      const old = deferred()
      qualityApi.getAqlStandards
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce({ data: [rule(9)] })
      await open()
      await query()
      await query()
      if (outcome === 'success') old.resolve({ data: [rule(8)] })
      else old.reject(failure)
      await flushPromises()
      expect(columns().map((option) => option.value)).toEqual([9])
      expect(showToast).not.toHaveBeenCalled()
    }
  )

  test.each(['success', 'error'])(
    'overlay closing rejects a pending %s and fresh reopening stays current',
    async (outcome) => {
      const old = deferred()
      await open()
      await query()
      qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
      await query()
      await closeOverlay()
      if (outcome === 'success') old.resolve({ data: [rule(8)] })
      else old.reject(failure)
      await flushPromises()
      expect(page.vm.showPicker).toBe(false)
      expect(showToast).not.toHaveBeenCalled()
      await query()
      expect(columns().map((option) => option.value)).toEqual([1])
    }
  )

  test.each(['success', 'error'])(
    'KeepAlive leave and resume cannot revive an older %s',
    async (outcome) => {
      const old = deferred()
      qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
      await open()
      await query()
      await setVisible(false)
      await setVisible(true)
      if (outcome === 'success') old.resolve({ data: [] })
      else old.reject(failure)
      await flushPromises()
      expect(page.vm.showPicker).toBe(false)
      expect(showToast).not.toHaveBeenCalled()
      await query()
      expect(columns().map((option) => option.value)).toEqual([1])
    }
  )

  test('stops pagination after leave, including after reactivation', async () => {
    const next = deferred()
    qualityApi.getAqlStandards
      .mockResolvedValueOnce({ data: { list: [rule()], total: 3 } })
      .mockReturnValueOnce(next.promise)
    await open()
    await query()
    expect(qualityApi.getAqlStandards).toHaveBeenCalledTimes(2)
    await setVisible(false)
    await setVisible(true)
    next.resolve({ data: { list: [rule(8)], total: 3 } })
    await flushPromises()
    expect(qualityApi.getAqlStandards).toHaveBeenCalledTimes(2)
    expect(page.vm.showPicker).toBe(false)
  })

  test('a changed batch cannot be overwritten by its old query', async () => {
    const old = deferred()
    qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
    await open()
    await query()
    inspection.value = { ...inspection.value, quantity: 1 }
    await flushPromises()
    await query()
    old.resolve({ data: [rule(8)] })
    await flushPromises()
    expect(columns().map((option) => option.value)).toEqual([3])
    expect(showToast).not.toHaveBeenCalled()
  })

  test('entering a readonly or submitting phase invalidates the picker query', async () => {
    const old = deferred()
    qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
    await open()
    await query()
    editable.value = false
    await flushPromises()
    old.resolve({ data: [rule(8)] })
    await flushPromises()
    expect(page.vm.showPicker).toBe(false)
    expect(showToast).not.toHaveBeenCalled()
    editable.value = true
    await flushPromises()
    await query()
    expect(columns().map((option) => option.value)).toEqual([1])
  })

  test('choosing full inspection invalidates its old AQL query', async () => {
    const old = deferred()
    qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
    await open()
    await query()
    page.findComponent(Switch).vm.$emit('update:modelValue', true)
    await flushPromises()
    old.resolve({ data: [rule(8)] })
    await flushPromises()
    expect(inspection.value.isFullInspection).toBe(true)
    expect(inspection.value.isAql).toBe(false)
    expect(page.vm.showPicker).toBe(false)
    expect(showToast).not.toHaveBeenCalled()
  })

  test('a stale picker choice cannot alter another inspection', async () => {
    await open()
    await query()
    const previous = columns()[0]
    inspection.value = record({ id: 99, quantity: 1 })
    await flushPromises()
    await select(previous)
    expect(inspection.value.aqlStandardId).toBeUndefined()
    await query()
    await select()
    expect(inspection.value).toMatchObject({ id: 99, aqlStandardId: 3, sampleQuantity: 1 })
  })

  test.each(['success', 'error'])(
    'same-user relogin rejects the old actor’s %s',
    async (outcome) => {
      const old = deferred()
      qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
      await open()
      await query()
      session.generation++
      session.auth.userId = null
      session.auth.user = null
      await flushPromises()
      session.auth.user = { id: 7 }
      session.auth.userId = 7
      await flushPromises()
      await query()
      if (outcome === 'success') old.resolve({ data: [] })
      else old.reject(failure)
      await flushPromises()
      expect(columns().map((option) => option.value)).toEqual([1])
      expect(showToast).not.toHaveBeenCalled()
    }
  )

  test.each(['success', 'error'])('unmount rejects the pending %s', async (outcome) => {
    const old = deferred()
    qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
    await open()
    await query()
    host.unmount()
    host = undefined
    if (outcome === 'success') old.resolve({ data: [] })
    else old.reject(failure)
    await flushPromises()
    expect(showToast).not.toHaveBeenCalled()
  })

  test('hidden picker and full-mode actions do not dispatch or mutate', async () => {
    await open()
    await setVisible(false)
    await page.vm.openAql()
    page.vm.setFull(true)
    await flushPromises()
    expect(qualityApi.getAqlStandards).not.toHaveBeenCalled()
    expect(inspection.value.isFullInspection).toBe(false)
  })
})
