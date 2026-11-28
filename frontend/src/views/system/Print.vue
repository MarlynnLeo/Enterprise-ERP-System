<!--
/**
 * Print.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page print-templates-container">
    <PageHeader title="打印管理" subtitle="管理打印模板与配置" />

    <!-- 标签切换区域 -->
    <el-card class="search-card">
      <div class="tab-switch-header">
        <el-radio-group v-model="activeTab" size="default">
          <el-radio-button value="templates">打印模板</el-radio-button>
          <el-radio-button v-if="canReadCompanySettings" value="company">公司信息</el-radio-button>
        </el-radio-group>
        <el-button v-permission="'system:print:create'" v-if="activeTab === 'templates'" type="primary" @click="openTemplateDialog()">新增模板</el-button>
        <el-button v-permission="'system:settings:write'" v-if="activeTab === 'company' && canWriteCompanySettings" type="primary" @click="saveCompanyInfo" :loading="savingCompanyInfo">保存公司信息</el-button>
      </div>
    </el-card>

    <!-- 打印模板管理 -->
    <template v-if="activeTab === 'templates'">
      <!-- 搜索区域 -->
      <FinanceQueryCard
        :model="templatesQuery"
        :loading="loadingTemplates"
        @search="handleTemplatesSearch"
        @reset="resetTemplatesQuery"
      >
        <template #basic>
        <el-form-item label="模板名称">
          <el-input  v-model="templatesQuery.name" placeholder="输入模板名称" clearable ></el-input>
        </el-form-item>
        </template>
        <template #advanced>
        <el-form-item label="所属模块">
          <el-select v-model="templatesQuery.module" placeholder="选择模块" clearable>
            <el-option
              v-for="item in moduleOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="模板类型">
          <el-select v-model="templatesQuery.template_type" placeholder="选择类型" clearable>
            <el-option
              v-for="item in templateTypeOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        </template>
      </FinanceQueryCard>

    <!-- 表格区域 -->
    <el-card class="data-card">
      <BusinessTable title="打印管理" :loading="loadingTemplates" :batch-actions="batchActions" :batch-loading="savingTemplate || deletingTemplate" :batch-refresh="fetchPrintTemplates"
        :data="printTemplates"
        class="w-full"
        border
        v-loading="loadingTemplates"
      >
        <el-table-column prop="id" label="ID" width="80"></el-table-column>
        <el-table-column prop="name" label="模板名称" width="240"></el-table-column>
        <el-table-column prop="module" label="所属模块" width="120"></el-table-column>
        <el-table-column prop="templateType" label="模板类型" width="240"></el-table-column>
        <el-table-column prop="paperSize" label="纸张大小" width="120"></el-table-column>
        <el-table-column prop="isDefault" label="是否默认" width="100">
          <template #default="scope">
            <el-tag :type="scope.row.isDefault ? 'success' : 'info'">
              {{ scope.row.isDefault ? '是' : '否' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="120">
          <template #default="scope">
            <el-tag :type="scope.row.status ? 'success' : 'info'">
              {{ scope.row.status ? '启用' : '禁用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建时间" width="180"></el-table-column>
        <template #actions="scope">
            <div class="table-actions">
              <el-button size="small" @click="openTemplateDialog(scope.row)" v-permission="'system:print:update'">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button type="success" size="small" @click="previewTemplate(scope.row)">
                <el-icon><View /></el-icon> 预览
              </el-button>
              <el-button v-permission="'system:print:delete'" type="danger" size="small" @click="deletePrintTemplate(scope.row.id)">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="templatesQuery.page"
          v-model:page-size="templatesQuery.limit"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(parseInt(templatesTotal) || 0, 0)"
          @size-change="handleTemplatesSizeChange"
          @current-change="handleTemplatesCurrentChange"
        >
        </el-pagination>
      </div>
    </el-card>
    </template>

    <!-- 公司信息配置 -->
    <template v-if="activeTab === 'company'">
      <el-card class="data-card">
        <el-form :model="companyInfo" label-width="120px" class="w-max-800">
          <el-form-item label="公司名称">
            <el-input v-model="companyInfo.company_name" placeholder="请输入公司名称" />
          </el-form-item>

          <el-form-item label="公司电话">
            <el-input v-model="companyInfo.company_phone" placeholder="请输入公司电话" />
          </el-form-item>

          <el-form-item label="公司传真">
            <el-input v-model="companyInfo.company_fax" placeholder="请输入公司传真" />
          </el-form-item>

          <el-form-item label="公司地址">
            <el-input
              v-model="companyInfo.company_address"
              type="textarea"
              :rows="3"
              placeholder="请输入公司地址"
            />
          </el-form-item>
        </el-form>

        <el-alert
          title="提示"
          type="info"
          :closable="false"
          show-icon
          class="row-mt-20"
        >
          这些信息将用于所有打印模板中，可以在模板中使用以下变量：
          <div class="mono-sm">
            <code v-text="'{' + '{company_name}' + '}'"></code> - 公司名称<br>
            <code v-text="'{' + '{company_phone}' + '}'"></code> - 公司电话<br>
            <code v-text="'{' + '{company_fax}' + '}'"></code> - 公司传真<br>
            <code v-text="'{' + '{company_address}' + '}'"></code> - 公司地址
          </div>
        </el-alert>
      </el-card>
    </template>

    <!-- 打印模板对话框 -->
    <AppDialog
      v-model="templateDialogVisible"
      :title="currentTemplate.id ? '编辑打印模板' : '添加打印模板'"
      mode="form"
      wide
      :show-close="!savingTemplate"
      :close-on-click-modal="!savingTemplate"
      :close-on-press-escape="!savingTemplate"
    >
      <el-form
        ref="templateFormRef"
        :model="currentTemplate"
        :rules="templateRules"
        :disabled="savingTemplate"
        label-width="120px"
      >
        <el-form-item label="模板名称" prop="name">
          <el-input v-model="currentTemplate.name" placeholder="请输入模板名称" />
        </el-form-item>

        <el-form-item label="所属模块" prop="module">
          <el-select v-model="currentTemplate.module" placeholder="选择所属模块" class="w-full">
            <el-option
              v-for="item in moduleOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="模板类型" prop="template_type">
          <el-select v-model="currentTemplate.template_type" placeholder="选择模板类型" class="w-full">
            <el-option
              v-for="item in templateTypeOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="纸张大小" prop="paper_size">
              <PaperSizeSelect v-model="currentTemplate.paper_size" placeholder="选择纸张大小" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="打印方向" prop="orientation">
              <el-radio-group v-model="currentTemplate.orientation">
                <el-radio-button value="portrait">纵向</el-radio-button>
                <el-radio-button value="landscape">横向</el-radio-button>
              </el-radio-group>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="边距(mm)">
          <MarginInputs v-model="templateMargins" />
        </el-form-item>

        <el-form-item label="编辑模式">
          <el-radio-group v-model="editMode">
            <el-radio-button value="visual">可视化编辑</el-radio-button>
            <el-radio-button value="code">代码编辑</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <el-form-item label="模板内容" prop="content">
          <!-- 可视化编辑模式 -->
          <div v-if="editMode === 'visual'" class="visual-editor-container">
            <div class="editor-toolbar">
              <el-button-group>
                <el-button size="small" @click="insertVariable('company_name')">公司名称</el-button>
                <el-button size="small" @click="insertVariable('order_no')">订单号</el-button>
                <el-button v-if="currentTemplate.template_type === 'purchase_order'" size="small" @click="insertVariable('supplier_name')">承制厂商</el-button>
                <el-button v-else size="small" @click="insertVariable('customer_name')">客户名称</el-button>
                <el-button size="small" @click="insertVariable(currentTemplate.template_type === 'purchase_order' ? 'order_date' : 'date')">日期</el-button>
              </el-button-group>
              <el-button-group v-if="currentTemplate.template_type === 'purchase_order'">
                <el-button size="small" @click="insertVariable('supplier_code')">厂商编码</el-button>
                <el-button size="small" @click="insertVariable('sender_name')">发件人</el-button>
                <el-button size="small" @click="insertVariable('amount_upper')">金额大写</el-button>
              </el-button-group>
              <el-divider direction="vertical" />
              <el-button-group>
                <el-button size="small" @click="insertTable">插入表格</el-button>
                <el-button size="small" @click="insertHeader">插入标题</el-button>
                <el-button size="small" @click="insertFooter">插入页脚</el-button>
              </el-button-group>
            </div>

            <div class="visual-editor-content">
              <div class="editor-panel">
                <h4>编辑区域</h4>
                <div
                  ref="visualEditor"
                  class="visual-editor"
                  :contenteditable="!savingTemplate"
                  @input="onVisualEditorInput"
                  v-html="sanitizedVisualContent"
                ></div>
              </div>

              <div class="preview-panel">
                <h4>实时预览</h4>
                <div class="live-preview" v-html="sanitizedPreviewHtml"></div>
              </div>
            </div>
          </div>

          <!-- 代码编辑模式 -->
          <div v-else class="code-editor-container">
            <p v-if="currentTemplate.template_type === 'purchase_order'" class="template-tip">
              采购订单可用变量：使用分页明细时，每页提供 8 行，循环写法为
              <code v-text="'{{#each printPages}}…{{#each items}}…{{/each}}…{{/each}}'"></code>。
              单价、金额列分别使用 <code v-text="'{{tax_inclusive_unit_price}}'"></code>、<code v-text="'{{tax_inclusive_amount}}'"></code>；
              合计使用 <code v-text="'{{subtotal}} / {{tax_amount}} / {{total_amount}} / {{amount_upper}}'"></code>。
              技术成果要求使用 <code v-text="'{{technical_requirements}}'"></code>。
              审核签字使用 <code v-text="'{{approver_signature}}'"></code>（电子签名字体），姓名使用 <code v-text="'{{approver_name}}'"></code>，
              审核日期使用 <code v-text="'{{approval_date}}'"></code>；未审核时留空。
            </p>
            <div v-if="currentTemplate.template_type === 'sales_outbound'">
              <p class="template-tip">
                销售出库单模板 - 可用变量:
                <code v-text="'{{outbound_no}}'"></code>,
                <code v-text="'{{order_no}}'"></code>,
                <code v-text="'{{customer_name}}'"></code>,
                <code v-text="'{{delivery_date}}'"></code>,
                <code v-text="'{{#each items}}...{{/each}}'"></code> 等
              </p>
              <el-input
                v-model="currentTemplate.content"
                type="textarea"
                :rows="20"
                placeholder="输入HTML模板内容"
                class="mono-table template-content-input"
                @input="onCodeEditorInput"
              />
              <div class="template-buttons">
                <el-button class="mt-2" type="primary" @click="loadDefaultSalesOutboundTemplate">加载默认模板</el-button>
                <el-button class="mt-2" type="success" @click="previewCurrentTemplate">预览当前模板</el-button>
              </div>
            </div>
            <div v-else>
              <el-input
                v-model="currentTemplate.content"
                type="textarea"
                :rows="20"
                placeholder="输入HTML模板内容"
                class="mono-table template-content-input"
                @input="onCodeEditorInput"
              />
            </div>
          </div>
        </el-form-item>

        <el-form-item label="是否默认">
          <el-switch
            v-model="currentTemplate.is_default"
            :active-value="1"
            :inactive-value="0"
            active-text="是"
            inactive-text="否"
          />
        </el-form-item>

        <el-form-item label="状态">
          <el-switch
            v-model="currentTemplate.status"
            :active-value="1"
            :inactive-value="0"
            active-text="启用"
            inactive-text="禁用"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="savingTemplate" @click="templateDialogVisible = false">取消</el-button>
          <el-button @click="previewCurrentTemplate" :disabled="savingTemplate || !currentTemplate.content">预览当前模板</el-button>
          <el-button v-permission="currentTemplate.id ? 'system:print:update' : 'system:print:create'" type="primary" :loading="savingTemplate" @click="savePrintTemplate">保存</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 模板预览对话框 -->
    <AppDialog
      v-model="previewDialogVisible"
      title="模板预览"
      mode="preview"
      content-width="full"
    >
      <div class="preview-container">
        <iframe
          ref="previewIframe"
          sandbox="allow-same-origin allow-modals"
          :srcdoc="safePreviewContent"
          @load="onPreviewFrameLoaded"
          class="chart-box-500"
        ></iframe>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="previewDialogVisible = false">关闭</el-button>
        </span>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, reactive, onMounted, onBeforeUnmount, nextTick, computed, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Edit, View, Delete } from '@element-plus/icons-vue'
import { parsePaginatedData } from '@/utils/responseParser'
// 导入常量和工具函数
import {
  MODULE_OPTIONS,
  TEMPLATE_TYPE_OPTIONS,
  DEFAULT_TEMPLATE,
  VALIDATION_RULES,
  PAGINATION_CONFIG,
  PREVIEW_DATA
} from '../../constants/printConstants'

import { normalizePreviewTemplateSyntax, processTemplate } from '../../utils/helpers/templateUtils'

// 导入公共组件
import MarginInputs from '../../components/ui/print/MarginInputs.vue'
import PaperSizeSelect from '../../components/ui/print/PaperSizeSelect.vue'
import { sanitizeHtml, sanitizePrintHtml } from '@/utils/htmlSecurity'
import { applyPrintTypography } from '@/utils/typography'
import { autoFitPrintDocument } from '@/utils/printAutoFit'
import { useAuthStore } from '@/stores/auth'
import { getCssTokenValue } from '@/utils/designTokens'
import printService, { normalizeSystemSettings } from '@/services/printService'
import { systemApi } from '@/api/system'
const authStore = useAuthStore()
const canReadCompanySettings = computed(() =>
  authStore.hasPermission('system:settings:read') || authStore.hasPermission('system:settings:write')
)
const canWriteCompanySettings = computed(() => authStore.hasPermission('system:settings:write'))

const getPrintTokens = () => ({
  border: getCssTokenValue('border'),
  tableHeader: getCssTokenValue('page'),
  variableBg: getCssTokenValue('page'),
  variableBorder: getCssTokenValue('primary'),
  heading: getCssTokenValue('textPrimary'),
  muted: getCssTokenValue('textSecondary')
})

const ALLOWED_ORIENTATIONS = new Set(['portrait', 'landscape'])
const sanitizeMargin = (val, fallback = 10) => {
  if (val === null || val === undefined || val === '') return fallback
  const num = Number(val)
  return Number.isFinite(num) && num >= 0 ? num : fallback
}
const sanitizeOrientation = (val) => {
  const normalized = String(val || '').trim().toLowerCase()
  return ALLOWED_ORIENTATIONS.has(normalized) ? normalized : 'portrait'
}

const templateMargins = computed({
  get() {
    return {
      top: currentTemplate.margin_top,
      right: currentTemplate.margin_right,
      bottom: currentTemplate.margin_bottom,
      left: currentTemplate.margin_left
    }
  },
  set(value) {
    currentTemplate.margin_top = sanitizeMargin(value?.top, currentTemplate.margin_top ?? 10)
    currentTemplate.margin_right = sanitizeMargin(value?.right, currentTemplate.margin_right ?? 10)
    currentTemplate.margin_bottom = sanitizeMargin(value?.bottom, currentTemplate.margin_bottom ?? 10)
    currentTemplate.margin_left = sanitizeMargin(value?.left, currentTemplate.margin_left ?? 10)
  }
})

// 标签页
const activeTab = ref('templates')

// 公司信息
const companyInfo = reactive({
  company_name: '',
  company_phone: '',
  company_fax: '',
  company_address: ''
})
const savingCompanyInfo = ref(false)

// 打印模板相关
const printTemplates = ref([])
const loadingTemplates = ref(false)
const templatesTotal = ref(0)
const templateDialogVisible = ref(false)
const currentTemplate = reactive({ ...DEFAULT_TEMPLATE })
const savingTemplate = ref(false)
const deletingTemplate = ref(false)
let templateListVersion = 0
let disposed = false
const templateFormRef = ref(null)
const templateRules = VALIDATION_RULES.template
const templatesQuery = reactive({
  page: PAGINATION_CONFIG.defaultPage,
  limit: PAGINATION_CONFIG.defaultPageSize,
  name: '',
  module: '',
  template_type: '',
  status: ''
})

// 模板预览
const previewDialogVisible = ref(false)
const previewContent = ref('')
const previewIframe = ref(null)
const safePreviewContent = computed(() => sanitizePrintHtml(previewContent.value))

// 可视化编辑器
const editMode = ref('visual')
const visualContent = ref('')
const previewHtml = ref('')
const visualEditor = ref(null)
const preservedStyleWrapper = ref({ prefix: '', suffix: '' })

const hasRichTemplateMarkup = (html = '') => /<(?:style|html|head|body)\b|<!doctype/i.test(String(html))
const splitTemplateForVisual = (html = '') => {
  const raw = String(html || '')
  const styleBlocks = raw.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || []
  const bodyMatch = raw.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const bodyContent = (bodyMatch ? bodyMatch[1] : raw).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  if (!bodyMatch && styleBlocks.length === 0) {
    return { prefix: '', suffix: '', visualBody: raw }
  }
  if (bodyMatch) {
    const bodyIndex = raw.search(/<body\b[^>]*>/i)
    const openTagEnd = bodyIndex + bodyMatch[0].indexOf('>') + 1
    const closeTagIndex = raw.lastIndexOf(bodyMatch[1]) + bodyMatch[1].length
    return {
      prefix: raw.slice(0, openTagEnd),
      suffix: raw.slice(closeTagIndex),
      visualBody: bodyContent
    }
  }
  return {
    prefix: styleBlocks.join('\n'),
    suffix: '',
    visualBody: bodyContent
  }
}

watch(editMode, (mode) => {
  if (mode === 'visual' && templateDialogVisible.value) {
    const split = splitTemplateForVisual(currentTemplate.content || '')
    preservedStyleWrapper.value = { prefix: split.prefix, suffix: split.suffix }
    visualContent.value = split.visualBody
    if (split.prefix || split.suffix) {
      ElMessage.info('当前模板包含样式表或完整文档结构，已锁定样式区，建议在代码编辑模式修改完整排版')
    }
  }
})

// v-html 内容统一清洗后再渲染
const sanitizedVisualContent = computed(() => sanitizeHtml(visualContent.value))
const sanitizedPreviewHtml = computed(() => sanitizeHtml(previewHtml.value))

// 使用导入的常量
const moduleOptions = MODULE_OPTIONS
const templateTypeOptions = TEMPLATE_TYPE_OPTIONS

// 生命周期钩子
onMounted(() => {
  fetchPrintTemplates()
  if (canReadCompanySettings.value) {
    fetchCompanyInfo()
  }
  // 注意：不再自动创建默认模板，避免重复创建
  // 如需添加默认模板，请手动点击"新增模板"按钮
})

// 获取公司信息
const fetchCompanyInfo = async () => {
  try {
    const response = await systemApi.getSettings()
    const settings = normalizeSystemSettings(response)

    const companyNameSetting = settings.find(s => s.key === 'company_name' || s.setting_key === 'company_name')
    const companyPhoneSetting = settings.find(s => s.key === 'company_phone' || s.setting_key === 'company_phone')
    const companyFaxSetting = settings.find(s => s.key === 'company_fax' || s.setting_key === 'company_fax')
    const companyAddressSetting = settings.find(s => s.key === 'company_address' || s.setting_key === 'company_address')

    companyInfo.company_name = companyNameSetting?.value || companyNameSetting?.setting_value || ''
    companyInfo.company_phone = companyPhoneSetting?.value || companyPhoneSetting?.setting_value || ''
    companyInfo.company_fax = companyFaxSetting?.value || companyFaxSetting?.setting_value || ''
    companyInfo.company_address = companyAddressSetting?.value || companyAddressSetting?.setting_value || ''
  } catch (error) {
    console.error('获取公司信息失败:', error)
    ElMessage.error('获取公司信息失败')
  }
}

// 保存公司信息
const saveCompanyInfo = async () => {
  if (savingCompanyInfo.value || !canWriteCompanySettings.value) return
  try {
    savingCompanyInfo.value = true

    // 保存每个设置项
    const settingsToSave = [
      { key: 'company_name', value: companyInfo.company_name },
      { key: 'company_phone', value: companyInfo.company_phone },
      { key: 'company_fax', value: companyInfo.company_fax },
      { key: 'company_address', value: companyInfo.company_address }
    ]

    for (const setting of settingsToSave) {
      await systemApi.updateSettings(setting)
    }

    ElMessage.success('公司信息保存成功')
  } catch (error) {
    console.error('保存公司信息失败:', error)
    ElMessage.error('保存公司信息失败')
  } finally {
    savingCompanyInfo.value = false
  }
}

// 打印模板方法
const fetchPrintTemplates = async () => {
  const version = ++templateListVersion
  loadingTemplates.value = true
  try {
    const response = await printService.getPrintTemplates(templatesQuery)
    if (disposed || version !== templateListVersion) return false

    const parsed = parsePaginatedData(response, { enableLog: false })
    const templateData = parsed.list
    const total = parsed.total || templateData.length

    printTemplates.value = templateData.map(template => ({
      ...template,
      status: Number(template.status),
      isDefault: Number(template.isDefault)
    }))

    templatesTotal.value = total
    return true
  } catch (error) {
    if (disposed || version !== templateListVersion) return false
    console.error('获取打印模板失败:', error)
    ElMessage.error('获取打印模板失败')
    return false
  } finally {
    if (version === templateListVersion) loadingTemplates.value = false
  }
}

const handleTemplatesSearch = () => {
  templatesQuery.page = 1
  return fetchPrintTemplates()
}

const handleTemplatesSizeChange = (val) => {
  templatesQuery.limit = val
  return handleTemplatesSearch()
}

const handleTemplatesCurrentChange = (val) => {
  templatesQuery.page = val
  fetchPrintTemplates()
}

const resetTemplatesQuery = () => {
  templatesQuery.name = ''
  templatesQuery.module = ''
  templatesQuery.template_type = ''
  templatesQuery.status = ''
  return handleTemplatesSearch()
}

const openTemplateDialog = (row) => {
  if (disposed || savingTemplate.value || !authStore.hasPermission(row?.id ? 'system:print:update' : 'system:print:create')) return
  for (const key of Object.keys(currentTemplate)) delete currentTemplate[key]
  Object.assign(currentTemplate, DEFAULT_TEMPLATE)
  if (row) {
    // API 返回 camelCase；编辑模型使用 snake_case，统一在边界归一化。
    Object.assign(currentTemplate, {
      id: row.id,
      name: row.name,
      module: row.module,
      content: row.content,
      template_type: row.template_type ?? row.templateType ?? '',
      paper_size: row.paper_size ?? row.paperSize ?? 'A4',
      margin_top: sanitizeMargin(row.margin_top ?? row.marginTop, 10),
      margin_right: sanitizeMargin(row.margin_right ?? row.marginRight, 10),
      margin_bottom: sanitizeMargin(row.margin_bottom ?? row.marginBottom, 10),
      margin_left: sanitizeMargin(row.margin_left ?? row.marginLeft, 10),
      is_default: Number(row.isDefault ?? row.is_default ?? 0),
      status: Number(row.status ?? 1),
      orientation: sanitizeOrientation(row.orientation),
    })
  }

  // 包含 <style> 或完整 HTML 文档结构时默认使用代码模式，防止可视化清洗丢失样式
  const split = splitTemplateForVisual(currentTemplate.content || '')
  preservedStyleWrapper.value = { prefix: split.prefix, suffix: split.suffix }
  editMode.value = hasRichTemplateMarkup(currentTemplate.content) ? 'code' : 'visual'
  visualContent.value = split.visualBody
  updatePreview()

  templateDialogVisible.value = true
  nextTick(() => templateFormRef.value?.clearValidate())
}

const savePrintTemplate = async () => {
  if (disposed || savingTemplate.value || !templateDialogVisible.value || !templateFormRef.value || !authStore.hasPermission(currentTemplate.id ? 'system:print:update' : 'system:print:create')) return
  savingTemplate.value = true
  try {
    const valid = await templateFormRef.value.validate().catch(() => false)
    if (!valid || disposed) return
    const draft = {
      ...currentTemplate,
      margin_top: sanitizeMargin(currentTemplate.margin_top, 10),
      margin_right: sanitizeMargin(currentTemplate.margin_right, 10),
      margin_bottom: sanitizeMargin(currentTemplate.margin_bottom, 10),
      margin_left: sanitizeMargin(currentTemplate.margin_left, 10),
      orientation: sanitizeOrientation(currentTemplate.orientation),
    }
    if (draft.id) await printService.updatePrintTemplate(draft.id, draft)
    else await printService.createPrintTemplate(draft)
    if (disposed) return
    ElMessage.success(draft.id ? '更新打印模板成功' : '添加打印模板成功')
    templateDialogVisible.value = false
    if (!draft.id) templatesQuery.page = 1
    const refreshed = await fetchPrintTemplates()
    if (!refreshed && !disposed) ElMessage.warning('模板已保存，列表刷新失败，请刷新重试')
  } catch (error) {
    if (!disposed) ElMessage.error(getApiErrorMessage(error, '保存打印模板失败'))
  } finally {
    savingTemplate.value = false
  }
}

const deletePrintTemplate = async (id) => {
  if (disposed || deletingTemplate.value || !authStore.hasPermission('system:print:delete')) return
  deletingTemplate.value = true
  try {
    await ElMessageBox.confirm('确认删除此打印模板?', '提示', {
      confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning'
    })
    await printService.deletePrintTemplate(id)
    if (disposed) return
    ElMessage.success('删除成功')
    if (printTemplates.value.length === 1 && templatesQuery.page > 1) templatesQuery.page -= 1
    await fetchPrintTemplates()
  } catch (error) {
    if (!disposed && error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '删除打印模板失败'))
  } finally {
    deletingTemplate.value = false
  }
}

const previewTemplate = (template) => {
  try {
    const templateType = template.template_type ?? template.templateType
    // 与业务打印共用纸张、边距、字段归一和分页渲染。
    previewContent.value = printService.generatePrintContent({
      ...template,
      content: normalizePreviewTemplateSyntax(template.content)
    }, PREVIEW_DATA[templateType] || {})
    previewDialogVisible.value = true
  } catch (error) {
    console.error('生成模板预览失败:', error)
    ElMessage.error(getApiErrorMessage(error, '生成模板预览失败'))
  }
}

// Content is present when the iframe mounts; only measurement waits for load.
const onPreviewFrameLoaded = () => {
  if (previewIframe.value && previewContent.value) {
    try {
      const previewDocument = previewIframe.value.contentDocument
      applyPrintTypography(previewDocument)
      const fitPreviewText = () => {
        if (previewIframe.value?.contentDocument === previewDocument) {
          autoFitPrintDocument(previewDocument)
        }
      }
      // 预览 iframe 已经写入后再测量，避免 document.write 尚未完成布局。
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(fitPreviewText)
      } else {
        setTimeout(fitPreviewText, 0)
      }
      setTimeout(fitPreviewText, 120)
    } catch {
      ElMessage.error('预览内容渲染失败')
    }
  }
}

const previewCurrentTemplate = () => {
  // 使用当前正在编辑的模板进行预览
  previewTemplate(currentTemplate)
}

/** 从后端加载销售出库默认模板内容到编辑器 */
const loadDefaultSalesOutboundTemplate = async () => {
  try {
    const template = await printService.getDefaultTemplateData('sales', 'sales_outbound')
    const content = template.content || ''
    currentTemplate.module = currentTemplate.module || template.module || 'sales'
    currentTemplate.template_type = 'sales_outbound'
    if (!currentTemplate.name) {
      currentTemplate.name = template.name || '销售出库单默认模板'
    }
    currentTemplate.content = content
    const split = splitTemplateForVisual(content)
    preservedStyleWrapper.value = { prefix: split.prefix, suffix: split.suffix }
    visualContent.value = split.visualBody
    if (visualEditor.value) visualEditor.value.innerHTML = sanitizeHtml(split.visualBody)
    updatePreview()
    ElMessage.success('已加载默认销售出库模板')
  } catch (error) {
    console.error('加载默认销售出库模板失败:', error)
    ElMessage.error(getApiErrorMessage(error, '加载默认模板失败'))
  }
}

