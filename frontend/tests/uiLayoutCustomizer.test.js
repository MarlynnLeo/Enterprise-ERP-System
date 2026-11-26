import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  ElButton,
  ElCheckbox,
  ElCol,
  ElDescriptions,
  ElDescriptionsItem,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElRow,
  ElTable,
  ElTableColumn
} from 'element-plus'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import {
  applyTableColumnPreferences,
  buildScopeKey,
  normalizeDialogScopeTitle
} from '@/utils/uiLayoutCustomizer'

vi.mock('@/api/user', () => ({
  userApi: {
    getUiPreferences: vi.fn().mockResolvedValue({ data: { preferences: {} } }),
    saveUiPreference: vi.fn().mockImplementation(async ({ scopeKey, config }) => ({
      data: { scopeKey, config }
    })),
    resetUiPreference: vi.fn().mockImplementation(async (scopeKey) => ({
      data: { scopeKey, config: null }
    }))
  }
}))

let pinia

const waitForDialog = async () => {
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
}

const waitForConfigRows = async () => {
  await vi.waitFor(
    () => {
      if (document.querySelectorAll('.view-layout-config__row').length === 0) {
        throw new Error('waiting for config dialog')
      }
    },
    { timeout: 3000, interval: 15 }
  )
  await flushPromises()
}

