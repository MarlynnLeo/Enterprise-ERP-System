<!--
/**
 * ProcessInspectionRulesDialog.vue
 * @description 过程检验规则配置弹窗
 */
-->
<template>
  <AppDialog
    v-model="dialogVisible"
    title="过程检验规则配置"
    mode="form"
    wide
    :loading="initialLoading || loading"
  >
    <div class="mb-md">
      <el-button v-permission="'quality:settings:create'" type="primary" @click="openAddRule"><el-icon><Plus /></el-icon>添加规则</el-button>
      <el-alert type="info" :closable="false" class="mt-10">
        <template #title>
          <span>默认规则：每 <b>{{ DEFAULT_INTERVAL }}分钟</b> 检验一次，抽检比例 <b>{{ DEFAULT_SAMPLE_RATE }}%</b>，巡检打卡间隔 <b>{{ DEFAULT_PUNCH_INTERVAL }}分钟</b>。可针对特定工序/产品配置个性化规则。</span>
        </template>
      </el-alert>
    </div>

    <el-table :data="rulesList" border :aria-busy="loading">
      <el-table-column prop="processName" label="工序名称" min-width="120">
        <template #default="{ row }">{{ row.processName || '全部工序' }}</template>
      </el-table-column>
      <el-table-column prop="productName" label="产品名称" min-width="150">
        <template #default="{ row }">{{ row.productName || '全部产品' }}</template>
      </el-table-column>
      <el-table-column prop="inspectionInterval" label="检验间隔(分钟)" width="130" />
      <el-table-column prop="punchInterval" label="打卡间隔(分钟)" width="130">
        <template #default="{ row }">{{ row.punchInterval || DEFAULT_PUNCH_INTERVAL }}</template>
      </el-table-column>
      <el-table-column prop="sampleRate" label="抽检比例(%)" width="110" />
      <el-table-column prop="templateName" label="检验模板" min-width="120">
        <template #default="{ row }">{{ row.templateName || '-' }}</template>
      </el-table-column>
      <el-table-column prop="isEnabled" label="启用状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.isEnabled ? 'success' : 'info'" size="small">{{ row.isEnabled ? '启用' : '禁用' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" min-width="150" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
        <template #default="{ row }">
          <el-button size="small" @click="handleEdit(row)"
            v-permission="'quality:settings:update'">编辑</el-button>
          <el-button size="small" type="danger" @click="handleDelete(row)"
            v-permission="'quality:settings:delete'">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <template #footer>
      <el-button @click="dialogVisible = false">关闭</el-button>
    </template>
  </AppDialog>

  <!-- 添加/编辑规则（并列 AppDialog） -->
  <AppDialog
    v-model="showAddRule"
    :title="editingRule ? '编辑规则' : '添加规则'"
    mode="form"
    width="500px"
  >
    <el-form ref="ruleFormRef" :model="ruleForm" :rules="ruleFormRules" label-width="100px">
      <el-form-item label="工序" prop="processId">
        <el-select v-model="ruleForm.processId" placeholder="全部工序" filterable clearable class="w-full">
          <el-option v-for="p in processOptions" :key="p.id" :label="p.name" :value="p.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="产品">
        <el-select
          v-model="ruleForm.productId"
          placeholder="搜索/选择产品"
          filterable
          remote
          :remote-method="debouncedSearchProducts"
          :loading="loadingProducts"
          clearable
          class="w-full"
        >
          <el-option v-for="p in productOptions" :key="p.id" :label="`${p.code || '无编码'} - ${p.name || '未命名'}`" :value="p.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="检验间隔" prop="inspectionInterval">
        <el-input-number v-model="ruleForm.inspectionInterval" :min="5" :max="480" />
        <span class="ml-sm text-muted">分钟</span>
      </el-form-item>
      <el-form-item label="抽检比例" prop="sampleRate">
        <el-input-number v-model="ruleForm.sampleRate" :min="1" :max="100" />
        <span class="ml-sm text-muted">%</span>
      </el-form-item>
      <el-form-item label="打卡间隔" prop="punchInterval">
        <el-input-number v-model="ruleForm.punchInterval" :min="1" :max="60" />
        <span class="ml-sm text-muted">分钟 (防止重复打卡)</span>
      </el-form-item>
      <el-form-item label="检验模板">
        <el-select v-model="ruleForm.templateId" placeholder="选择检验模板" clearable class="w-full">
          <el-option v-for="t in templateOptions" :key="t.id" :label="t.templateName || t.name" :value="t.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="启用状态">
        <el-switch v-model="ruleForm.isEnabled" />
      </el-form-item>
      <el-form-item label="备注">
        <el-input v-model="ruleForm.note" type="textarea" placeholder="请输入备注" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="showAddRule = false">取消</el-button>
      <el-button v-permission="editingRule ? 'quality:settings:update' : 'quality:settings:create'" type="primary" :loading="submitting" @click="handleSaveRule">保存</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { qualityApi } from '@/api/quality'
import { materialApi } from '@/api/material'
import { searchMaterials, mapMaterialData, SEARCH_CONFIG } from '@/utils/searchConfig'
import { loadProductionProcessOptions, loadQualityTemplateOptions } from '@/utils/optionLoaders'

const props = defineProps({ visible: Boolean })
const emit = defineEmits(['update:visible'])

const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

// 默认配置
const DEFAULT_INTERVAL = 30
const DEFAULT_SAMPLE_RATE = 10
const DEFAULT_PUNCH_INTERVAL = 10

const loading = ref(false)
const initialLoading = ref(false)
let loadSession = 0
const submitting = ref(false)
const loadingProducts = ref(false)
let searchTimeout = null
let currentSearchId = 0
const rulesList = ref([])
const processOptions = ref([])
const productOptions = ref([])
const templateOptions = ref([])
const showAddRule = ref(false)
const editingRule = ref(null)
const ruleFormRef = ref(null)

// 默认表单值
const getDefaultRuleForm = () => ({
  processId: null,
  productId: null,
  inspectionInterval: DEFAULT_INTERVAL,
  sampleRate: DEFAULT_SAMPLE_RATE,
  punchInterval: DEFAULT_PUNCH_INTERVAL,
  templateId: null,
  isEnabled: true,
  note: ''
})

const ruleForm = ref(getDefaultRuleForm())
const openAddRule = () => {
  editingRule.value = null
  ruleForm.value = getDefaultRuleForm()
  showAddRule.value = true
}
const ruleFormRules = {
  processId: [{ required: true, message: '请选择工序', trigger: 'change' }],
  inspectionInterval: [{ required: true, message: '请输入检验间隔', trigger: 'blur' }],
  sampleRate: [{ required: true, message: '请输入抽检比例', trigger: 'blur' }]
}

const fetchRules = async () => {
  const session = loadSession
  loading.value = true
  try {
    const res = await qualityApi.getProcessInspectionRules()
    if (session !== loadSession || !props.visible) return
    rulesList.value = res.data || res || []
  } catch (error) {
    if (session !== loadSession || !props.visible) return
    console.error('获取过程检验规则失败:', error)
  } finally {
    if (session === loadSession) loading.value = false
  }
}

const fetchProcesses = async () => {
  const session = loadSession
  try {
    const processes = await loadProductionProcessOptions({ pageSize: 200 })
    if (session !== loadSession || !props.visible) return
    processOptions.value = processes.map(process => ({
      ...process,
      name: process.name || process.taskCode || ''
    }))
  } catch (error) {
    console.error('获取工序列表失败:', error)
  }
}

const fetchProducts = async () => {
  const searchId = ++currentSearchId
  loadingProducts.value = true
  try {
    const res = await searchMaterials(materialApi, '', { type: 'product', pageSize: 50 })
    if (searchId === currentSearchId && props.visible) productOptions.value = mapMaterialData(res)
  } catch (error) {
    if (searchId === currentSearchId && props.visible) ElMessage.error(getApiErrorMessage(error, '获取产品列表失败'))
  } finally {
    if (searchId === currentSearchId) loadingProducts.value = false
  }
}

const debouncedSearchProducts = (query) => {
  if (searchTimeout) {
    clearTimeout(searchTimeout)
  }

  const searchId = ++currentSearchId

  searchTimeout = setTimeout(async () => {
    loadingProducts.value = true
    try {
      const res = await searchMaterials(materialApi, query, {
        type: 'product',
        pageSize: 50
      })
      if (searchId === currentSearchId) {
        productOptions.value = mapMaterialData(res)
      }
    } catch (error) {
      console.error('获取产品列表失败:', error)
      if (searchId === currentSearchId) {
        productOptions.value = []
      }
    } finally {
      if (searchId === currentSearchId) {
        loadingProducts.value = false
      }
    }
  }, SEARCH_CONFIG.SEARCH_DEBOUNCE_DELAY)
}

const fetchTemplates = async () => {
  const session = loadSession
  try {
    const templates = await loadQualityTemplateOptions({ inspection_type: 'process', pageSize: 200 })
    if (session === loadSession && props.visible) templateOptions.value = templates
  } catch (error) {
    console.error('获取模板列表失败:', error)
  }
}

const handleEdit = (row) => {
  editingRule.value = row
  if (row.productId && !productOptions.value.some(p => Number(p.id) === Number(row.productId))) {
    productOptions.value = [
      { id: row.productId, code: row.productCode || '', name: row.productName || `产品 #${row.productId}` },
      ...productOptions.value
    ]
  }
  ruleForm.value = {
    processId: row.processId ?? null,
    productId: row.productId ?? null,
    inspectionInterval: row.inspectionInterval ?? DEFAULT_INTERVAL,
    sampleRate: row.sampleRate ?? DEFAULT_SAMPLE_RATE,
    punchInterval: row.punchInterval ?? DEFAULT_PUNCH_INTERVAL,
    templateId: row.templateId ?? null,
    isEnabled: row.isEnabled !== undefined ? Boolean(row.isEnabled) : true,
    note: row.note ?? ''
  }
  showAddRule.value = true
}

const handleDelete = async (row) => {
  await ElMessageBox.confirm('确定删除该过程检验规则？', '提示', { type: 'warning' })
  try {
    await qualityApi.deleteProcessInspectionRule(row.id)
    ElMessage.success('删除成功')
    fetchRules()
  } catch {
    ElMessage.error('删除失败')
  }
}

const handleSaveRule = async () => {
  const valid = await ruleFormRef.value?.validate().catch(() => false)
  if (!valid) return
  submitting.value = true
  try {
    if (editingRule.value) {
      await qualityApi.updateProcessInspectionRule(editingRule.value.id, ruleForm.value)
    } else {
      await qualityApi.createProcessInspectionRule(ruleForm.value)
    }
    ElMessage.success('保存成功')
    showAddRule.value = false
    fetchRules()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存失败'))
  } finally {
    submitting.value = false
  }
}

watch(() => props.visible, async visible => {
  const session = ++loadSession
  currentSearchId += 1
  clearTimeout(searchTimeout)
  showAddRule.value = false
  if (!visible) { initialLoading.value = false; loading.value = false; loadingProducts.value = false; return }
  initialLoading.value = true
  await Promise.all([fetchRules(), fetchProcesses(), fetchProducts(), fetchTemplates()])
  if (session === loadSession) initialLoading.value = false
}, { immediate: true })
onBeforeUnmount(() => { loadSession += 1; currentSearchId += 1; clearTimeout(searchTimeout) })
</script>
