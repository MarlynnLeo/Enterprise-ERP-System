import { KeepAlive, defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Button, DatePicker, Field, Form, Picker, closeToast, showToast } from 'vant'
import { qualityApi } from '@/api'
import { permission } from '@/directives/permission'
import CreateFinal from '@/views/quality/CreateFinal.vue'
import CreateProcess from '@/views/quality/CreateProcess.vue'

const router = vi.hoisted(() => ({ go: vi.fn(), replace: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => router }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    permissionsLoaded: true,
    hasPermission: () => true,
    hasChildPermission: () => false
  })
}))
vi.mock('@/api', () => ({
  qualityApi: {
    getProductionSources: vi.fn(),
    getInspectionTemplates: vi.fn(),
    getInspectionTemplate: vi.fn(),
    createFinalInspection: vi.fn(),
    createProcessInspection: vi.fn()
  }
}))
vi.mock('vant', async (importOriginal) => ({
  ...(await importOriginal()),
  showToast: vi.fn(),
  showLoadingToast: vi.fn(),
  closeToast: vi.fn()
}))

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}
const source = (id, productId) => ({
  id,
  productId,
  code: `TASK-${id}`,
  productName: `产品-${productId}`,
  productCode: `PRODUCT-${productId}`,
  batchNo: `BATCH-${id}`,
  quantity: 8,
  unit: '件'
})
const sources = [source(1, 101), source(2, 202)]
const templates = (productId) =>
  productId === 101
    ? [
        { id: 11, name: '产品一模板甲' },
        { id: 12, name: '产品一模板乙' }
      ]
    : [{ id: 21, name: '产品二模板' }]
const templateDetail = { data: { items: [{ id: 1, itemName: '尺寸' }] } }
const failure = (message) => ({ response: { status: 400, data: { message } } })

