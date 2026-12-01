<template>
  <div class="module-page finance-settings">
    <PageHeader title="系统设置" subtitle="管理财务模块的全局参数、税务规则、业务字典及自动化任务">
      <template #actions v-if="canViewSettings">
<el-button v-permission="'finance:settings:update'" type="warning" plain @click="handleReset" :loading="resetting">重置为默认</el-button>
          <el-button v-permission="'finance:settings:update'" type="primary" @click="handleSave" :loading="saving">保存设置</el-button>
      </template>
    </PageHeader>

    <el-tabs v-model="activeTab" class="settings-tabs module-tabs" type="border-card" v-loading="loading">

      <!-- 基础发票设置 -->
      <el-tab-pane label="基础设置" name="base" v-if="canViewSettings">
        <el-form :model="settings.invoice" label-position="top">
          <el-row :gutter="24">
            <el-col :span="8">
              <el-form-item label="默认付款期限（天）">
                <el-input-number v-model="settings.invoice.defaultPaymentTermDays" :min="1" :max="365" class="w-full" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="默认货币">
                <el-select v-model="settings.invoice.defaultCurrency" class="w-full">
                  <el-option v-for="item in dictStore.getOptions('currency_type')" :key="item.value" :label="item.label" :value="item.value" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="付款条款文本">
                <el-input v-model="settings.invoice.defaultPaymentTermsText" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-divider content-position="left">前缀设置</el-divider>
          <el-row :gutter="24">
            <el-col :span="8">
              <el-form-item label="应收发票前缀">
                <el-input v-model="settings.invoice.invoiceNumberPrefix.AR" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="应付发票前缀">
                <el-input v-model="settings.invoice.invoiceNumberPrefix.AP" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="收款单前缀">
                <el-input v-model="settings.invoice.receiptNumberPrefix" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-divider content-position="left">列表选项</el-divider>
          <el-row :gutter="24">
            <el-col :span="12">
              <el-form-item label="付款期限选项（天）">
                <el-select
                  v-model="settings.invoice.paymentTermOptions"
                  multiple
                  filterable
                  allow-create
                  default-first-option
                  placeholder="输入天数并回车添加"
                  class="w-full"
                >
                  <el-option :value="0" label="即时付款 (0)" />
                  <el-option :value="7" label="7天" />
                  <el-option :value="15" label="15天" />
                  <el-option :value="30" label="30天" />
                  <el-option :value="45" label="45天" />
                  <el-option :value="60" label="60天" />
                  <el-option :value="90" label="90天" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="默认每页显示条数">
                <el-select v-model="settings.invoice.pagination.defaultPageSize" class="w-full">
                  <el-option
                    v-for="size in settings.invoice.pagination.pageSizeOptions"
                    :key="size"
                    :label="`${size} 条/页`"
                    :value="size"
                  />
                </el-select>
              </el-form-item>
            </el-col>
          </el-row>
        </el-form>
      </el-tab-pane>

      <!-- 税务设置 -->
      <el-tab-pane label="税务设置" name="tax" v-if="canViewSettings">
        <el-row :gutter="24">
          <el-col :span="12">
            <el-card shadow="never" class="inner-card">
              <template #header>税率配置</template>
              <el-form :model="settings.tax" label-position="top">
                <el-form-item label="默认增值税率">
                  <el-select v-model="settings.tax.defaultVATRate" class="w-full">
                    <el-option v-for="rate in settings.tax.vatRateOptions" :key="rate" :label="formatPercent(rate)" :value="rate" />
                  </el-select>
                </el-form-item>
                <el-form-item label="可选税率列表">
                  <el-select v-model="settings.tax.vatRateOptions" multiple class="w-full">
                    <el-option label="0%" :value="0" />
                    <el-option label="1%" :value="0.01" />
                    <el-option label="3%" :value="0.03" />
                    <el-option label="6%" :value="0.06" />
                    <el-option label="9%" :value="0.09" />
                    <el-option label="13%" :value="0.13" />
                  </el-select>
                </el-form-item>
                <el-row :gutter="12">
                   <el-col :span="12">
                     <el-form-item label="企业所得税率">
                      <el-input-number v-model="settings.tax.incomeTaxRate" :min="0" :max="1" :step="0.01" :precision="2" class="w-full" />
                    </el-form-item>
                   </el-col>
                   <el-col :span="12">
                     <el-form-item label="附加税费率">
                      <el-input-number v-model="settings.tax.additionalTaxRate" :min="0" :max="1" :step="0.01" :precision="2" class="w-full" />
                    </el-form-item>
                   </el-col>
                </el-row>
              </el-form>
            </el-card>
          </el-col>
          <el-col :span="12">
            <el-card shadow="never" class="inner-card">
              <template #header>税务字典</template>
              <el-form :model="settings.tax" label-position="top">
                <el-form-item label="申报类型">
                  <el-select v-model="settings.tax.returnTypes" multiple filterable allow-create default-first-option placeholder="输入并回车添加" class="w-full">
                    <el-option v-for="item in settings.tax.returnTypes" :key="item" :label="item" :value="item" />
                  </el-select>
                </el-form-item>
                <el-form-item label="申报状态">
                  <el-select v-model="settings.tax.returnStatuses" multiple filterable allow-create default-first-option placeholder="输入并回车添加" class="w-full">
                    <el-option v-for="item in settings.tax.returnStatuses" :key="item" :label="item" :value="item" />
                  </el-select>
                </el-form-item>
                <el-form-item label="税务发票类型">
                  <el-select v-model="settings.tax.invoiceTypes" multiple filterable allow-create default-first-option placeholder="输入并回车添加" class="w-full">
                    <el-option v-for="item in settings.tax.invoiceTypes" :key="item" :label="item" :value="item" />
                  </el-select>
                </el-form-item>
              </el-form>
            </el-card>
          </el-col>
        </el-row>
      </el-tab-pane>

      <!-- 银行/现金设置 -->
      <el-tab-pane label="银行/现金" name="bank" v-if="canViewSettings">
        <el-row :gutter="24">
          <el-col :span="12">
            <div class="section-header">
              <h4>支付方式配置</h4>
              <el-button v-permission="'finance:settings:update'" size="small" type="primary" :icon="Plus" @click="addPaymentMethod">添加</el-button>
            </div>
            <el-table :data="settings.bank.paymentMethods" data-no-auto-sort border class="journal-table w-full" height="400">
              <el-table-column type="selection" width="45" fixed="left" />
              <el-table-column label="显示名称 (Label)" prop="label">
                <template #default="scope">
                  <el-input v-model="scope.row.label" placeholder="显示名称" />
                </template>
              </el-table-column>
              <el-table-column label="代码 (Value)" prop="value">
                <template #default="scope">
                  <el-input v-model="scope.row.value" placeholder="代码值" />
                </template>
              </el-table-column>
              <el-table-column label="操作" min-width="100" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
                <template #default="scope">
                  <div class="table-actions">
                    <el-button v-permission="'finance:settings:update'" size="small" type="danger" @click="removePaymentMethod(scope.$index)">
                      <el-icon><Delete /></el-icon> 删除
                    </el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </el-col>
          <el-col :span="12">
            <div class="section-header">
              <h4>交易类型 (系统核心)</h4>
            </div>
            <el-table :data="settings.bank.transactionTypes" border class="journal-table w-full">
              <el-table-column type="selection" width="45" fixed="left" />
              <el-table-column label="显示名称" prop="label" />
              <el-table-column label="代码值" prop="value" />
            </el-table>
            <el-alert title="注：交易类型涉及系统核心逻辑，暂开放查看，不可修改代码值。" type="info" :closable="false" class="mt-10" />
          </el-col>
        </el-row>
      </el-tab-pane>

      <!-- 总账配置 -->
      <el-tab-pane label="总账配置" name="gl" v-if="canViewSettings">
        <el-form :model="settings.gl" label-position="top" style="max-width: 600px;">
          <el-form-item label="单据类型列表">
            <el-select
              v-model="settings.gl.documentTypes"
              multiple
              filterable
              allow-create
              default-first-option
              placeholder="输入并回车添加"
              class="w-full"
            >
              <el-option v-for="item in settings.gl.documentTypes" :key="item" :label="item" :value="item" />
            </el-select>
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <!-- 系统与规则 -->
      <el-tab-pane label="系统与规则" name="system" v-if="canViewSettings">
        <el-row :gutter="24">
          <el-col :span="12">
            <el-card shadow="never" class="inner-card">
              <template #header>业务规则</template>
              <el-form :model="settings.businessRules" label-position="top">
                <el-row :gutter="12">
                    <el-col :span="12">
                        <el-form-item label="金额精度">
                          <el-input-number v-model="settings.businessRules.amountPrecision" :min="0" :max="6" class="w-full" />
                        </el-form-item>
                    </el-col>
                    <el-col :span="12">
                        <el-form-item label="汇率精度">
                          <el-input-number v-model="settings.businessRules.exchangeRatePrecision" :min="2" :max="8" class="w-full" />
                        </el-form-item>
                    </el-col>
                </el-row>
                <el-form-item>
                  <el-checkbox v-model="settings.businessRules.enforceBalancedEntry">强制借贷平衡</el-checkbox>
                </el-form-item>
                <el-form-item>
                  <el-checkbox v-model="settings.businessRules.allowNegativeBalance">允许负余额</el-checkbox>
                </el-form-item>
              </el-form>
            </el-card>
          </el-col>
          <el-col :span="12">
            <el-card shadow="never" class="inner-card">
              <template #header>系统概况</template>
              <el-form :model="settings.system" label-position="top">
                <el-form-item label="默认创建人">
                  <el-input v-model="settings.system.defaultCreator" />
                </el-form-item>
                <el-form-item label="默认操作人">
                  <el-input v-model="settings.system.defaultOperator" />
                </el-form-item>
              </el-form>
              <el-divider>会计期间</el-divider>
              <el-form :model="settings.period" label-position="top">
                <el-form-item>
                  <el-checkbox v-model="settings.period.autoGetCurrentPeriod">自动获取当前会计期间</el-checkbox>
                </el-form-item>
              </el-form>
            </el-card>
          </el-col>
        </el-row>
      </el-tab-pane>
      <!-- 自动化任务 -->
      <el-tab-pane label="自动化任务" name="automation" v-if="canViewAutomation" lazy>
        <AutomationTab />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { useDictionaryStore } from '@/stores/dictionary'
