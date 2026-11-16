import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { Field, Picker } from 'vant'

import Plans from '@/views/production/Plans.vue'
import PlanDetail from '@/views/production/PlanDetail.vue'
import Tasks from '@/views/production/Tasks.vue'
import Processes from '@/views/production/Processes.vue'
import Report from '@/views/production/Report.vue'
import ReportHistory from '@/views/production/ReportHistory.vue'
import FirstArticle from '@/views/quality/FirstArticle.vue'
import FirstArticleDetail from '@/views/quality/FirstArticleDetail.vue'
import CreateFirstArticle from '@/views/quality/CreateFirstArticle.vue'
import Process from '@/views/quality/Process.vue'
import ProcessDetail from '@/views/quality/ProcessDetail.vue'
import CreateProcess from '@/views/quality/CreateProcess.vue'
import Final from '@/views/quality/Final.vue'
import FinalDetail from '@/views/quality/FinalDetail.vue'
import CreateFinal from '@/views/quality/CreateFinal.vue'
import Nonconformance from '@/views/quality/Nonconformance.vue'
import NonconformanceDetail from '@/views/quality/NonconformanceDetail.vue'
import Rework from '@/views/quality/Rework.vue'
import ReworkDetail from '@/views/quality/ReworkDetail.vue'

const SPEC = 'M-SPEC-88'
const CODE = 'M-CODE-88'

const state = vi.hoisted(() => ({
  route: null,
  router: null,
}))

vi.mock('vue-router', () => ({
  useRoute: () => state.route,
  useRouter: () => state.router,
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { id: 1, realName: '移动端检验员' },
    isAdmin: true,
    hasPermission: () => true,
  }),
}))

vi.mock('vant', async () => {
  const actual = await vi.importActual('vant')
  return {
    ...actual,
    showToast: vi.fn(),
    showSuccessToast: vi.fn(),
    showFailToast: vi.fn(),
    showDialog: vi.fn(async () => {}),
    showConfirmDialog: vi.fn(async () => {}),
  }
})

const mocks = vi.hoisted(() => ({
  getProductionPlans: vi.fn(),
  getProductionPlan: vi.fn(),
  getProductionTasks: vi.fn(),
  getProductionTask: vi.fn(),
  getProductionReportDetail: vi.fn(),
  getTaskProcesses: vi.fn(),
  getTaskReportStats: vi.fn(),
  getFirstArticleInspections: vi.fn(),
  getFirstArticleInspection: vi.fn(),
  getProcessInspections: vi.fn(),
  getProcessInspection: vi.fn(),
  getProcessInspectionPunchList: vi.fn(),
  getFinalInspections: vi.fn(),
  getFinalInspection: vi.fn(),
  getNonconformanceRecords: vi.fn(),
  getNonconformanceRecord: vi.fn(),
  getReworkTasks: vi.fn(),
  getReworkTask: vi.fn(),
  getInspectionTemplates: vi.fn(),
  getInspectionTemplate: vi.fn(),
  getAqlStandards: vi.fn(),
  getIncomingInspection: vi.fn(),
}))

vi.mock('@/api', () => ({
  productionApi: {
    getProductionPlans: mocks.getProductionPlans,
    getProductionPlan: mocks.getProductionPlan,
    getProductionTasks: mocks.getProductionTasks,
    getProductionTask: mocks.getProductionTask,
    getProductionReportDetail: mocks.getProductionReportDetail,
    getTaskProcesses: mocks.getTaskProcesses,
    getTaskReportStats: mocks.getTaskReportStats,
    startProductionTask: vi.fn(async () => ({ data: {} })),
    reportProductionProgress: vi.fn(async () => ({ data: {} })),
    updateProcess: vi.fn(async () => ({ data: {} })),
    cancelProductionPlan: vi.fn(async () => ({ data: {} })),
  },
  qualityApi: {
    getFirstArticleInspections: mocks.getFirstArticleInspections,
    getFirstArticleInspection: mocks.getFirstArticleInspection,
    getFirstArticleStats: vi.fn(async () => ({ data: {} })),
    getProcessInspections: mocks.getProcessInspections,
    getProcessInspection: mocks.getProcessInspection,
    getProcessInspectionPunchList: mocks.getProcessInspectionPunchList,
    getFinalInspections: mocks.getFinalInspections,
    getFinalInspection: mocks.getFinalInspection,
    getNonconformanceRecords: mocks.getNonconformanceRecords,
    getNonconformanceRecord: mocks.getNonconformanceRecord,
    getReworkTasks: mocks.getReworkTasks,
    getReworkTask: mocks.getReworkTask,
    getInspectionTemplates: mocks.getInspectionTemplates,
    getInspectionTemplate: mocks.getInspectionTemplate,
    getAqlStandards: mocks.getAqlStandards,
    getIncomingInspection: mocks.getIncomingInspection,
    getProductionSources: vi.fn(async () => ({
      data: [
        {
          id: 101,
          taskId: 101,
          code: 'PT-M-101',
          taskNo: 'PT-M-101',
          productId: 9,
          productCode: CODE,
          productName: '移动端阀体',
          specification: SPEC,
          productSpecs: SPEC,
          specs: 'TASK-FALLBACK',
          batchNo: 'B-M-101',
          quantity: 200,
          plannedQuantity: 200,
          unit: '件',
        },
      ],
    })),
    getPurchaseSources: vi.fn(async () => ({ data: [] })),
    getPurchaseOrderSources: vi.fn(async () => ({ data: [] })),
  },
}))