let host
let page
let visible
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.clearAllMocks()
  for (const api of Object.values(qualityApi)) api.mockReset()
  qualityApi.getProductionSources.mockResolvedValue({ data: sources })
  qualityApi.getInspectionTemplates.mockImplementation(async (params) => ({
    data: templates(params.materialType)
  }))
  qualityApi.getInspectionTemplate.mockResolvedValue(templateDetail)
  qualityApi.createFinalInspection.mockResolvedValue({ data: { id: 301 } })
  qualityApi.createProcessInspection.mockResolvedValue({ data: { id: 302 } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  host?.unmount()
  host = undefined
  page = undefined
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
  host = mount(Host, { global: { directives: { permission }, mocks: { $router: router } } })
  page = host.findComponent(component)
  await flushPromises()
}
async function setVisible(value) {
  visible.value = value
  await flushPromises()
}
function field(label) {
  const found = page
    .findAllComponents(Field)
    .find((candidate) => candidate.props('label') === label)
  expect(found, `应存在 ${label} 字段`).toBeDefined()
  return found
}
function picker(title) {
  const found = page
    .findAllComponents(Picker)
    .find((candidate) => candidate.props('title') === title)
  expect(found, `应存在 ${title} 选择器`).toBeDefined()
  return found
}
async function openSources() {
  await field('关联工单号').trigger('click')
  await flushPromises()
}
async function selectSource(id) {
  await openSources()
  const control = picker('选择生产任务')
  const option = control.props('columns').find((candidate) => candidate.value === id)
  expect(option).toBeDefined()
  control.vm.$emit('confirm', { selectedOptions: [option] })
  await flushPromises()
}
async function selectTemplate(id) {
  const control = picker('选择检验模板')
  const option = control.props('columns').find((candidate) => candidate.value === id)
  expect(option).toBeDefined()
  control.vm.$emit('confirm', { selectedOptions: [option] })
  await flushPromises()
}
async function prepareValid() {
  await selectSource(1)
  await selectTemplate(11)
  await field('计划检验日期').trigger('click')
  await flushPromises()
  page.findComponent(DatePicker).vm.$emit('confirm', { selectedValues: ['2026', '11', '05'] })
  await flushPromises()
}
async function submit() {
  await page.find('form').trigger('submit')
  await flushPromises()
}

for (const [kind, component, creator] of [
  ['final', CreateFinal, 'createFinalInspection'],
  ['process', CreateProcess, 'createProcessInspection']
]) {
  describe(`mobile ${kind} inspection create response ownership`, () => {
    test('preserves the inspection type, creation endpoint and page-specific form fields', async () => {
      await open(component)
      await prepareValid()
      if (kind === 'process') {
        await field('工序名称').find('input').setValue('装配工序')
      }
      await submit()
      expect(qualityApi.getProductionSources).toHaveBeenCalledWith({
        inspectionType: kind,
        pageSize: 100
      })
      expect(qualityApi.getInspectionTemplates).toHaveBeenCalledWith(
        expect.objectContaining({
          inspectionType: kind,
          materialType: 101,
          includeGeneral: true
        })
      )
      expect(qualityApi[creator]).toHaveBeenCalledWith(
        expect.objectContaining({
          referenceId: 1,
          productId: 101,
          templateId: 11,
          inspectionType: kind,
          sourceType: 'production',
          quantity: 8,
          plannedDate: '2026-11-05',
          status: 'pending'
        })
      )
      const payload = qualityApi[creator].mock.calls[0][0]
      if (kind === 'process') {
        expect(payload.processName).toBe('装配工序')
        expect(qualityApi.createFinalInspection).not.toHaveBeenCalled()
      } else {
        expect(payload).not.toHaveProperty('processName')
        expect(qualityApi.createProcessInspection).not.toHaveBeenCalled()
      }
    })

    test.each(['success', 'error'])(
      'keeps the newest source choices after an older %s',
      async (outcome) => {
        const old = deferred()
        qualityApi.getProductionSources.mockReturnValueOnce(old.promise)
        await open(component)
        await openSources()
        await openSources()
        expect(
          picker('选择生产任务')
            .props('columns')
            .map((option) => option.value)
        ).toEqual([1, 2])
        showToast.mockClear()
        if (outcome === 'success') old.resolve({ data: [source(9, 909)] })
        else old.reject(failure('过期来源错误'))
        await flushPromises()
        expect(
          picker('选择生产任务')
            .props('columns')
            .map((option) => option.value)
        ).toEqual([1, 2])
        expect(showToast).not.toHaveBeenCalled()
      }
    )

    test.each(['success', 'error'])(
      'keeps the newest product templates after an older %s',
      async (outcome) => {
        const old = deferred()
        qualityApi.getInspectionTemplates.mockReturnValueOnce(old.promise)
        await open(component)
        await selectSource(1)
        await selectSource(2)
        expect(field('产品名称').props('modelValue')).toBe('产品-202')
        expect(
          picker('选择检验模板')
            .props('columns')
            .map((option) => option.value)
        ).toEqual([21])
        showToast.mockClear()
        if (outcome === 'success') old.resolve({ data: templates(101) })
        else old.reject(failure('过期模板列表错误'))
        await flushPromises()
        expect(
          picker('选择检验模板')
            .props('columns')
            .map((option) => option.value)
        ).toEqual([21])
        expect(page.vm.form.templateId).toBeNull()
        expect(showToast).not.toHaveBeenCalled()
      }
    )

    test.each(['success', 'error'])(
      'keeps the newest selected template after an older %s',
      async (outcome) => {
        const old = deferred()
        await open(component)
        await selectSource(1)
        await selectTemplate(11)
        qualityApi.getInspectionTemplate.mockReturnValueOnce(old.promise)
        await field('检验模板').trigger('click')
        await flushPromises()
        await selectTemplate(11)
        expect(page.vm.form.templateId).toBeNull()
        await selectTemplate(12)
        expect(page.vm.form.templateId).toBe(12)
        expect(field('检验模板').props('modelValue')).toBe('产品一模板乙')
        showToast.mockClear()
        if (outcome === 'success') old.resolve(templateDetail)
        else old.reject(failure('过期模板详情错误'))
        await flushPromises()
        expect(page.vm.form.templateId).toBe(12)
        expect(field('检验模板').props('modelValue')).toBe('产品一模板乙')
        expect(showToast).not.toHaveBeenCalled()
      }
    )

    test('changing a production source invalidates a pending template detail', async () => {
      const old = deferred()
      await open(component)
      await selectSource(1)
      qualityApi.getInspectionTemplate.mockReturnValueOnce(old.promise)
      await selectTemplate(11)
      await selectSource(2)
      await selectTemplate(21)
      old.resolve({ data: { items: [] } })
      await flushPromises()
      expect(page.vm.form).toMatchObject({ referenceId: 2, productId: 202, templateId: 21 })
      expect(showToast).not.toHaveBeenCalled()
    })

    test('cancelled template validation cannot select a template and can be reopened', async () => {
      const old = deferred()
      await open(component)
      await selectSource(1)
      qualityApi.getInspectionTemplate.mockReturnValueOnce(old.promise)
      await selectTemplate(11)
      picker('选择检验模板').vm.$emit('cancel')
      await flushPromises()
      old.resolve(templateDetail)
      await flushPromises()
      expect(page.vm.form.templateId).toBeNull()
      expect(page.vm.showTemplatePicker).toBe(false)
      await field('检验模板').trigger('click')
      await flushPromises()
      await selectTemplate(12)
      expect(page.vm.form.templateId).toBe(12)
    })

    test('does not revive an old source request after leaving and returning', async () => {
      const old = deferred()
      qualityApi.getProductionSources.mockReturnValueOnce(old.promise)
      await open(component)
      await openSources()
      await setVisible(false)
      await page.vm.openSources()
      expect(qualityApi.getProductionSources).toHaveBeenCalledTimes(1)
      await setVisible(true)
      old.resolve({ data: [] })
      await flushPromises()
      expect(page.vm.showSourcePicker).toBe(false)
      expect(showToast).not.toHaveBeenCalled()
      await openSources()
      expect(page.vm.showSourcePicker).toBe(true)
      expect(
        picker('选择生产任务')
          .props('columns')
          .map((option) => option.value)
      ).toEqual([1, 2])
    })

    test('stops paginated source loading once its activation is invalidated', async () => {
      const secondPage = deferred()
      qualityApi.getProductionSources
        .mockResolvedValueOnce({ data: { list: [sources[0]], total: 3 } })
        .mockReturnValueOnce(secondPage.promise)
      await open(component)
      await openSources()
      expect(qualityApi.getProductionSources).toHaveBeenCalledTimes(2)
      await setVisible(false)
      await setVisible(true)
      secondPage.resolve({ data: { list: [sources[1]], total: 3 } })
      await flushPromises()
      expect(qualityApi.getProductionSources).toHaveBeenCalledTimes(2)
      expect(page.vm.sourceOptions).toEqual([])
      expect(page.vm.showSourcePicker).toBe(false)
    })

    test.each(['list', 'detail'])(
      'does not revive an old template %s after reactivation',
      async (stage) => {
        const old = deferred()
        await open(component)
        if (stage === 'list') qualityApi.getInspectionTemplates.mockReturnValueOnce(old.promise)
        await selectSource(1)
        if (stage === 'detail') {
          qualityApi.getInspectionTemplate.mockReturnValueOnce(old.promise)
          await selectTemplate(11)
        }
        await setVisible(false)
        expect(page.vm.showTemplatePicker).toBe(false)
        await setVisible(true)
        await selectSource(2)
        await selectTemplate(21)
        if (stage === 'list') old.resolve({ data: templates(101) })
        else old.resolve(templateDetail)
        await flushPromises()
        expect(page.vm.form).toMatchObject({ referenceId: 2, productId: 202, templateId: 21 })
        expect(field('检验模板').props('modelValue')).toBe('产品二模板')
        expect(page.vm.showTemplatePicker).toBe(false)
        expect(showToast).not.toHaveBeenCalled()
      }
    )

    test.each(['source', 'templates'])(
      'invalidates a pending %s picker load when submission begins',
      async (selector) => {
        const pendingRead = deferred()
        const pendingWrite = deferred()
        qualityApi[creator].mockReturnValueOnce(pendingWrite.promise)
        await open(component)
        await prepareValid()
        if (selector === 'source') {
          qualityApi.getProductionSources.mockReturnValueOnce(pendingRead.promise)
          await openSources()
        } else {
          qualityApi.getInspectionTemplates.mockReturnValueOnce(pendingRead.promise)
          await field('检验模板').trigger('click')
          await flushPromises()
        }
        await submit()
        expect(qualityApi[creator]).toHaveBeenCalledOnce()
        showToast.mockClear()
        pendingRead.resolve({ data: [] })
        await flushPromises()
        expect(page.vm.form.templateId).toBe(11)
        expect(page.vm.showSourcePicker).toBe(false)
        expect(page.vm.showTemplatePicker).toBe(false)
        expect(showToast).not.toHaveBeenCalled()
        pendingWrite.resolve({ data: { id: 303 } })
        await flushPromises()
        expect(page.text()).toContain('检验单已创建')
      }
    )

    test('retains an in-flight submit lock across reactivation and records late success without navigating', async () => {
      const pending = deferred()
      qualityApi[creator].mockReturnValueOnce(pending.promise)
      await open(component)
      await prepareValid()
      await submit()
      await submit()
      expect(qualityApi[creator]).toHaveBeenCalledOnce()
      await setVisible(false)
      expect(closeToast).toHaveBeenCalled()
      await setVisible(true)
      expect(page.findComponent(Button).props('loading')).toBe(true)
      await submit()
      expect(qualityApi[creator]).toHaveBeenCalledOnce()
      showToast.mockClear()
      pending.resolve({ data: { id: 303 } })
      await flushPromises()
      await vi.advanceTimersByTimeAsync(600)
      expect(page.vm.submitting).toBe(false)
      expect(page.text()).toContain('检验单已创建')
      expect(showToast).not.toHaveBeenCalled()
      expect(router.replace).not.toHaveBeenCalled()
      page.findComponent(Form).vm.$emit('submit')
      await flushPromises()
      expect(qualityApi[creator]).toHaveBeenCalledOnce()
      const returnButton = page.findAll('button').find((button) => button.text() === '返回检验列表')
      expect(returnButton).toBeDefined()
      await returnButton.trigger('click')
      expect(router.replace).toHaveBeenCalledWith(`/quality/${kind}`)
    })

    test('a late failed submit stays silent and releases its lock for an explicit retry', async () => {
      const pending = deferred()
      qualityApi[creator].mockReturnValueOnce(pending.promise)
      await open(component)
      await prepareValid()
      await submit()
      await setVisible(false)
      pending.reject(failure('旧提交失败'))
      await flushPromises()
      await setVisible(true)
      expect(page.vm.submitting).toBe(false)
      expect(showToast).not.toHaveBeenCalled()
      expect(router.replace).not.toHaveBeenCalled()
      await submit()
      expect(qualityApi[creator]).toHaveBeenCalledTimes(2)
      expect(showToast).toHaveBeenCalledWith(
        kind === 'final' ? '成品检验单创建成功' : '过程检验单创建成功'
      )
    })

    test('cancels the successful redirect when the page leaves before the timer fires', async () => {
      await open(component)
      await prepareValid()
      await submit()
      await setVisible(false)
      await setVisible(true)
      await vi.advanceTimersByTimeAsync(600)
      expect(router.replace).not.toHaveBeenCalled()
      expect(page.text()).toContain('返回检验列表')
      page.findComponent(Form).vm.$emit('submit')
      await flushPromises()
      expect(qualityApi[creator]).toHaveBeenCalledOnce()
    })
  })
}
