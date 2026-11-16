import './helpers/registerBusinessTable'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, inject, provide } from 'vue'
import ProductionProcess from '@/views/production/ProductionProcess.vue'
import ProductionReport from '@/views/production/ProductionReport.vue'
import FirstArticleInspection from '@/views/quality/FirstArticleInspection.vue'
import FirstArticleViewDialog from '@/views/quality/components/FirstArticleViewDialog.vue'
import FirstArticleInspectDialog from '@/views/quality/components/FirstArticleInspectDialog.vue'
import FirstArticleCreateDialog from '@/views/quality/components/FirstArticleCreateDialog.vue'
import FirstArticleRulesDialog from '@/views/quality/components/FirstArticleRulesDialog.vue'
import ProcessInspection from '@/views/quality/ProcessInspection.vue'
import ProcessInspectionRulesDialog from '@/views/quality/components/ProcessInspectionRulesDialog.vue'
import FinalInspection from '@/views/quality/FinalInspection.vue'
import DetailDialog from '@/views/quality/components/DetailDialog.vue'
import ReportDialog from '@/views/quality/components/ReportDialog.vue'
import NonconformingProducts from '@/views/quality/NonconformingProducts.vue'
import ReworkTasks from '@/views/quality/ReworkTasks.vue'
import ScrapRecords from '@/views/quality/ScrapRecords.vue'
import ReplacementOrders from '@/views/quality/ReplacementOrders.vue'