// 可视化编辑器方法
const onVisualEditorInput = () => {
  if (visualEditor.value) {
    const sanitizedBody = sanitizeHtml(visualEditor.value.innerHTML)
    const { prefix, suffix } = preservedStyleWrapper.value
    currentTemplate.content = prefix || suffix ? `${prefix}${sanitizedBody}${suffix}` : sanitizedBody
    updatePreview()
  }
}

const onCodeEditorInput = () => {
  updatePreview()
}

const updatePreview = () => {
  const previewData = PREVIEW_DATA[currentTemplate.template_type] || {
    company_name: '预览公司名称',
    title: '打印模板预览',
    document_no: 'DOC-20260511001',
    date: new Date().toLocaleDateString(),
    items: [
      { index: 1, name: '示例项目', quantity: '1.00', remark: '' }
    ]
  }

  previewHtml.value = processTemplate(currentTemplate.content || '', previewData)
}

const insertVariable = (variable) => {
  const variableText = `{{${variable}}}`
  const printTokens = getPrintTokens()
  if (editMode.value === 'visual' && visualEditor.value) {
    // 在可视化编辑器中插入变量
    const selection = window.getSelection()
    if (selection.rangeCount > 0) {
      const range = selection.getRangeAt(0)
      const span = document.createElement('span')
      span.className = 'template-variable'
      span.textContent = variableText
      span.style.backgroundColor = printTokens.variableBg
      span.style.padding = '2px 4px'
      span.style.borderRadius = '3px'
      span.style.border = `1px solid ${printTokens.variableBorder}`
      range.insertNode(span)
      range.collapse(false)
      onVisualEditorInput()
    }
  } else {
    // 在代码编辑器中插入变量
    currentTemplate.content += variableText
    updatePreview()
  }
}