import { ref, reactive, computed, watch, defineAsyncComponent } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Delete } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
const AutomationTab = defineAsyncComponent(() => import('./AutomationTab.vue'))

const dictStore = useDictionaryStore()

const authStore = useAuthStore()
const canViewSettings = computed(() => authStore.hasPermission('finance:settings:view'))
const canViewAutomation = computed(() => authStore.hasPermission('finance:automation:view'))
const activeTab = ref('base')

const addPaymentMethod = () => {
    settings.bank.paymentMethods.push({ label: '新支付方式', value: 'new_method' })
}

const removePaymentMethod = (index) => {
    settings.bank.paymentMethods.splice(index, 1)
}

const loading = ref(false)
const saving = ref(false)
const resetting = ref(false)
const settingsLoaded = ref(false)

const settings = reactive({
  tax: {
    defaultVATRate: 0.13,
    vatRateOptions: [0, 0.03, 0.06, 0.09, 0.13],
    incomeTaxRate: 0.25,
    additionalTaxRate: 0.12,
    returnTypes: [],
    returnStatuses: [],
    invoiceTypes: [],
    invoiceStatuses: []
  },
  bank: {
    paymentMethods: [],
    transactionTypes: [],
    transactionCategories: {
      income: [],
      expense: [],
      transfer: []
    }
  },
  gl: {
    documentTypes: [],
    entryStatuses: []
  },
  invoice: {
    defaultPaymentTermDays: 30,
    defaultPaymentTermsText: '30天付款',
    defaultCurrency: 'CNY',
    defaultExchangeRate: 1.0,
    invoiceNumberPrefix: {
      AR: 'AR',
      AP: 'AP'
    },
    receiptNumberPrefix: 'RC',
    paymentTermOptions: [0, 7, 15, 30, 45, 60, 90],
    pagination: {
      defaultPageSize: DEFAULT_PAGE_SIZE,
      pageSizeOptions: [...PAGE_SIZE_OPTIONS]
    }
  },
  businessRules: {
    allowNegativeBalance: false,
    enforceBalancedEntry: true,
    amountPrecision: 2,
    exchangeRatePrecision: 4
  },
  period: {
    defaultPeriodId: null,
    autoGetCurrentPeriod: true
  },
  system: {
    defaultCreator: 'system',
    defaultOperator: 'system'
  }
})