describe('uiLayoutCustomizer utilities & integration', () => {
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  test('normalizes create/edit/detail titles so dynamic record codes share one layout scopeKey', () => {
    const createKey = buildScopeKey({
      routePath: '/production/plan',
      kind: 'dialog',
      mode: 'form',
      title: '新建生产计划'
    })
    const editKey = buildScopeKey({
      routePath: '/production/plan',
      kind: 'dialog',
      mode: 'form',
      title: '编辑生产计划'
    })
    const detailKeyA = buildScopeKey({
      routePath: '/production/plan',
      kind: 'dialog',
      mode: 'view',
      title: '生产计划详情 - PLAN-2026-001'
    })
    const detailKeyB = buildScopeKey({
      routePath: '/production/plan',
      kind: 'dialog',
      mode: 'view',
      title: '生产计划详情 - PLAN-2026-999'
    })

    expect(normalizeDialogScopeTitle('生产计划详情 - PLAN-2026-001')).toBe('生产计划')
    expect(createKey).toBe('dialog:/production/plan:form:生产计划')
    expect(editKey).toBe(createKey)
    expect(detailKeyA).toBe('dialog:/production/plan:view:生产计划')
    expect(detailKeyB).toBe(detailKeyA)
  })

  test('applyTableColumnPreferences moves 客户交期 first, hides unchecked column, and strips conflicting fixed="left"', () => {
    const cols = [
      h(ElTableColumn, { type: 'selection', width: 45, fixed: 'left' }),
      h(ElTableColumn, { prop: 'code', label: '计划编号', fixed: 'left' }),
      h(ElTableColumn, { prop: 'specification', label: '型号规格' }),
      h(ElTableColumn, { label: '客户交期' }),
      h(ElTableColumn, { label: '操作', className: 'operation-column', fixed: 'right' })
    ]

    const result = applyTableColumnPreferences(cols, [
      { key: '客户交期', visible: true, order: 0 },
      { key: 'code', visible: true, order: 1 },
      { key: 'specification', visible: false, order: 2 }
    ])

    const labels = result.vnodes.map((node) => node.props?.label || node.props?.type)
    expect(labels).toEqual(['selection', '客户交期', '计划编号', '操作'])
    expect(result.vnodes[2].props?.fixed).toBeUndefined()
    expect(result.vnodes[3].props?.fixed).toBe('right')
  })

  test('BusinessTable allows moving 客户交期 to column 1 interactively and resets back to default', async () => {
    const host = document.createElement('div')
    document.body.append(host)

    const TablePage = defineComponent({
      components: { BusinessTable, ElTableColumn },
      setup: () => ({ rows: [{ id: 1, code: 'P-1', deliveryDate: '2026-12-01', productName: '电机' }] }),
      template: `
        <BusinessTable title="生产计划管理" :data="rows" preference-key="plan-test">
          <el-table-column prop="code" label="计划编号" fixed="left" />
          <el-table-column prop="productName" label="产品名称" />
          <el-table-column prop="deliveryDate" label="客户交期" />
        </BusinessTable>
      `
    })

    const wrapper = mount(TablePage, {
      attachTo: host,
      global: {
        plugins: [pinia],
        components: { ElButton, ElCheckbox, ElCol, ElDialog, ElRow, ElTable, ElTableColumn },
        mocks: { $route: { path: '/production/plan' } }
      }
    })

    try {
      await waitForDialog()
      const headerTextsBefore = () =>
        wrapper.findAll('.el-table__header th .cell').map((el) => el.text().trim()).filter(Boolean)
      expect(headerTextsBefore()).toEqual(['计划编号', '产品名称', '客户交期'])

      await wrapper.get('.business-table__column-config-btn').trigger('click')
      await waitForConfigRows()

      const rows = Array.from(document.querySelectorAll('.view-layout-config__row'))
      const deliveryRow = rows.find((el) => el.textContent.includes('客户交期'))
      expect(deliveryRow).toBeTruthy()
      const topBtn = deliveryRow.querySelector('button[title="置顶（移至第1位）"]')
      topBtn.click()
      await flushPromises()

      const saveBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('保存设置')
      )
      saveBtn.click()
      await flushPromises()

      expect(headerTextsBefore()).toEqual(['客户交期', '计划编号', '产品名称'])

      await wrapper.get('.business-table__column-config-btn').trigger('click')
      await waitForConfigRows()
      const resetBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('恢复默认')
      )
      resetBtn.click()
      await waitForDialog()

      expect(headerTextsBefore()).toEqual(['计划编号', '产品名称', '客户交期'])
    } finally {
      wrapper.unmount()
      host.remove()
    }
  })

  test('AppDialog reorders form items, locks required fields against hiding, and preserves form ref validate()', async () => {
    const host = document.createElement('div')
    document.body.append(host)

    const FormPage = defineComponent({
      components: { AppDialog, ElForm, ElFormItem, ElRow, ElCol, ElInput },
      setup() {
        const visible = ref(true)
        const formRef = ref(null)
        const formData = ref({ code: '', name: '', deliveryDate: '' })
        const rules = {
          name: [{ required: true, message: '请输入计划名称', trigger: 'blur' }],
          deliveryDate: [{ required: true, message: '请选择客户交期', trigger: 'change' }]
        }
        const validateForm = () => formRef.value.validate()
        return { visible, formRef, formData, rules, validateForm }
      },
      template: `
        <AppDialog v-model="visible" title="新建生产计划" mode="form" preference-key="form-test">
          <el-form ref="formRef" :model="formData" :rules="rules" label-width="90px">
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="计划编号" prop="code">
                  <el-input v-model="formData.code" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="计划名称" prop="name">
                  <el-input v-model="formData.name" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="客户交期" prop="deliveryDate">
                  <el-input v-model="formData.deliveryDate" />
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
        </AppDialog>
      `
    })

    const wrapper = mount(FormPage, {
      attachTo: host,
      global: {
        plugins: [pinia],
        components: {
          ElButton,
          ElCheckbox,
          ElCol,
          ElDescriptions,
          ElDescriptionsItem,
          ElDialog,
          ElForm,
          ElFormItem,
          ElInput,
          ElRow,
          ElTable,
          ElTableColumn
        },
        mocks: { $route: { path: '/production/plan' } }
      }
    })

    try {
      await waitForDialog()
      const layoutBtn = document.querySelector('.app-dialog__layout-config-btn')
      expect(layoutBtn).not.toBeNull()
      layoutBtn.click()
      await waitForConfigRows()

      const rows = Array.from(document.querySelectorAll('.view-layout-config__row'))
      const nameRow = rows.find((el) => el.textContent.includes('计划名称'))
      const codeRow = rows.find((el) => el.textContent.includes('计划编号'))
      const deliveryRow = rows.find((el) => el.textContent.includes('客户交期'))

      // 必填字段“计划名称”禁用取消勾选，“计划编号”非必填可隐藏
      expect(nameRow.querySelector('input[type="checkbox"]').disabled).toBe(true)
      expect(codeRow.querySelector('input[type="checkbox"]').disabled).toBe(false)

      // 隐藏“计划编号”，把“客户交期”置顶
      codeRow.querySelector('input[type="checkbox"]').click()
      deliveryRow.querySelector('button[title="置顶（移至第1位）"]').click()
      await flushPromises()

      const saveBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('保存设置')
      )
      saveBtn.click()
      await flushPromises()

      const renderedLabels = Array.from(document.querySelectorAll('.el-form-item__label')).map(
        (el) => el.textContent.trim()
      )
      expect(renderedLabels).toEqual(['客户交期', '计划名称'])

      // 重排与隐藏后 formRef.validate() 仍绑定到父组件且正常执行必填校验
      await expect(wrapper.vm.validateForm()).rejects.toBeTruthy()
      wrapper.vm.formData.name = '计划A'
      wrapper.vm.formData.deliveryDate = '2026-12-01'
      await expect(wrapper.vm.validateForm()).resolves.toBe(true)
    } finally {
      wrapper.unmount()
      host.remove()
    }
  })

  test('AppDialog view mode exposes both descriptions and nested table sections for customization', async () => {
    const host = document.createElement('div')
    document.body.append(host)

    const DetailPage = defineComponent({
      components: { AppDialog, ElDescriptions, ElDescriptionsItem, ElTable, ElTableColumn },
      setup: () => ({ visible: ref(true), items: [{ code: 'M-1', qty: 10 }] }),
      template: `
        <AppDialog v-model="visible" title="生产计划详情 - P-1" mode="view">
          <el-descriptions :column="2" border>
            <el-descriptions-item label="计划编号">P-1</el-descriptions-item>
            <el-descriptions-item label="客户交期">2026-12-01</el-descriptions-item>
          </el-descriptions>
          <el-table :data="items">
            <el-table-column prop="code" label="物料编码" />
            <el-table-column prop="qty" label="需求数量" />
          </el-table>
        </AppDialog>
      `
    })

    const wrapper = mount(DetailPage, {
      attachTo: host,
      global: {
        plugins: [pinia],
        components: { ElButton, ElCheckbox, ElDialog, ElDescriptions, ElDescriptionsItem, ElTable, ElTableColumn },
        mocks: { $route: { path: '/production/plan' } }
      }
    })

    try {
      await waitForDialog()
      document.querySelector('.app-dialog__layout-config-btn').click()
      await waitForConfigRows()

      const sectionTitles = Array.from(
        document.querySelectorAll('.view-layout-config__section-title')
      ).map((el) => el.textContent)
      expect(sectionTitles.some((t) => t.includes('详情信息字段'))).toBe(true)
      expect(sectionTitles.some((t) => t.includes('明细表格列'))).toBe(true)
    } finally {
      wrapper.unmount()
      host.remove()
    }
  })
})