const insertTable = () => {
  const printTokens = getPrintTokens()
  const tableHtml = `
<table style="width: 100%; border-collapse: collapse; margin: 10px 0;">
  <thead>
    <tr style="background-color: ${printTokens.tableHeader};">
      <th style="border: 1px solid ${printTokens.border}; padding: 8px;">项目</th>
      <th style="border: 1px solid ${printTokens.border}; padding: 8px;">数量</th>
      <th style="border: 1px solid ${printTokens.border}; padding: 8px;">单价</th>
      <th style="border: 1px solid ${printTokens.border}; padding: 8px;">金额</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="border: 1px solid ${printTokens.border}; padding: 8px;">{{item_name}}</td>
      <td style="border: 1px solid ${printTokens.border}; padding: 8px;">{{quantity}}</td>
      <td style="border: 1px solid ${printTokens.border}; padding: 8px;">{{price}}</td>
      <td style="border: 1px solid ${printTokens.border}; padding: 8px;">{{amount}}</td>
    </tr>
  </tbody>
</table>`

  insertContent(tableHtml)
}

const insertHeader = () => {
  const printTokens = getPrintTokens()
  const headerHtml = `
<div style="text-align: center; margin-bottom: 20px;">
  <h1 style="margin: 0; font-size: 24px; color: ${printTokens.heading};">{{company_name}}</h1>
  <h2 style="margin: 10px 0; font-size: 18px; color: ${printTokens.muted};">销售出库单</h2>
</div>`

  insertContent(headerHtml)
}