const formatPercent = (value) => {
  return `${(value * 100).toFixed(0)}%`
}

const loadSettings = async () => {
  if (!canViewSettings.value || loading.value) return
  loading.value = true
  settingsLoaded.value = false
  try {
    const res = await financeApi.settings.get()
    const data = res.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('设置响应无效')
    if (data) {
      // 深度合并或手动赋值，确保响应式丢失
      // Tax
      if (data.tax) Object.assign(settings.tax, data.tax)

      // Invoice
      if (data.invoice) {
        Object.assign(settings.invoice, data.invoice)
        // 确保 invoiceNumberPrefix 存在
        if (!settings.invoice.invoiceNumberPrefix) {
            settings.invoice.invoiceNumberPrefix = { AR: 'AR', AP: 'AP' }
        }
      }

      // Bank
      if (data.bank) {
          settings.bank.paymentMethods = data.bank.paymentMethods || []
          settings.bank.transactionTypes = data.bank.transactionTypes || []
          settings.bank.transactionCategories = data.bank.transactionCategories || { income: [], expense: [], transfer: [] }
      }

      // GL
      if (data.gl) {
          settings.gl.documentTypes = data.gl.documentTypes || []
          settings.gl.entryStatuses = data.gl.entryStatuses || []
      }

      // Other
      if (data.businessRules) Object.assign(settings.businessRules, data.businessRules)
      if (data.period) Object.assign(settings.period, data.period)
      if (data.system) Object.assign(settings.system, data.system)
    }
    settingsLoaded.value = true
  } catch (error) {
    console.error('加载设置失败:', error)
    ElMessage.error('加载设置失败')
  } finally {
    loading.value = false
  }
}

