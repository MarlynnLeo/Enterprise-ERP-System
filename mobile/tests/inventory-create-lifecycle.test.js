import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button, Field, Form, NoticeBar, Popup, Search } from 'vant'
import CreateInbound from '@/views/inventory/CreateInbound.vue'
import CreateOutbound from '@/views/inventory/CreateOutbound.vue'
import CreateTransfer from '@/views/inventory/CreateTransfer.vue'
import { clearInventoryCreateSession } from '@/utils/inventoryCreateSession'

const mocks = vi.hoisted(() => ({
  auth: { userId: 1 },
  back: vi.fn(),
  replace: vi.fn(),
  toast: vi.fn(),
  api: {
    getWarehouses: vi.fn(),
    getMaterials: vi.fn(),
    createInbound: vi.fn(),
    createOutbound: vi.fn(),
    createTransfer: vi.fn()
  }
}))
vi.mock('@/api', () => ({ inventoryApi: mocks.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ back: mocks.back, replace: mocks.replace })
}))
vi.mock('vant', async (original) => ({ ...(await original()), showToast: mocks.toast }))

const cases = [
  { kind: 'inbound', component: CreateInbound, save: 'createInbound' },
  { kind: 'outbound', component: CreateOutbound, save: 'createOutbound' },
  { kind: 'transfer', component: CreateTransfer, save: 'createTransfer' }
]
const wrappers = new Set()
const state = (page) => page.vm.$.setupState
const deferred = () => {
  let resolve, reject
  const promise = new Promise((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}
const response = (kind) => {
  const record = { id: 101, [`${kind}No`]: `${kind.toUpperCase()}-101`, replayed: false }
  return kind === 'transfer' ? { data: record } : { data: { data: record, message: '创建成功' } }
}
const storedPending = (kind) => {
  const key = Array.from({ length: sessionStorage.length }, (_, index) =>
    sessionStorage.key(index)
  ).find((key) => key.startsWith('inventory-create:pending:') && key.endsWith(`:${kind}`))
  return key ? JSON.parse(sessionStorage.getItem(key)) : null
}
const mountPage = (component) => {
  const page = shallowMount(component, { global: { renderStubDefaultSlot: true } })
  wrappers.add(page)
  return page
}
const unmount = (wrapper) => {
  wrapper.unmount()
  wrappers.delete(wrapper)
}
const fillForm = (page, kind, quantity = '2') => {
  const form = state(page).form
  if (kind === 'transfer') {
    Object.assign(form, {
      fromLocationId: 8,
      fromLocationName: '原料仓',
      toLocationId: 9,
      toLocationName: '成品仓'
    })
  } else {
    Object.assign(form, { locationId: 8, locationName: '原料仓' })
  }
  form.items = [
    { materialId: 7, materialName: '螺栓', quantity, ...(kind === 'transfer' ? {} : { unitId: 1 }) }
  ]
}
const openMaterialPicker = async (page) => {
  page
    .findAllComponents(Field)
    .find((field) => field.props('label') === '选择物料')
    .vm.$emit('click')
  await nextTick()
}
const typeKeyword = async (page, keyword) => {
  page.findComponent(Search).vm.$emit('update:modelValue', keyword)
  await nextTick()
}
const materialPopup = (page) =>
  page
    .findAllComponents(Popup)
    .find(
      (popup) =>
        popup.props('style')?.height === '60%' || popup.attributes('style')?.includes('60%')
    )
const button = (page, label) =>
  page.findAllComponents(Button).find((candidate) => candidate.text() === label)
const mountCachedPage = (component) => {
  const visible = ref(true)
  const other = defineComponent({ name: 'OtherInventoryPage', render: () => h('div') })
  const host = defineComponent({
    setup: () => () =>
      h(KeepAlive, null, {
        default: () =>
          visible.value ? h(component, { key: 'document' }) : h(other, { key: 'other' })
      })
  })
  const componentNames = [
    'NavBar',
    'Form',
    'Field',
    'CellGroup',
    'Button',
    'Popup',
    'Picker',
    'Icon',
    'Search',
    'Cell',
    'Empty',
    'Loading',
    'NoticeBar'
  ]
  const stubs = Object.fromEntries(
    componentNames.flatMap((name) => [
      [name, true],
      [`Van${name}`, true]
    ])
  )
  const wrapper = mount(host, { global: { stubs, renderStubDefaultSlot: true } })
  wrappers.add(wrapper)
  const page = wrapper.findComponent(component)
  const show = async (value) => {
    visible.value = value
    await nextTick()
    await flushPromises()
  }
  return { wrapper, page, show }
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  clearInventoryCreateSession()
  mocks.auth.userId = 1
  mocks.back.mockReset()
  mocks.replace.mockReset()
  mocks.toast.mockReset()
  Object.values(mocks.api).forEach((method) => method.mockReset())
  mocks.api.getWarehouses.mockResolvedValue({
    data: {
      data: [
        { id: 8, name: '原料仓' },
        { id: 9, name: '成品仓' }
      ],
      total: 2
    }
  })
  mocks.api.getMaterials.mockResolvedValue({ data: { items: [{ id: 7, name: '螺栓' }] } })
  cases.forEach(({ kind, save }) => mocks.api[save].mockResolvedValue(response(kind)))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  wrappers.forEach((wrapper) => wrapper.unmount())
  wrappers.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe.each(cases)('$kind inventory creation lifecycle', ({ kind, component, save }) => {
  it('a new input invalidates the old request before its debounce runs; Enter cancels the queue', async () => {
    const old = deferred(),
      current = deferred()
    mocks.api.getMaterials.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const page = mountPage(component)
    await flushPromises()
    await openMaterialPicker(page)
    await typeKeyword(page, '旧物料')
    vi.advanceTimersByTime(400)
    expect(mocks.api.getMaterials).toHaveBeenCalledTimes(1)
    await typeKeyword(page, '新物料')
    old.resolve({ data: { items: [{ id: 1, name: '旧结果' }] } })
    await flushPromises()
    expect(state(page).materialList).toEqual([])
    page.findComponent(Search).vm.$emit('search', '新物料')
    await flushPromises()
    expect(mocks.api.getMaterials).toHaveBeenCalledTimes(2)
    expect(mocks.api.getMaterials.mock.calls[1][0].keyword).toBe('新物料')
    vi.advanceTimersByTime(400)
    expect(mocks.api.getMaterials).toHaveBeenCalledTimes(2)
    current.resolve({ data: { data: { items: [{ id: 2, name: '新结果' }] } } })
    await flushPromises()
    expect(state(page).materialList.map((item) => item.id)).toEqual([2])
  })

  it('clearing the search invalidates pending results and cancels queued work', async () => {
    const old = deferred()
    mocks.api.getMaterials.mockReturnValueOnce(old.promise)
    const page = mountPage(component)
    await flushPromises()
    await openMaterialPicker(page)
    await typeKeyword(page, '旧物料')
    vi.advanceTimersByTime(400)
    await typeKeyword(page, '下一条')
    await typeKeyword(page, '')
    old.resolve({ data: [{ id: 1 }] })
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(mocks.api.getMaterials).toHaveBeenCalledTimes(1)
    expect(state(page).materialList).toEqual([])
    expect(state(page).materialLoading).toBe(false)
  })

  it('overlay close cancels its request and reopening cannot revive old results or finally', async () => {
    const old = deferred(),
      current = deferred()
    mocks.api.getMaterials.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const page = mountPage(component)
    await flushPromises()
    await openMaterialPicker(page)
    await typeKeyword(page, '旧物料')
    vi.advanceTimersByTime(400)
    materialPopup(page).vm.$emit('update:show', false)
    await nextTick()
    expect(state(page).materialLoading).toBe(false)
    await openMaterialPicker(page)
    await typeKeyword(page, '新物料')
    vi.advanceTimersByTime(400)
    old.resolve({ data: [{ id: 1 }] })
    await flushPromises()
    expect(state(page).materialLoading).toBe(true)
    expect(state(page).materialList).toEqual([])
    current.resolve({ data: [{ id: 2, name: '新物料' }] })
    await flushPromises()
    expect(state(page).materialList.map((item) => item.id)).toEqual([2])
  })

  it('KeepAlive leave cancels queued searches and old read failures cannot release resumed loading', async () => {
    const oldWarehouse = deferred(),
      currentWarehouse = deferred()
    const oldMaterial = deferred(),
      currentMaterial = deferred()
    mocks.api.getWarehouses
      .mockReturnValueOnce(oldWarehouse.promise)
      .mockReturnValueOnce(currentWarehouse.promise)
    mocks.api.getMaterials
      .mockReturnValueOnce(oldMaterial.promise)
      .mockReturnValueOnce(currentMaterial.promise)
    const { page, show } = mountCachedPage(component)
    await flushPromises()
    await openMaterialPicker(page)
    await typeKeyword(page, '旧物料')
    vi.advanceTimersByTime(400)
    await typeKeyword(page, '隐藏时不应执行')
    await show(false)
    vi.advanceTimersByTime(400)
    expect(mocks.api.getMaterials).toHaveBeenCalledTimes(1)
    expect(state(page).materialLoading).toBe(false)
    expect(state(page).warehouseLoading).toBe(false)
    await show(true)
    await openMaterialPicker(page)
    await typeKeyword(page, '新物料')
    vi.advanceTimersByTime(400)
    oldWarehouse.reject(new Error('old warehouse error'))
    oldMaterial.reject(new Error('old material error'))
    await flushPromises()
    expect(state(page).warehouseLoading).toBe(true)
    expect(state(page).materialLoading).toBe(true)
    expect(console.error).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    currentWarehouse.resolve({ data: [{ id: 9, name: '新仓库' }] })
    currentMaterial.resolve({ data: [{ id: 2 }] })
    await flushPromises()
    expect(state(page).warehouseOptions).toEqual([{ value: '9', text: '新仓库' }])
    expect(state(page).materialList.map((item) => item.id)).toEqual([2])
  })

  it('unmount cancels queued searches', async () => {
    const page = mountPage(component)
    await flushPromises()
    await openMaterialPicker(page)
    await typeKeyword(page, '离页前输入')
    unmount(page)
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(mocks.api.getMaterials).not.toHaveBeenCalled()
  })

  it('locks synchronously, persists before POST and navigates once without a back timer', async () => {
    const request = deferred()
    mocks.api[save].mockImplementationOnce((payload, key) => {
      expect(storedPending(kind)).toEqual(expect.objectContaining({ idempotencyKey: key, payload }))
      return request.promise
    })
    const page = mountPage(component)
    await flushPromises()
    fillForm(page, kind)
    page.findComponent(Form).vm.$emit('submit')
    page.findComponent(Form).vm.$emit('submit')
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(page.findComponent(Form).props('disabled')).toBe(true)
    request.resolve(response(kind))
    await flushPromises()
    expect(mocks.back).toHaveBeenCalledTimes(1)
    expect(storedPending(kind)).toBeNull()
    await state(page).onSubmit()
    vi.advanceTimersByTime(2000)
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    expect(mocks.back).toHaveBeenCalledTimes(1)
  })

  it('lost response and remount restore the original form, date, payload and key for explicit retry', async () => {
    mocks.api[save].mockRejectedValueOnce(new Error('Network Error'))
    let page = mountPage(component)
    await flushPromises()
    fillForm(page, kind)
    await state(page).onSubmit()
    await nextTick()
    const original = mocks.api[save].mock.calls[0]
    expect(page.findComponent(Form).props('disabled')).toBe(true)
    expect(button(page, '核对并继续原提交').props('disabled')).toBe(false)
    unmount(page)
    page = mountPage(component)
    await flushPromises()
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    expect(state(page).form.items[0].quantity).toBe('2')
    state(page).form.items[0].quantity = '99'
    button(page, '核对并继续原提交').vm.$emit('click')
    await flushPromises()
    expect(mocks.api[save].mock.calls[1]).toEqual(original)
    expect(storedPending(kind)).toBeNull()
    expect(mocks.back).toHaveBeenCalledTimes(1)
  })

  it('only a definitive non-commit clears the pending key and permits corrected input', async () => {
    mocks.api[save].mockRejectedValueOnce({
      response: {
        status: 400,
        data: {
          errorCode: 'VALIDATION_ERROR',
          message: '物料暂不可用',
          data: { transactionCommitted: false }
        }
      }
    })
    const page = mountPage(component)
    await flushPromises()
    fillForm(page, kind)
    await state(page).onSubmit()
    const originalKey = mocks.api[save].mock.calls[0][1]
    expect(storedPending(kind)).toBeNull()
    expect(state(page).formLocked).toBe(false)
    state(page).form.items[0].quantity = '4'
    await state(page).onSubmit()
    expect(mocks.api[save].mock.calls[1][1]).not.toBe(originalKey)
    expect(mocks.api[save].mock.calls[1][0].items[0].quantity).toBe(4)
  })

  it.each([null, true, undefined])(
    'commit flag %s preserves the key even for an HTTP 400',
    async (committed) => {
      mocks.api[save].mockRejectedValueOnce({
        response: {
          status: 400,
          data: {
            errorCode: 'VALIDATION_ERROR',
            data: committed === undefined ? {} : { transactionCommitted: committed }
          }
        }
      })
      const page = mountPage(component)
      await flushPromises()
      fillForm(page, kind)
      await state(page).onSubmit()
      const original = mocks.api[save].mock.calls[0]
      await state(page).retrySubmission()
      expect(mocks.api[save].mock.calls[1]).toEqual(original)
    }
  )

  it('idempotency conflict overrides a false flag and blocks repeated POSTs across remount', async () => {
    mocks.api[save].mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          errorCode: 'IDEMPOTENCY_CONFLICT',
          data: { transactionCommitted: false }
        }
      }
    })
    let page = mountPage(component)
    await flushPromises()
    fillForm(page, kind)
    await state(page).onSubmit()
    expect(storedPending(kind).conflict).toBe(true)
    await state(page).retrySubmission()
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    unmount(page)
    page = mountPage(component)
    await flushPromises()
    expect(button(page, '核对并继续原提交').props('disabled')).toBe(true)
    await state(page).retrySubmission()
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    expect(page.findComponent(NoticeBar).props('text')).toContain('不一致')
  })

  it('a success response without a verifiable document number preserves the pending request', async () => {
    mocks.api[save].mockResolvedValueOnce({ data: { id: 101 } })
    const page = mountPage(component)
    await flushPromises()
    fillForm(page, kind)
    await state(page).onSubmit()
    const original = mocks.api[save].mock.calls[0]
    expect(storedPending(kind).idempotencyKey).toBe(original[1])
    expect(mocks.back).not.toHaveBeenCalled()
    await state(page).retrySubmission()
    expect(mocks.api[save].mock.calls[1]).toEqual(original)
  })

  it('pending mutation lock survives reactivation; hidden success cannot navigate a new page', async () => {
    const request = deferred()
    mocks.api[save].mockReturnValueOnce(request.promise)
    const { page, show } = mountCachedPage(component)
    await flushPromises()
    fillForm(page, kind)
    const submission = state(page).onSubmit()
    await show(false)
    await show(true)
    await state(page).onSubmit()
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    expect(state(page).submitting).toBe(true)
    await show(false)
    request.resolve(response(kind))
    await submission
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(mocks.back).not.toHaveBeenCalled()
    expect(storedPending(kind)).not.toBeNull()
    await show(true)
    expect(page.findComponent(NoticeBar).props('text')).toContain(`${kind.toUpperCase()}-101`)
    expect(storedPending(kind)).toBeNull()
    await state(page).onSubmit()
    vi.advanceTimersByTime(2000)
    expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    expect(mocks.back).not.toHaveBeenCalled()
  })

  it('same-user relogin isolates pending records and rejects the old completion', async () => {
    const old = deferred(),
      current = deferred()
    mocks.api[save].mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const oldPage = mountPage(component)
    await flushPromises()
    fillForm(oldPage, kind)
    const oldSubmission = state(oldPage).onSubmit()
    clearInventoryCreateSession()
    const newPage = mountPage(component)
    await flushPromises()
    fillForm(newPage, kind, '3')
    const currentSubmission = state(newPage).onSubmit()
    const currentKey = storedPending(kind).idempotencyKey
    old.resolve(response(kind))
    await oldSubmission
    expect(storedPending(kind).idempotencyKey).toBe(currentKey)
    expect(mocks.back).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(state(newPage).submitting).toBe(true)
    current.resolve(response(kind))
    await currentSubmission
    expect(mocks.back).toHaveBeenCalledTimes(1)
    expect(storedPending(kind)).toBeNull()
  })

  it.each(['read', 'write'])(
    'storage %s failure rejects before POST and can recover without an automatic submission',
    async (mode) => {
      const page = mountPage(component)
      await flushPromises()
      fillForm(page, kind)
      const method = mode === 'read' ? 'getItem' : 'setItem'
      const original = Storage.prototype[method]
      const spy = vi.spyOn(Storage.prototype, method).mockImplementation(function (key, ...args) {
        if (key.startsWith('inventory-create:pending:')) throw new Error('存储不可用')
        return original.call(this, key, ...args)
      })
      await state(page).onSubmit()
      expect(mocks.api[save]).not.toHaveBeenCalled()
      expect(state(page).formLocked).toBe(true)
      spy.mockRestore()
      state(page).restoreRecovery()
      expect(mocks.api[save]).not.toHaveBeenCalled()
      expect(state(page).formLocked).toBe(false)
      await state(page).onSubmit()
      expect(mocks.api[save]).toHaveBeenCalledTimes(1)
    }
  )
})

it('material selection follows its original line after another line is removed', async () => {
  const page = mountPage(CreateTransfer)
  await flushPromises()
  state(page).form.items.push({ materialId: '', materialName: '', quantity: '' })
  state(page).openMaterialPicker(1)
  state(page).removeItem(0)
  state(page).onMaterialSelect({ id: 9, name: '新物料' })
  expect(state(page).form.items).toHaveLength(1)
  expect(state(page).form.items[0].materialId).toBe(9)
  expect(state(page).showMaterialPicker).toBe(false)
})