const insertFooter = () => {
  const printTokens = getPrintTokens()
  const footerHtml = `
<div style="margin-top: 30px; border-top: 1px solid ${printTokens.border}; padding-top: 10px;">
  <div style="display: flex; justify-content: space-between;">
    <div>制单人：_____________</div>
    <div>审核人：_____________</div>
    <div>日期：{{date}}</div>
  </div>
</div>`

  insertContent(footerHtml)
}

const insertContent = (html) => {
  if (editMode.value === 'visual' && visualEditor.value) {
    const fragment = document.createRange().createContextualFragment(sanitizeHtml(html))
    visualEditor.value.appendChild(fragment)
    onVisualEditorInput()
  } else {
    currentTemplate.content += html
    updatePreview()
  }
}

// 监听编辑模式切换
watch(editMode, (newMode) => {
  if (newMode === 'visual') {
    visualContent.value = currentTemplate.content || ''
    updatePreview()
  }
})

watch(() => currentTemplate.template_type, updatePreview)
onBeforeUnmount(() => { disposed = true; templateListVersion += 1 })
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:print:delete', execute: row => printService.deletePrintTemplate(row.id) }
]
</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0 0 5px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.search-form {
  display: flex;
  flex-wrap: wrap;
}

/* 标签切换头部样式 */
.tab-switch-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.preview-container {
  background: var(--color-bg-hover);
  padding: 10px;
  border-radius: var(--radius-sm);
}