const mocks = vi.hoisted(() => ({
  productionTasks: vi.fn(),
  productionProcesses: vi.fn(),
  reportSummary: vi.fn(),
  reportDetail: vi.fn(),
  reportStats: vi.fn(),
  firstList: vi.fn(),
  firstDetail: vi.fn(),
  firstRules: vi.fn(),
  firstRuleByProduct: vi.fn(),
  processList: vi.fn(),
  processDetail: vi.fn(),
  processRules: vi.fn(),
  processPunchList: vi.fn(),
  finalList: vi.fn(),
  finalDetail: vi.fn(),
  incomingDetail: vi.fn(),
  reworkStatus: vi.fn(),
  templates: vi.fn(),
  purchaseOrders: vi.fn(),
  purchaseOrderDetail: vi.fn(),
  ncpList: vi.fn(),
  ncpDetail: vi.fn(),
  reworkList: vi.fn(),
  reworkDetail: vi.fn(),
  scrapList: vi.fn(),
  scrapDetail: vi.fn(),
  replacementList: vi.fn(),
  replacementDetail: vi.fn(),
  push: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('@/api', () => ({
  productionApi: {
    getProductionTasks: mocks.productionTasks,
    getProductionProcesses: mocks.productionProcesses,
    getProductionProcess: async () => ({ data: {} }),
    getTaskManagers: async () => ({ data: [] }),
    getTaskBom: async () => ({ data: [] }),
    updateProductionTaskStatus: async () => ({ data: {} }),
    updateProductionProcess: async () => ({ data: {} }),
    completeTask: async () => ({ data: {} }),
  },
  qualityApi: {
    getFinalInspections: mocks.finalList,
    getFinalInspection: mocks.finalDetail,
    getIncomingInspection: mocks.incomingDetail,
    getFinalInspectionStats: async () => ({ data: {} }),
    getReworkStatusByInspectionIds: mocks.reworkStatus,
    getTemplates: mocks.templates,
    updateFinalInspection: async () => ({ data: {} }),
    createFinalInspection: async () => ({ data: {} }),
  },
  purchaseApi: {
    getOrders: mocks.purchaseOrders,
    getOrder: mocks.purchaseOrderDetail,
  },
  baseDataApi: {
    getLocations: async () => ({ data: { list: [] } }),
    getMaterials: async () => ({ data: { list: [] } }),
    getMaterialsByIds: async () => ({ data: [] }),
  },
  commonApi: {
    downloadResource: async () => ({ data: new Blob() }),
  },
  financeApi: {
    cost: {
      getSupplementReasons: async () => ({ data: [] }),
    },
  },
  inventoryApi: {
    createOutbound: async () => ({ data: {} }),
    createInbound: async () => ({ data: {} }),
  },
}))

vi.mock('@/api/production', () => ({
  productionApi: {
    getProductionTasks: mocks.productionTasks,
    getProductionProcesses: mocks.productionProcesses,
    getProductionReportSummary: mocks.reportSummary,
    getProductionReportDetail: mocks.reportDetail,
    getProductionReportStatistics: mocks.reportStats,
    getTaskProcesses: async () => ({ data: [] }),
    getTaskReportStats: async () => ({ data: {} }),
    exportProductionReports: async () => ({ data: new Blob() }),
    deleteProductionReport: async () => ({ data: {} }),
    createProductionReport: async () => ({ data: {} }),
    updateProductionReport: async () => ({ data: {} }),
  },
}))

vi.mock('@/api/quality', () => ({
  qualityApi: {
    getFirstArticleInspections: mocks.firstList,
    getFirstArticleInspection: mocks.firstDetail,
    getFirstArticleRules: mocks.firstRules,
    getFirstArticleStats: async () => ({ data: {} }),
    getFirstArticleRuleByProduct: mocks.firstRuleByProduct,
    createFirstArticleInspection: async () => ({ data: {} }),
    updateFirstArticleResult: async () => ({ data: {} }),
    getProcessInspections: mocks.processList,
    getProcessInspection: mocks.processDetail,
    getProcessInspectionRules: mocks.processRules,
    getProcessInspectionPunchList: mocks.processPunchList,
    getProcessInspectionStats: async () => ({ data: {} }),
    getIncomingInspection: mocks.incomingDetail,
    createProcessInspection: async () => ({ data: {} }),
    updateProcessInspection: async () => ({ data: {} }),
    punchProcessInspection: async () => ({ data: {} }),
    reworkTasks: {
      getList: mocks.reworkList,
      getDetail: mocks.reworkDetail,
      getStatistics: async () => ({ data: {} }),
      assign: async () => ({ data: {} }),
      complete: async () => ({ data: {} }),
      update: async () => ({ data: {} }),
    },
    scrapRecords: {
      getList: mocks.scrapList,
      getDetail: async (id) => mocks.scrapDetail(id),
      getStatistics: async () => ({ data: {} }),
      approve: async () => ({ data: {} }),
      complete: async () => ({ data: {} }),
      update: async () => ({ data: {} }),
    },
  },
}))

vi.mock('@/api/nonconformingProductApi', () => ({
  default: {
    getList: mocks.ncpList,
    getDetails: mocks.ncpDetail,
    getStatistics: async () => ({ data: {} }),
    updateDisposition: async () => ({ data: {} }),
    approveConcession: async () => ({ data: {} }),
    completeHandling: async () => ({ data: {} }),
  },
}))

vi.mock('@/api/afterSales', () => ({
  replacementOrderApi: {
    getReplacementOrders: mocks.replacementList,
    getReplacementOrderById: mocks.replacementDetail,
    getStatistics: async () => ({ data: {} }),
    confirmReceipt: async () => ({ data: {} }),
    updateReplacementOrder: async () => ({ data: {} }),
  },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    userId: 1,
    realName: '管理员',
    user: { realName: '管理员' },
    isAdmin: true,
    hasPermission: () => true,
  }),
}))

vi.mock('@/stores/dictionary', () => ({
  useDictionaryStore: () => ({
    groups: {},
    isLoaded: true,
    fetchDictionary: async () => {},
    getOptions: () => [],
  }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
  useRoute: () => ({ query: {} }),
}))

vi.mock('@/services/printService', () => ({
  default: {
    printWithTemplate: vi.fn(),
  },
}))

vi.mock('@/utils/optionLoaders', () => ({
  searchSupplierOptions: async () => [],
  loadProductionProcessOptions: async () => [],
  loadQualityTemplateOptions: async () => [],
}))

vi.mock('@/api/material', () => ({
  materialApi: {
    getMaterials: async () => ({ data: { list: [] } }),
    getMaterialList: async () => ({ data: { list: [] } }),
  },
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: mocks,
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: mocks.confirm,
    alert: async () => {},
  },
}))

const PassThrough = defineComponent({
  setup: (_, { slots }) => () => h('div', slots.default?.()),
})

const Dialog = defineComponent({
  props: ['modelValue', 'title'],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('section', { class: 'test-dialog', 'data-title': props.title }, [
            h('header', { class: 'test-dialog-header' }, [props.title, slots.header?.()]),
            slots.default?.(),
            slots.footer?.(),
          ])
        : null
  },
})