const handleSave = async () => {
  if (loading.value || saving.value || resetting.value || !canViewSettings.value || !authStore.hasPermission('finance:settings:update')) return
  if (!settingsLoaded.value) return ElMessage.warning('请先成功加载设置后再保存')
  saving.value = true
  try {
    await financeApi.settings.update(settings)
    ElMessage.success('设置已保存')
  } catch (error) {
    console.error('保存设置失败:', error)
    ElMessage.error('保存失败')
  } finally {
    saving.value = false
  }
}

const handleReset = async () => {
  if (loading.value || saving.value || resetting.value || !canViewSettings.value || !authStore.hasPermission('finance:settings:update')) return
  resetting.value = true
  try {
    await ElMessageBox.confirm('确定要重置为默认配置吗？', '警告', {
      type: 'warning'
    })

    resetting.value = true
    const res = await financeApi.settings.reset()
    if (res.data) {
      Object.assign(settings, res.data)
      settingsLoaded.value = true
      ElMessage.success('已重置为默认配置')
    }
  } catch (error) {
    if (error !== 'cancel') {
      console.error('重置失败:', error)
      ElMessage.error('重置失败')
    }
  } finally {
    resetting.value = false
  }
}

const route = useRoute()
watch([() => route.query.tab, canViewSettings, canViewAutomation], ([requested]) => {
  const settingsTabs = ['base', 'tax', 'bank', 'gl', 'system']
  if (requested === 'automation' && canViewAutomation.value) activeTab.value = 'automation'
  else if (canViewSettings.value) activeTab.value = settingsTabs.includes(requested) ? requested : 'base'
  else if (canViewAutomation.value) activeTab.value = 'automation'
}, { immediate: true })
watch(canViewSettings, allowed => {
  if (allowed) loadSettings()
  else settingsLoaded.value = false
}, { immediate: true })

</script>

<style scoped>
.finance-settings {
  padding: 20px;
}

.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0;
  font-size: 24px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 5px 0 0 0;
  color: var(--color-text-secondary);
  font-size: 14px;
}

.settings-tabs :deep(.el-tabs__item) {
  transition: background-color 0.3s, border-color 0.3s, color 0.3s, box-shadow 0.3s, opacity 0.3s, transform 0.3s;
}

.inner-card {
  height: 100%;
  overflow: hidden;
  transition: background-color 0.3s, border-color 0.3s, color 0.3s, box-shadow 0.3s, opacity 0.3s, transform 0.3s;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  padding-bottom: 12px;
  border-bottom: 2px solid var(--color-border-light);
}

.section-header h4 {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 16px;
  font-weight: 600;
}

.form-hint {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-top: 4px;
}

.settings-tabs :deep(.el-input__wrapper),
.settings-tabs :deep(.el-input-number__wrapper) {
  transition: background-color 0.3s, border-color 0.3s, color 0.3s, box-shadow 0.3s, opacity 0.3s, transform 0.3s;
}

.settings-tabs :deep(.el-table) {
  overflow: hidden;
}

.settings-tabs :deep(.el-divider__text) {
  font-weight: 500;
  color: var(--color-text-regular);
}
</style>