const permission = { mounted() {}, updated() {} }
const wrappers = []

async function mountMobile(component) {
  const wrapper = mount(component, {
    global: {
      config: { warnHandler: () => {} },
      directives: { permission },
      mocks: { $router: state.router },
      stubs: {
        SvgIcon: true,
        vanIcon: true,
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

function getFieldValue(wrapper, label) {
  const field = wrapper.findAllComponents(Field).find((item) => item.props('label') === label)
  return field ? (field.props('modelValue') ?? '') : null
}

beforeEach(() => {
  vi.clearAllMocks()
  state.route = reactive({ params: { id: '1' }, query: {} })
  state.router = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    go: vi.fn(),
    currentRoute: reactive({ value: { query: {} } }),
  }

  mocks.getProductionPlans.mockResolvedValue({
    data: {
      list: [
        {
          id: 11,
          planNo: 'PP-M-11',
          productCode: CODE,
          productName: '移动端阀体',
          specification: SPEC,
          plannedQuantity: 200,
          status: 'in_progress',
        },
      ],
      total: 1,
    },
  })
  mocks.getProductionPlan.mockResolvedValue({
    data: {
      id: 11,
      planNo: 'PP-M-11',
      productCode: CODE,
      productName: '移动端阀体',
      specification: SPEC,
      plannedQuantity: 200,
      status: 'in_progress',
      tasks: [],
    },
  })

  const taskRow = {
    id: 101,
    taskCode: 'PT-M-101',
    code: 'PT-M-101',
    productCode: CODE,
    productName: '移动端阀体',
    specification: SPEC,
    batchNo: 'B-M-101',
    quantity: 200,
    completedQuantity: 100,
    status: 'in_progress',
    processes: [{ id: 201, sequence: 1, processName: 'CNC', status: 'in_progress', progress: 50 }],
  }
  mocks.getProductionTasks.mockResolvedValue({ data: { list: [taskRow], total: 1 } })
  mocks.getProductionTask.mockResolvedValue({ data: taskRow })
  mocks.getTaskProcesses.mockResolvedValue({ data: taskRow.processes })
  mocks.getTaskReportStats.mockResolvedValue({
    data: { plannedQuantity: 200, reportedQuantity: 100, remainingQuantity: 100 },
  })
  mocks.getProductionReportDetail.mockResolvedValue({
    data: {
      list: [
        {
          id: 301,
          reportNo: 'PR-M-301',
          taskCode: 'PT-M-101',
          productName: '移动端阀体',
          specification: SPEC,
          completedQuantity: 100,
          qualifiedQuantity: 98,
          defectiveQuantity: 2,
          reportDate: '2026-11-16',
        },
      ],
      total: 1,
    },
  })

  const faRow = {
    id: 21,
    inspectionNo: 'FA-M-21',
    taskCode: 'PT-M-101',
    productCode: CODE,
    productName: '移动端阀体',
    productSpecs: SPEC,
    itemSpecs: SPEC,
    firstArticleResult: 'pending',
    status: 'pending',
    batchNo: 'B-M-101',
    quantity: 5,
    items: [],
  }
  mocks.getFirstArticleInspections.mockResolvedValue({ data: { list: [faRow], total: 1 } })
  mocks.getFirstArticleInspection.mockResolvedValue({ data: faRow })

  const procRow = {
    id: 31,
    inspectionNo: 'PI-M-31',
    taskCode: 'PT-M-101',
    productCode: CODE,
    itemName: '移动端阀体',
    itemSpecs: SPEC,
    productSpecs: SPEC,
    processName: 'CNC',
    batchNo: 'B-M-101',
    quantity: 20,
    status: 'pending',
    items: [],
  }
  mocks.getProcessInspections.mockResolvedValue({ data: { list: [procRow], total: 1 } })
  mocks.getProcessInspection.mockResolvedValue({ data: procRow })
  mocks.getProcessInspectionPunchList.mockResolvedValue({ data: [] })

  const finalRow = {
    id: 41,
    inspectionNo: 'FI-M-41',
    referenceNo: 'PT-M-101',
    itemCode: CODE,
    productCode: CODE,
    itemName: '移动端阀体',
    itemSpecs: SPEC,
    productSpecs: SPEC,
    batchNo: 'B-M-101',
    quantity: 198,
    qualifiedQuantity: 196,
    unqualifiedQuantity: 2,
    status: 'partial',
    items: [],
  }
  mocks.getFinalInspections.mockResolvedValue({ data: { list: [finalRow], total: 1 } })
  mocks.getFinalInspection.mockResolvedValue({ data: finalRow })

  const ncpRow = {
    id: 51,
    ncpNo: 'NCP-M-51',
    inspectionNo: 'FI-M-41',
    materialCode: CODE,
    materialName: '移动端阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
    disposition: 'pending',
  }
  mocks.getNonconformanceRecords.mockResolvedValue({ data: { items: [ncpRow], total: 1 } })
  mocks.getNonconformanceRecord.mockResolvedValue({ data: ncpRow })

  const rwRow = {
    id: 61,
    taskNo: 'RW-M-61',
    materialCode: CODE,
    materialName: '移动端阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
  }
  mocks.getReworkTasks.mockResolvedValue({ data: { data: [rwRow], pagination: { total: 1 } } })
  mocks.getReworkTask.mockResolvedValue({ data: rwRow })

  mocks.getInspectionTemplates.mockResolvedValue({ data: [] })
  mocks.getInspectionTemplate.mockResolvedValue({ data: { items: [] } })
  mocks.getAqlStandards.mockResolvedValue({ data: [] })
  mocks.getIncomingInspection.mockResolvedValue({ data: {} })
})

afterEach(async () => {
  wrappers.splice(0).forEach((w) => w.unmount())
  await flushPromises()
})

describe('mobile production, quality & disposal views render specs cleanly', () => {
  test('production plans, plan detail, tasks, processes, report, and report history render specification', async () => {
    const plans = await mountMobile(Plans)
    expect(plans.text()).toContain(SPEC)

    state.route.params.id = '11'
    const planDetail = await mountMobile(PlanDetail)
    expect(planDetail.text()).toContain(SPEC)

    const tasks = await mountMobile(Tasks)
    expect(tasks.text()).toContain(SPEC)

    const processes = await mountMobile(Processes)
    expect(processes.text()).toContain(SPEC)

    const report = await mountMobile(Report)
    await report.find('.task-picker-trigger, .van-field').trigger('click').catch(() => {})
    expect(report.html() + JSON.stringify(report.vm.taskList || [])).toContain(SPEC)

    const reportHistory = await mountMobile(ReportHistory)
    expect(reportHistory.text()).toContain(SPEC)
  })

  test('quality list and detail views show productSpecs/itemSpecs/materialSpecs without code confusion', async () => {
    const fa = await mountMobile(FirstArticle)
    expect(fa.text()).toContain(SPEC)
    fa.unmount()

    state.route.params.id = '21'
    const faDetail = await mountMobile(FirstArticleDetail)
    expect(faDetail.text()).toContain(SPEC)
    faDetail.unmount()

    const proc = await mountMobile(Process)
    expect(proc.text()).toContain(SPEC)
    proc.unmount()

    state.route.params.id = '31'
    const procDetail = await mountMobile(ProcessDetail)
    expect(procDetail.text()).toContain(SPEC)
    procDetail.unmount()

    const fin = await mountMobile(Final)
    expect(fin.text()).toContain(SPEC)
    fin.unmount()

    state.route.params.id = '41'
    const finDetail = await mountMobile(FinalDetail)
    expect(finDetail.text()).toContain(SPEC)
    expect(finDetail.text()).not.toContain(`产品型号：${CODE}`)
    finDetail.unmount()

    const ncp = await mountMobile(Nonconformance)
    expect(ncp.text()).toContain(SPEC)
    ncp.unmount()

    state.route.params.id = '51'
    const ncpDetail = await mountMobile(NonconformanceDetail)
    expect(ncpDetail.text()).toContain(SPEC)
    ncpDetail.unmount()

    const rework = await mountMobile(Rework)
    expect(rework.text()).toContain(SPEC)
    rework.unmount()

    state.route.params.id = '61'
    const reworkDetail = await mountMobile(ReworkDetail)
    expect(reworkDetail.text()).toContain(SPEC)
    reworkDetail.unmount()
  })

  test('CreateFirstArticle/CreateProcess/CreateFinal selectSource populates productSpecs distinct from productCode', async () => {
    for (const CreateComp of [CreateFirstArticle, CreateProcess, CreateFinal]) {
      const w = await mountMobile(CreateComp)
      const sourceField = w.findAllComponents(Field).find((item) => item.props('label') === '关联工单号')
      expect(sourceField).toBeDefined()
      await sourceField.trigger('click')
      await flushPromises()
      const picker = w.findAllComponents(Picker).find((p) => p.props('title') === '选择生产任务')
      expect(picker).toBeDefined()
      const option = picker.props('columns')[0]
      expect(option).toBeDefined()
      picker.vm.$emit('confirm', { selectedOptions: [option] })
      await flushPromises()
      expect(w.vm.form.productCode).toBe(CODE)
      expect(w.vm.form.productSpecs).toBe(SPEC)
      expect(getFieldValue(w, '产品型号')).toBe(SPEC)
    }
  })
})