/* 确保表格样式正常 */
:deep(.el-table) {
  font-family: var(--font-ui);
  font-weight: normal;
  font-size: 14px;
}

:deep(.el-table th) {
  font-weight: 500;
  font-size: 14px;
}

:deep(.el-table td) {
  font-weight: normal;
  font-size: 14px;
}

/* 确保按钮样式正常 */
:deep(.el-button) {
  font-weight: normal;
  font-size: 14px;
}

/* 确保表单样式正常 */
:deep(.el-form-item__label) {
  font-weight: normal;
  font-size: 14px;
}

:deep(.el-input__inner) {
  font-weight: normal;
  font-size: 14px;
}

:deep(.el-select .el-input__inner) {
  font-weight: normal;
  font-size: 14px;
}

/* 可视化编辑器样式 */
.visual-editor-container {
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.editor-toolbar {
  background: var(--color-bg-hover);
  padding: 10px;
  border-bottom: 1px solid var(--color-border-base);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.visual-editor-content {
  display: flex;
  height: 500px;
}

.editor-panel {
  flex: 1;
  border-right: 1px solid var(--color-border-base);
  display: flex;
  flex-direction: column;
}

.editor-panel h4 {
  margin: 0;
  padding: 10px;
  background: var(--color-bg-light);
  border-bottom: 1px solid var(--color-border-base);
  font-size: 14px;
  font-weight: 500;
}

.visual-editor {
  flex: 1;
  padding: 15px;
  border: none;
  outline: none;
  font-family: var(--font-ui);
  font-size: 14px;
  line-height: 1.6;
  overflow-y: auto;
  background: var(--color-bg-base);
}

.visual-editor:focus {
  background: var(--color-bg-light);
}

.preview-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.preview-panel h4 {
  margin: 0;
  padding: 10px;
  background: var(--color-bg-light);
  border-bottom: 1px solid var(--color-border-base);
  font-size: 14px;
  font-weight: 500;
}

.live-preview {
  flex: 1;
  padding: 15px;
  overflow-y: auto;
  background: var(--color-bg-base);
  font-family: var(--font-ui);
  font-size: 14px;
  line-height: 1.6;
}

.template-variable {
  background-color: var(--ds-blue-bg) !important;
  padding: 2px 4px !important;
  border-radius: 3px !important;
  border: 1px solid var(--ds-blue-strong) !important;
  font-family: var(--font-ui) !important;
  font-size: 12px !important;
}

.code-editor-container {
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-sm);
  padding: 15px;
}

.template-tip {
  background: var(--ds-blue-bg);
  border: 1px solid var(--ds-blue-strong);
  border-radius: var(--radius-sm);
  padding: 10px;
  margin-bottom: 10px;
  font-size: 13px;
  color: var(--ds-blue);
}

.template-buttons {
  margin-top: 10px;
  display: flex;
  gap: 10px;
}

/* 预览对话框中的表格样式 */
.live-preview table {
  border-collapse: collapse;
  width: 100%;
  margin: 10px 0;
}

.live-preview th,
.live-preview td {
  border: 1px solid var(--color-border-base);
  padding: 8px;
  text-align: left;
}

.live-preview th {
  background-color: var(--color-bg-hover);
  font-weight: 500;
}
</style>