const Table = defineComponent({
  props: ['data'],
  setup(props, { slots }) {
    provide('specTableRows', () => props.data || [])
    return () => h('div', { class: 'spec-table' }, [slots.default?.()])
  },
})

const TableColumn = defineComponent({
  props: ['prop', 'label'],
  setup(props, { slots }) {
    const rows = inject('specTableRows', () => [])
    return () =>
      h('div', { class: 'spec-column', 'data-prop': props.prop, 'data-label': props.label }, [
        h('span', { class: 'spec-column-label' }, props.label || ''),
        ...rows().map((row, index) =>
          h(
            'div',
            { class: 'spec-column-cell' },
            slots.default ? slots.default({ row, $index: index }) : String(row?.[props.prop] ?? '')
          )
        ),
      ])
  },
})

const DescriptionsItem = defineComponent({
  props: ['label'],
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'spec-desc-item', 'data-label': props.label }, [
        h('span', { class: 'spec-desc-label' }, props.label || ''),
        h('span', { class: 'spec-desc-val' }, slots.default?.()),
      ])
  },
})

const FormItem = defineComponent({
  props: ['label'],
  setup(props, { slots }) {
    return () =>
      h('div', { class: 'spec-form-item', 'data-label': props.label }, [
        h('span', { class: 'spec-form-label' }, props.label || ''),
        h('span', { class: 'spec-form-control' }, slots.default?.()),
      ])
  },
})

const ElInput = defineComponent({
  props: ['modelValue', 'value'],
  setup(props) {
    return () => h('span', { class: 'spec-input-val' }, String(props.modelValue ?? props.value ?? ''))
  },
})

const ElOption = defineComponent({
  props: ['label', 'value'],
  setup(props) {
    return () => h('div', { class: 'spec-option', 'data-value': props.value }, props.label || '')
  },
})

