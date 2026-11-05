import { KeepAlive, defineComponent, h, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, closeDialog, showToast } from 'vant'
import { qualityApi } from '@/api'
import { permission } from '@/directives/permission'
import FinalDetail from '@/views/quality/FinalDetail.vue'
import ProcessDetail from '@/views/quality/ProcessDetail.vue'

const session = vi.hoisted(() => ({ auth: null, route: null, generation: 0 }))
const router = vi.hoisted(() => ({ go: vi.fn(), back: vi.fn(), push: vi.fn() }))
const dialogs = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }))
vi.mock('vue-router', () => ({ useRoute: () => session.route, useRouter: () => router }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => session.auth }))
vi.mock('@/api', () => ({
  qualityApi: {
    getFinalInspection: vi.fn(),
    getProcessInspection: vi.fn(),
    getAqlStandards: vi.fn(),
    startInspection: vi.fn(),
    completeInspection: vi.fn()
  }
}))
vi.mock('vant', async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    showToast: vi.fn(),
    showConfirmDialog: (options) => {
      dialogs.open(options)
      return original.showConfirmDialog(options)
    },
    closeDialog: () => {
      dialogs.close()
      original.closeDialog()
    }
  }
})

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}
const record = (overrides = {}) => ({
  id: 42,
  inspectionNo: 'QC-42',
  quantity: 100,
  status: 'in_progress',
  qualifiedQuantity: 100,
  unqualifiedQuantity: 0,
  sampleQuantity: 100,
  isFullInspection: true,
  isAql: false,
  templateName: '尺寸外观模板',
  note: '原备注',
  items: [
    {
      id: 1,
      itemName: '尺寸',
      type: 'dimension',
      standard: '10±0.1',
      method: '卡尺',
      dimensionValue: 10,
      toleranceUpper: 0.1,
      toleranceLower: -0.1,
      actualValue: 10,
      measure1: 10,
      result: 'passed',
      isCritical: false
    },
    {
      id: 2,
      itemName: '外观',
      type: 'visual',
      standard: '完好',
      method: '目视',
      actualValue: '√',
      result: 'passed',
      isCritical: false
    }
  ],
  ...overrides
})
const failure = (message) => ({ response: { status: 400, data: { message } } })
let host
let page
let visible
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.clearAllMocks()
  session.generation = 0
  session.auth = reactive({
    userId: 7,
    user: { id: 7, realName: '质检员' },
    permissionsLoaded: true,
    getSessionGeneration: () => session.generation,
    hasPermission: () => true,
    hasChildPermission: () => false
  })
  session.route = reactive({ params: { id: '42' }, query: {} })
  for (const api of Object.values(qualityApi)) api.mockReset()
  for (const getter of ['getFinalInspection', 'getProcessInspection']) {
    qualityApi[getter].mockImplementation(async (id) => ({
      data: record({ id: Number(id), inspectionNo: `QC-${id}` })
    }))
  }
  qualityApi.getAqlStandards.mockResolvedValue({ data: [] })
  qualityApi.startInspection.mockResolvedValue({ data: {} })
  qualityApi.completeInspection.mockResolvedValue({ data: {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  host?.unmount()
  host = undefined
  page = undefined
  closeDialog()
  await flushPromises()
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function open(component) {
  visible = ref(true)
  const Away = defineComponent({ render: () => h('div', '其它页面') })
  const Host = defineComponent({
    setup: () => () =>
      h(KeepAlive, null, { default: () => (visible.value ? h(component) : h(Away)) })
  })
  host = mount(Host, {
    attachTo: document.body,
    global: { directives: { permission }, mocks: { $router: router } }
  })
  page = host.findComponent(component)
  await flushPromises()
}
async function setVisible(value) {
  visible.value = value
  await flushPromises()
}
function button(text) {
  const found = page.findAll('button').find((candidate) => candidate.text().includes(text))
  expect(found, `应存在 ${text} 按钮`).toBeDefined()
  return found
}
async function click(text) {
  await button(text).trigger('click')
  await flushPromises()
}
async function doubleClick(text) {
  const control = button(text)
  await Promise.all([control.trigger('click'), control.trigger('click')])
  await flushPromises()
}
async function dialogAction(action) {
  const control = document.querySelector(`.van-dialog__${action}`)
  expect(control, '应使用真实 Vant 确认框').not.toBeNull()
  control.click()
  await flushPromises()
}
async function input(label, value) {
  const control = page
    .findAllComponents(Field)
    .find((candidate) => candidate.props('label') === label)
  expect(control).toBeDefined()
  await control.find('input').setValue(String(value))
}

for (const [kind, component, getter, startText, completeText, confirmMessage, successMessage] of [
  [
    'final',
    FinalDetail,
    'getFinalInspection',
    '开始检测',
    '提交入库评估并归档',
    '确定执行成品出厂品质归档吗？',
    '成品检验已记录'
  ],
  [
    'process',
    ProcessDetail,
    'getProcessInspection',
    '开始检验',
    '提交并完成检验',
    '确定完成此次检验记录提交吗？',
    '检验已完成'
  ]
]) {
  describe(`mobile ${kind} inspection detail action ownership`, () => {
    test('preserves the completion confirmation, business payload and persisted reload', async () => {
      await open(component)
      await input('合格数量', 90)
      await input('不合格数量', 10)
      const note = page
        .findAllComponents(Field)
        .find(
          (candidate) => candidate.props('label') === (kind === 'final' ? '质检说明' : '备注录入')
        )
      await note.find('textarea').setValue('复检记录')
      await click(completeText)
      expect(dialogs.open).toHaveBeenCalledWith(
        expect.objectContaining({ title: '确认完成', message: confirmMessage })
      )
      expect(page.vm.submitting).toBe(true)
      qualityApi[getter].mockResolvedValue({
        data: record({
          status: 'partial',
          qualifiedQuantity: 90,
          unqualifiedQuantity: 10,
          note: '复检记录'
        })
      })
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          qualifiedQuantity: 90,
          unqualifiedQuantity: 10,
          status: 'partial',
          note: '复检记录',
          sampleQuantity: 100,
          items: expect.arrayContaining([
            expect.objectContaining({
              itemName: '尺寸',
              actualValue: '10',
              measure1: '10',
              method: '卡尺'
            })
          ])
        })
      )
      expect(qualityApi[getter]).toHaveBeenCalledTimes(2)
      expect(page.vm.inspection.status).toBe('partial')
      expect(showToast).toHaveBeenCalledWith(successMessage)
    })

    test('takes one synchronous lock for starting and completing', async () => {
      const pending = deferred()
      qualityApi[getter].mockResolvedValue({ data: record({ status: 'pending' }) })
      qualityApi.startInspection.mockReturnValueOnce(pending.promise)
      await open(component)
      await doubleClick(startText)
      expect(qualityApi.startInspection).toHaveBeenCalledOnce()
      expect(page.vm.submitting).toBe(true)
      await page.vm.handleComplete()
      expect(dialogs.open).not.toHaveBeenCalled()
      pending.resolve({ data: {} })
      await flushPromises()
      expect(page.vm.submitting).toBe(false)
      expect(page.vm.inspection.status).toBe('in_progress')
      expect(showToast).toHaveBeenCalledTimes(1)
    })

    test('a pending AQL query cannot reopen its picker or release the completion confirmation lock', async () => {
      const old = deferred()
      qualityApi[getter].mockResolvedValue({
        data: record({
          isFullInspection: false,
          isAql: true,
          sampleQuantity: 20,
          aqlStandardId: 1
        })
      })
      qualityApi.getAqlStandards.mockReturnValueOnce(old.promise)
      await open(component)
      const aql = page
        .findAllComponents(Field)
        .find((candidate) => candidate.props('label') === 'AQL标准')
      await aql.trigger('click')
      await flushPromises()
      await click(completeText)
      expect(page.vm.submitting).toBe(true)
      old.resolve({ data: [] })
      await flushPromises()
      expect(showToast).not.toHaveBeenCalled()
      expect(page.vm.submitting).toBe(true)
      expect(dialogs.open).toHaveBeenCalledTimes(1)
      await dialogAction('cancel')
      expect(page.vm.submitting).toBe(false)
      expect(qualityApi.completeInspection).not.toHaveBeenCalled()
    })

    test.each(['success', 'error'])(
      'ignores an old start %s after reactivation while retaining the pending lock',
      async (outcome) => {
        const pending = deferred()
        qualityApi[getter].mockImplementation(async (id) => ({
          data: record({ id: Number(id), status: 'pending' })
        }))
        qualityApi.startInspection.mockReturnValueOnce(pending.promise)
        await open(component)
        await click(startText)
        await setVisible(false)
        await setVisible(true)
        expect(page.get('.action-section button').attributes('disabled')).toBeDefined()
        await page.vm.handleStart()
        expect(qualityApi.startInspection).toHaveBeenCalledOnce()
        showToast.mockClear()
        if (outcome === 'success') pending.resolve({ data: {} })
        else pending.reject(failure('旧开始失败'))
        await flushPromises()
        expect(page.vm.inspection.status).toBe('pending')
        expect(page.vm.submitting).toBe(false)
        expect(showToast).not.toHaveBeenCalled()
        await click(startText)
        expect(qualityApi.startInspection).toHaveBeenCalledTimes(2)
        expect(page.vm.inspection.status).toBe('in_progress')
      }
    )

    test('an old start cannot change a different route record', async () => {
      const pending = deferred()
      qualityApi[getter].mockImplementation(async (id) => ({
        data: record({ id: Number(id), inspectionNo: `QC-${id}`, status: 'pending' })
      }))
      qualityApi.startInspection.mockReturnValueOnce(pending.promise)
      await open(component)
      await click(startText)
      session.route.params.id = '99'
      await flushPromises()
      expect(page.vm.inspection.id).toBe(99)
      pending.resolve({ data: {} })
      await flushPromises()
      expect(page.vm.inspection).toMatchObject({ id: 99, status: 'pending' })
      expect(showToast).not.toHaveBeenCalled()
    })

    test('double completion opens one real dialog and cancellation releases its lock', async () => {
      await open(component)
      await doubleClick(completeText)
      expect(dialogs.open).toHaveBeenCalledTimes(1)
      expect(page.vm.submitting).toBe(true)
      await dialogAction('cancel')
      expect(qualityApi.completeInspection).not.toHaveBeenCalled()
      expect(page.vm.submitting).toBe(false)
      await click(completeText)
      expect(dialogs.open).toHaveBeenCalledTimes(2)
      qualityApi[getter].mockResolvedValue({ data: record({ status: 'passed' }) })
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).toHaveBeenCalledOnce()
    })

    test('leaving abandons a pending confirmation and a late dialog click cannot submit', async () => {
      await open(component)
      await click(completeText)
      await setVisible(false)
      expect(dialogs.close).toHaveBeenCalledTimes(1)
      expect(page.vm.submitting).toBe(false)
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).not.toHaveBeenCalled()
      await setVisible(true)
      await click(completeText)
      expect(dialogs.open).toHaveBeenCalledTimes(2)
      const pending = deferred()
      qualityApi.completeInspection.mockReturnValueOnce(pending.promise)
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).toHaveBeenCalledOnce()
      expect(page.vm.submitting).toBe(true)
      pending.resolve({ data: {} })
      await flushPromises()
    })

    test('logout abandons confirmation and same-user relogin cannot revive it', async () => {
      await open(component)
      await click(completeText)
      session.generation++
      session.auth.userId = null
      session.auth.user = null
      await flushPromises()
      expect(dialogs.close).toHaveBeenCalledTimes(1)
      expect(page.vm.submitting).toBe(false)
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).not.toHaveBeenCalled()
      session.auth.user = { id: 7, realName: '质检员' }
      session.auth.userId = 7
      await flushPromises()
      await click(completeText)
      qualityApi[getter].mockResolvedValue({ data: record({ status: 'passed' }) })
      await dialogAction('confirm')
      expect(qualityApi.completeInspection).toHaveBeenCalledOnce()
    })

    test.each(['success', 'error'])(
      'an old completion %s cannot toast, reload or navigate after reactivation',
      async (outcome) => {
        const pending = deferred()
        qualityApi.completeInspection.mockReturnValueOnce(pending.promise)
        await open(component)
        await click(completeText)
        await dialogAction('confirm')
        await setVisible(false)
        await setVisible(true)
        expect(page.vm.submitting).toBe(true)
        await page.vm.handleComplete()
        expect(qualityApi.completeInspection).toHaveBeenCalledOnce()
        const reads = qualityApi[getter].mock.calls.length
        showToast.mockClear()
        if (outcome === 'success') pending.resolve({ data: {} })
        else pending.reject(failure('旧完成失败'))
        await flushPromises()
        await vi.advanceTimersByTimeAsync(1200)
        expect(page.vm.inspection.status).toBe('in_progress')
        expect(page.vm.submitting).toBe(false)
        expect(qualityApi[getter]).toHaveBeenCalledTimes(reads)
        expect(showToast).not.toHaveBeenCalled()
        expect(router.go).not.toHaveBeenCalled()
      }
    )

    test('a same-user session change rejects the old completion and keeps the new page intact', async () => {
      const pending = deferred()
      qualityApi.completeInspection.mockReturnValueOnce(pending.promise)
      await open(component)
      await click(completeText)
      await dialogAction('confirm')
      session.generation++
      session.auth.userId = null
      session.auth.user = null
      await flushPromises()
      session.auth.user = { id: 7, realName: '质检员' }
      session.auth.userId = 7
      await flushPromises()
      expect(page.vm.inspection.status).toBe('in_progress')
      showToast.mockClear()
      pending.resolve({ data: {} })
      await flushPromises()
      await vi.advanceTimersByTimeAsync(1200)
      expect(page.vm.inspection.status).toBe('in_progress')
      expect(showToast).not.toHaveBeenCalled()
      expect(router.go).not.toHaveBeenCalled()
    })

    test('leaving cancels the successful navigation timer', async () => {
      await open(component)
      await click(completeText)
      qualityApi[getter].mockResolvedValue({ data: record({ status: 'passed' }) })
      await dialogAction('confirm')
      await setVisible(false)
      await setVisible(true)
      await vi.advanceTimersByTimeAsync(1200)
      expect(router.go).not.toHaveBeenCalled()
    })

    test.each(['success', 'error'])(
      'old detail %s cannot replace a resumed read or clear its loading',
      async (outcome) => {
        const old = deferred(),
          current = deferred()
        qualityApi[getter].mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
        await open(component)
        await setVisible(false)
        await setVisible(true)
        if (outcome === 'success') old.resolve({ data: record({ status: 'pending' }) })
        else old.reject(failure('旧加载失败'))
        await flushPromises()
        expect(page.vm.loading).toBe(true)
        expect(page.vm.inspection).toBeNull()
        expect(showToast).not.toHaveBeenCalled()
        current.resolve({ data: record({ status: 'passed' }) })
        await flushPromises()
        expect(page.vm.inspection.status).toBe('passed')
        expect(page.vm.loading).toBe(false)
      }
    )

    test('hidden read and action handlers dispatch no requests or dialogs', async () => {
      await open(component)
      await setVisible(false)
      const reads = qualityApi[getter].mock.calls.length
      await page.vm.loadDetail()
      await page.vm.handleStart()
      await page.vm.handleComplete()
      expect(qualityApi[getter]).toHaveBeenCalledTimes(reads)
      expect(qualityApi.startInspection).not.toHaveBeenCalled()
      expect(qualityApi.completeInspection).not.toHaveBeenCalled()
      expect(dialogs.open).not.toHaveBeenCalled()
    })
  })
}