const wrappers = []
async function mountComp(component, props = {}, extraStubs = {}) {
  const wrapper = mount(component, {
    props,
    global: {
      config: { warnHandler: () => {} },
      directives: { loading: () => {}, permission: () => {} },
      stubs: {
        AppDialog: Dialog,
        ElDialog: Dialog,
        ElDrawer: Dialog,
        PageHeader: PassThrough,
        FinanceQueryCard: PassThrough,
        ElCard: PassThrough,
        ElRow: PassThrough,
        ElCol: PassThrough,
        ElTabs: PassThrough,
        ElTabPane: PassThrough,
        ElForm: PassThrough,
        ElFormItem: FormItem,
        ElDescriptions: PassThrough,
        ElDescriptionsItem: DescriptionsItem,
        ElTable: Table,
        ElTableColumn: TableColumn,
        ElInput,
        ElInputNumber: ElInput,
        ElSelect: PassThrough,
        ElOption,
        ElButton: PassThrough,
        ElTag: PassThrough,
        ElPagination: true,
        ElDatePicker: true,
        ElRadioGroup: PassThrough,
        ElRadio: PassThrough,
        ElRadioButton: PassThrough,
        ElCheckbox: PassThrough,
        ElAlert: PassThrough,
        ElDivider: true,
        ElTooltip: PassThrough,
        ElIcon: true,
        AttachmentUpload: true,
        ReviewDialog: true,
        ...extraStubs,
      },
    },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

function getColumnTexts(wrapper, label) {
  return wrapper
    .findAll(`.spec-column[data-label="${label}"] .spec-column-cell`)
    .map((el) => el.text().trim())
}

function getDescText(wrapper, label) {
  return wrapper
    .findAll(`.spec-desc-item[data-label="${label}"] .spec-desc-val`)
    .map((el) => el.text().trim())
}

function getFormTexts(wrapper, label) {
  return wrapper
    .findAll(`.spec-form-item[data-label="${label}"] .spec-form-control`)
    .map((el) => el.text().trim())
}

const SPEC = 'MODEL-SPEC-88'
const CODE = 'CODE-88'

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  mocks.productionTasks.mockResolvedValue({
    data: {
      list: [
        {
          id: 101,
          taskCode: 'PT-101',
          code: 'PT-101',
          productId: 9,
          productCode: CODE,
          productName: '高精度阀体',
          specification: SPEC,
          batchNo: 'B-101',
          quantity: 200,
          actualQuantity: 198,
          workshopName: '一车间',
          status: 'in_progress',
          processes: [{ id: 201, processName: 'CNC粗加工', status: 'in_progress' }],
        },
        {
          id: 102,
          taskCode: 'PT-102',
          code: 'PT-102',
          productId: 9,
          productCode: CODE,
          productName: '高精度阀体',
          specification: SPEC,
          batchNo: 'B-102',
          quantity: 200,
          actualQuantity: 198,
          workshopName: '一车间',
          status: 'inspection',
          processes: [{ id: 202, processName: 'CNC精加工', status: 'completed' }],
        },
      ],
      total: 2,
    },
  })
  mocks.productionProcesses.mockResolvedValue({
    data: {
      list: [{ id: 201, processName: 'CNC粗加工', specification: SPEC }],
      total: 1,
    },
  })
  mocks.reportSummary.mockResolvedValue({
    data: [
      {
        taskId: 101,
        taskCode: 'PT-101',
        productName: '高精度阀体',
        specification: SPEC,
        plannedQuantity: 200,
        totalQuantity: 198,
        totalQualified: 196,
        totalDefective: 2,
      },
    ],
  })
  mocks.reportDetail.mockResolvedValue({
    data: {
      list: [
        {
          id: 301,
          reportNo: 'PR-301',
          taskCode: 'PT-101',
          productName: '高精度阀体',
          specification: SPEC,
          completedQuantity: 198,
          qualifiedQuantity: 196,
          defectiveQuantity: 2,
          reportDate: '2026-11-16',
        },
      ],
      total: 1,
    },
  })
  mocks.reportStats.mockResolvedValue({ data: {} })

  const faRow = {
    id: 401,
    inspectionNo: 'FA-401',
    taskId: 101,
    taskCode: 'PT-101',
    productId: 9,
    productCode: CODE,
    productName: '高精度阀体',
    productSpecs: SPEC,
    itemSpecs: SPEC,
    firstArticleResult: 'pending',
    status: 'pending',
    batchNo: 'B-101',
    quantity: 5,
    items: [],
  }
  mocks.firstList.mockResolvedValue({ data: { list: [faRow], total: 1 } })
  mocks.firstDetail.mockResolvedValue({ data: faRow })
  mocks.firstRules.mockResolvedValue({
    data: [
      {
        id: 1,
        productCode: CODE,
        productName: '高精度阀体',
        productSpecs: SPEC,
      },
    ],
  })
  mocks.firstRuleByProduct.mockResolvedValue({ data: { id: 1, firstArticleCount: 3 } })

  const procRow = {
    id: 501,
    inspectionNo: 'PI-501',
    taskId: 101,
    taskCode: 'PT-101',
    productCode: CODE,
    itemName: '高精度阀体',
    itemSpecs: SPEC,
    productSpecs: SPEC,
    processName: 'CNC粗加工',
    batchNo: 'B-101',
    quantity: 20,
    qualifiedQuantity: 20,
    unqualifiedQuantity: 0,
    status: 'pending',
    items: [],
  }
  mocks.processList.mockResolvedValue({ data: { list: [procRow], total: 1 } })
  mocks.processDetail.mockResolvedValue({ data: procRow })
  mocks.processRules.mockResolvedValue({
    data: [{ id: 1, productCode: CODE, productName: '高精度阀体', productSpecs: SPEC }],
  })
  mocks.processPunchList.mockResolvedValue({ data: [] })

  const finalRow = {
    id: 601,
    inspectionNo: 'FI-601',
    referenceNo: 'PT-101',
    sourceType: 'production',
    itemCode: CODE,
    productCode: CODE,
    itemName: '高精度阀体',
    itemSpecs: SPEC,
    productSpecs: SPEC,
    batchNo: 'B-101',
    quantity: 198,
    qualifiedQuantity: 196,
    unqualifiedQuantity: 2,
    status: 'partial',
    inspectionDate: '2026-11-16',
    items: [],
  }
  mocks.finalList.mockResolvedValue({ data: { list: [finalRow], total: 1 } })
  mocks.finalDetail.mockResolvedValue({ data: finalRow })
  mocks.incomingDetail.mockResolvedValue({
    data: { id: 1, inspectionNo: 'IQ-1', itemCode: CODE, productCode: CODE, itemSpecs: SPEC, items: [] },
  })
  mocks.reworkStatus.mockResolvedValue({ data: {} })
  mocks.templates.mockResolvedValue({
    data: [
      {
        id: 1,
        name: 'FQC默认模板',
        templateName: 'FQC默认模板',
        status: 'active',
        isActive: true,
        items: [{ id: 1, itemName: '外观检查', type: 'visual', standard: '无划伤' }],
      },
    ],
  })
  mocks.purchaseOrders.mockResolvedValue({ data: { list: [] } })
  mocks.purchaseOrderDetail.mockResolvedValue({ data: { items: [] } })

  const ncpRow = {
    id: 701,
    ncpNo: 'NCP-701',
    inspectionNo: 'FI-601',
    materialCode: CODE,
    materialName: '高精度阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
    disposition: 'pending',
  }
  mocks.ncpList.mockResolvedValue({
    data: {
      items: [ncpRow],
      total: 1,
    },
  })
  mocks.ncpDetail.mockResolvedValue({ data: ncpRow })
  const reworkRow = {
    id: 801,
    taskNo: 'RW-801',
    materialCode: CODE,
    materialName: '高精度阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
  }
  mocks.reworkList.mockResolvedValue({ data: { data: [reworkRow], pagination: { total: 1 } } })
  mocks.reworkDetail.mockResolvedValue({ data: reworkRow })

  const scrapRow = {
    id: 901,
    scrapNo: 'SCR-901',
    materialCode: CODE,
    materialName: '高精度阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
  }
  mocks.scrapList.mockResolvedValue({ data: { data: [scrapRow], pagination: { total: 1 } } })
  mocks.scrapDetail.mockResolvedValue({ data: scrapRow })

  const roRow = {
    id: 1001,
    replacementNo: 'RO-1001',
    materialCode: CODE,
    materialName: '高精度阀体',
    materialSpecs: SPEC,
    quantity: 2,
    status: 'pending',
  }
  mocks.replacementList.mockResolvedValue({ data: { data: [roRow], pagination: { total: 1 } } })
  mocks.replacementDetail.mockResolvedValue({ data: roRow })
})

afterEach(async () => {
  wrappers.splice(0).forEach((w) => w.unmount())
  await flushPromises()
})

describe('workflow views & dialogs display true specs instead of omitting or showing code', () => {
  test('ProductionProcess displays 规格型号 column and detail header specs', async () => {
    const wrapper = await mountComp(ProductionProcess)
    expect(getColumnTexts(wrapper, '规格型号')).toContain(SPEC)
    wrapper.vm.openProcessDetails({
      id: 101,
      taskCode: 'PT-101',
      productName: '高精度阀体',
      specification: SPEC,
      batchNo: 'B-101',
    })
    await flushPromises()
    expect(wrapper.find('.test-dialog').text()).toContain(SPEC)
  })

  test('ProductionReport displays 规格型号 across summary, detail, task dropdown, and view dialog', async () => {
    const wrapper = await mountComp(ProductionReport)
    expect(getColumnTexts(wrapper, '规格型号')).toEqual(expect.arrayContaining([SPEC]))
    wrapper.vm.reportModalVisible = true
    await flushPromises()
    const optText = wrapper.findAll('.spec-option').map((el) => el.text()).join(' | ')
    expect(optText).toContain(SPEC)
    wrapper.vm.reportModalVisible = false

    wrapper.vm.viewReportDetail({
      id: 301,
      reportNo: 'PR-301',
      taskCode: 'PT-101',
      productName: '高精度阀体',
      specification: SPEC,
      completedQuantity: 198,
    })
    await flushPromises()
    expect(getDescText(wrapper, '规格型号')).toContain(SPEC)
  })

  test('FirstArticleInspection & dialogs show 产品型号 from productSpecs/itemSpecs/specification', async () => {
    const listWrapper = await mountComp(FirstArticleInspection, {}, {
      FirstArticleRulesDialog: true,
      FirstArticleCreateDialog: true,
      FirstArticleInspectDialog: true,
      FirstArticleViewDialog: true,
    })
    expect(getColumnTexts(listWrapper, '产品型号')).toContain(SPEC)

    const viewWrapper = await mountComp(FirstArticleViewDialog, {
      visible: true,
      inspection: {
        inspectionNo: 'FA-401',
        productCode: CODE,
        productName: '高精度阀体',
        productSpecs: SPEC,
      },
    })
    expect(getDescText(viewWrapper, '产品型号')).toContain(SPEC)

    const inspectWrapper = await mountComp(FirstArticleInspectDialog, {
      visible: true,
      inspection: {
        inspectionNo: 'FA-401',
        productCode: CODE,
        productName: '高精度阀体',
        productSpecs: SPEC,
        items: [],
      },
    })
    expect(getDescText(inspectWrapper, '产品型号')).toContain(SPEC)

    const rulesWrapper = await mountComp(FirstArticleRulesDialog, { visible: false })
    await rulesWrapper.setProps({ visible: true })
    await flushPromises()
    expect(getColumnTexts(rulesWrapper, '产品型号')).toContain(SPEC)

    const createWrapper = await mountComp(FirstArticleCreateDialog, { visible: false })
    await createWrapper.setProps({ visible: true })
    await flushPromises()
    await createWrapper.vm.handleTaskChange(101)
    await flushPromises()
    expect(getFormTexts(createWrapper, '产品型号')).toContain(SPEC)
  })

  test('ProcessInspection & ProcessInspectionRulesDialog show 产品型号 in list, create, view, judge, and rules', async () => {
    const rulesWrapper = await mountComp(ProcessInspectionRulesDialog, { visible: false })
    await rulesWrapper.setProps({ visible: true })
    await flushPromises()
    expect(getColumnTexts(rulesWrapper, '产品型号')).toContain(SPEC)

    const wrapper = await mountComp(ProcessInspection, {}, { ProcessInspectionRulesDialog: true })
    expect(getColumnTexts(wrapper, '产品型号')).toContain(SPEC)

    wrapper.vm.handleCreate()
    await flushPromises()
    await wrapper.vm.handleOrderChange('PT-101')
    await flushPromises()
    expect(getFormTexts(wrapper, '产品型号')).toContain(SPEC)

    await wrapper.vm.handleView({ id: 501 })
    await flushPromises()
    expect(getDescText(wrapper, '产品型号')).toContain(SPEC)

    await wrapper.vm.handleJudge({ id: 501 })
    await flushPromises()
    expect(getFormTexts(wrapper, '产品型号')).toContain(SPEC)
  })

  test('FinalInspection & DetailDialog/ReportDialog separate 产品编码 (CODE-88) from 产品型号 (MODEL-SPEC-88)', async () => {
    const wrapper = await mountComp(FinalInspection)
    expect(getColumnTexts(wrapper, '产品编码')).toContain(CODE)
    expect(getColumnTexts(wrapper, '产品型号')).toContain(SPEC)
    expect(getColumnTexts(wrapper, '产品型号')).not.toContain(CODE)

    await wrapper.vm.handleCreate()
    await flushPromises()
    await wrapper.vm.handleOrderChange('PT-102')
    await flushPromises()
    expect(getFormTexts(wrapper, '产品编码')).toContain(CODE)
    expect(getFormTexts(wrapper, '产品型号')).toContain(SPEC)
    expect(getFormTexts(wrapper, '产品型号')).not.toContain(CODE)
    wrapper.vm.createDialogVisible = false
    await flushPromises()

    await wrapper.vm.handleInspect({ id: 601, quantity: 198, sourceType: 'production' })
    await flushPromises()
    expect(getDescText(wrapper, '产品型号')).toContain(SPEC)
    expect(getDescText(wrapper, '产品型号')).not.toContain(CODE)
    wrapper.vm.inspectDialogVisible = false
    await flushPromises()

    await wrapper.vm.handleView({ id: 601 })
    await flushPromises()
    expect(getDescText(wrapper, '产品型号')).toContain(SPEC)
    expect(getDescText(wrapper, '产品型号')).not.toContain(CODE)

    const detailWrapper = await mountComp(DetailDialog, { visible: false, row: null })
    await detailWrapper.setProps({ visible: true, row: { id: 1 } })
    await flushPromises()
    expect(getDescText(detailWrapper, '物料编码')).toContain(CODE)
    expect(getDescText(detailWrapper, '产品型号')).toContain(SPEC)
    expect(getDescText(detailWrapper, '产品型号')).not.toContain(CODE)

    const reportWrapper = await mountComp(ReportDialog, {
      visible: true,
      inspection: { inspectionNo: 'IQ-1', productCode: CODE, itemSpecs: SPEC },
    })
    expect(reportWrapper.text()).toContain(SPEC)
    expect(reportWrapper.text()).not.toContain(`产品型号：${CODE}`)
  })

  test('NonconformingProducts, ReworkTasks, ScrapRecords, and ReplacementOrders show 规格型号', async () => {
    const ncpWrapper = await mountComp(NonconformingProducts)
    expect(getColumnTexts(ncpWrapper, '规格型号')).toContain(SPEC)
    await ncpWrapper.vm.handleView(ncpWrapper.vm.tableData[0])
    await flushPromises()
    expect(getDescText(ncpWrapper, '规格型号')).toContain(SPEC)

    const reworkWrapper = await mountComp(ReworkTasks)
    expect(getColumnTexts(reworkWrapper, '规格型号')).toContain(SPEC)
    await reworkWrapper.vm.viewDetail({ id: 801 })
    await flushPromises()
    expect(getDescText(reworkWrapper, '规格型号')).toContain(SPEC)

    const scrapWrapper = await mountComp(ScrapRecords)
    expect(getColumnTexts(scrapWrapper, '规格型号')).toContain(SPEC)
    await scrapWrapper.vm.viewDetail({ id: 901 })
    await flushPromises()
    expect(getDescText(scrapWrapper, '规格型号')).toContain(SPEC)

    const roWrapper = await mountComp(ReplacementOrders)
    expect(getColumnTexts(roWrapper, '规格型号')).toContain(SPEC)
    await roWrapper.vm.viewDetail({ id: 1001 })
    await flushPromises()
    expect(getDescText(roWrapper, '规格型号')).toContain(SPEC)
  })
})
