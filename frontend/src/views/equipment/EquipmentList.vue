<!--
/**
 * EquipmentList.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page equipment-list-container">
    <!-- 页面标题 -->
    <PageHeader title="设备台账" subtitle="管理设备信息与维护">
      <template #actions>
<el-button type="success" :icon="Download" @click="downloadTemplate">下载模板</el-button>
          <el-button type="warning" :icon="Upload" @click="showImportDialog" v-permission="'production:equipment:create'">批量导入</el-button>
          <el-button type="primary" :icon="Plus" @click="openDialog(false)" v-permission="'production:equipment:create'">添加设备</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchEquipment"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="searchForm.keyword" placeholder="设备编号或名称" clearable />
        </el-form-item>
        <el-form-item label="设备名称">
          <el-input  v-model="searchForm.name" placeholder="请输入设备名称" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="设备编号">
          <el-input  v-model="searchForm.code" placeholder="请输入设备编号" clearable ></el-input>
        </el-form-item>
        <el-form-item label="设备状态">
          <el-select  v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option label="正常" value="normal"></el-option>
            <el-option label="闲置" value="idle"></el-option>
            <el-option label="离线" value="offline"></el-option>
            <el-option label="维护中" value="maintenance"></el-option>
            <el-option label="维修中" value="repair"></el-option>
            <el-option label="已报废" value="scrapped"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.total }}</div>
        <div class="stat-label">设备总数</div>
      </el-card>
      <el-card class="stat-card normal" shadow="hover">
        <div class="stat-value">{{ stats.normal }}</div>
        <div class="stat-label">正常</div>
      </el-card>
      <el-card class="stat-card maintenance" shadow="hover">
        <div class="stat-value">{{ stats.maintenance }}</div>
        <div class="stat-label">维护中</div>
      </el-card>
      <el-card class="stat-card repair" shadow="hover">
        <div class="stat-value">{{ stats.repair }}</div>
        <div class="stat-label">维修中</div>
      </el-card>
      <el-card class="stat-card scrapped" shadow="hover">
        <div class="stat-value">{{ stats.scrapped }}</div>
        <div class="stat-label">已报废</div>
      </el-card>
    </div>

    <!-- 表格区域 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="detailTableRef" title="设备台账" :loading="loading" :batch-actions="batchActions" :batch-loading="importing || mutationBusy" :batch-refresh="refreshBatchData"
        v-loading="loading"
        :data="tableData"
        border
        class="table-row-click w-full mt-md"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewEquipment(row))">
        <template #empty>
          <EmptyState description="暂无设备数据" />
        </template>
        <el-table-column prop="code" label="设备编号" width="120"></el-table-column>
        <el-table-column prop="name" label="设备名称" width="230"></el-table-column>
        <el-table-column prop="model" label="型号" width="120"></el-table-column>
        <el-table-column prop="manufacturer" label="制造商" width="220"></el-table-column>
        <el-table-column prop="location" label="位置" width="120"></el-table-column>
        <el-table-column prop="responsiblePerson" label="责任人" width="100"></el-table-column>
        <el-table-column prop="status" label="状态" width="90">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">
              {{ getStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="purchaseDate" label="购买日期" width="110">
          <template #default="scope">
            {{ formatDate(scope.row.purchaseDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="inspectionDate" label="检验日期" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.inspectionDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="nextInspectionDate" label="下次检验日期" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.nextInspectionDate) }}
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">

              <el-button
                size="small"
                @click="openDialog(true, scope.row)"
                v-permission="'production:equipment:update'">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm
                :title="`确定要删除设备 '${scope.row.name}' 吗？`"
                @confirm="deleteEquipment(scope.row)"
                confirm-button-type="danger"
                v-if="canDelete"
              >
                <template #reference>
                  <el-button
                    size="small"
                    type="danger"
                    v-permission="'production:equipment:delete'">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(total, 0)"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 添加/编辑设备对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      mode="form"
      width="650px"
    >
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-width="100px"
        :inline="false"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="设备编号" prop="code">
              <el-input v-model="form.code" :disabled="isEdit" placeholder="请输入设备编号"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="设备名称" prop="name">
              <el-input v-model="form.name" placeholder="请输入设备名称"></el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="型号" prop="model">
              <el-input v-model="form.model" placeholder="请输入设备型号"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="制造商" prop="manufacturer">
              <el-input v-model="form.manufacturer" placeholder="请输入制造商"></el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="购买日期" prop="purchaseDate">
              <el-date-picker
                v-model="form.purchaseDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="选择购买日期"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="检验日期" prop="inspectionDate">
              <el-date-picker
                v-model="form.inspectionDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="选择检验日期"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="下次检验日期" prop="nextInspectionDate">
              <el-date-picker
                v-model="form.nextInspectionDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="选择下次检验日期"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
          <el-col :span="12">

          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="设备位置" prop="location">
              <el-input v-model="form.location" placeholder="请输入设备位置"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">

          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="责任人" prop="responsiblePerson">
              <el-input v-model="form.responsiblePerson" placeholder="请输入责任人"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="设备状态" prop="status">
              <el-select v-model="form.status" placeholder="请选择设备状态" class="w-full">
                <el-option label="正常" value="normal"></el-option>
                <el-option label="闲置" value="idle"></el-option>
                <el-option label="离线" value="offline"></el-option>
                <el-option label="维护中" value="maintenance"></el-option>
                <el-option label="维修中" value="repair"></el-option>
                <el-option label="已报废" value="scrapped"></el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="设备规格" prop="specs">
          <el-input v-model="form.specs" type="textarea" :rows="3" placeholder="请输入设备规格"></el-input>
        </el-form-item>

        <el-form-item label="备注" prop="description">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="请输入备注"></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button type="primary" @click="submitForm">确定</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 查看设备详情对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="设备详情"
      mode="view"
      content-width="wide"
      :loading="detailLoading"
      :detail-navigation="detailNavigation"
      :detail-source="detailTableRef"
      :detail-record="currentEquipment.id != null ? currentEquipment : null"
      :detail-loading="detailLoading"
      @closed="!viewDialogVisible && (currentEquipment = {})"
    >
      <el-descriptions :column="2" border>
        <el-descriptions-item label="设备编号">{{ currentEquipment.code }}</el-descriptions-item>
        <el-descriptions-item label="设备名称">{{ currentEquipment.name }}</el-descriptions-item>
        <el-descriptions-item label="型号">{{ currentEquipment.model }}</el-descriptions-item>
        <el-descriptions-item label="制造商">{{ currentEquipment.manufacturer }}</el-descriptions-item>
        <el-descriptions-item label="购买日期">{{ formatDate(currentEquipment.purchaseDate) }}</el-descriptions-item>
        <el-descriptions-item label="检验日期">{{ formatDate(currentEquipment.inspectionDate) }}</el-descriptions-item>
        <el-descriptions-item label="下次检验日期">{{ formatDate(currentEquipment.nextInspectionDate) }}</el-descriptions-item>
        <el-descriptions-item label="设备位置">{{ currentEquipment.location }}</el-descriptions-item>
        <el-descriptions-item label="责任人">{{ currentEquipment.responsiblePerson }}</el-descriptions-item>
        <el-descriptions-item label="设备状态">
          <el-tag :type="getStatusType(currentEquipment.status)">
            {{ getStatusText(currentEquipment.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="设备规格" :span="2">{{ currentEquipment.specs }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ currentEquipment.description }}</el-descriptions-item>
      </el-descriptions>

      <el-tabs v-model="activeTab" class="detail-tabs">
        <el-tab-pane label="维护记录" name="maintenance">
          <EmptyState v-if="!currentEquipment.maintenanceRecords || currentEquipment.maintenanceRecords.length === 0" description="暂无维护记录" />
          <el-table v-else :data="currentEquipment.maintenanceRecords" border class="w-full">
            <el-table-column prop="maintenanceDate" label="维护日期" width="120"></el-table-column>
            <el-table-column prop="maintenanceType" label="维护类型" width="120"></el-table-column>
            <el-table-column prop="maintenancePerson" label="维护人员" width="100"></el-table-column>
            <el-table-column prop="description" label="维护内容"></el-table-column>
            <el-table-column prop="nextMaintenanceDate" label="下次维护日期" width="120"></el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="故障记录" name="failure">
          <EmptyState v-if="!currentEquipment.failureRecords || currentEquipment.failureRecords.length === 0" description="暂无故障记录" />
          <el-table v-else :data="currentEquipment.failureRecords" border class="w-full">
            <el-table-column prop="failureDate" label="故障日期" width="120"></el-table-column>
            <el-table-column prop="failureType" label="故障类型" width="120"></el-table-column>
            <el-table-column prop="reportedBy" label="报告人" width="100"></el-table-column>
            <el-table-column prop="description" label="故障描述"></el-table-column>
            <el-table-column prop="resolution" label="修复结果" width="120"></el-table-column>
          </el-table>
        </el-tab-pane>
        <el-tab-pane label="检查记录" name="inspection">
          <EmptyState v-if="!currentEquipment.inspectionRecords || currentEquipment.inspectionRecords.length === 0" description="暂无检查记录" />
          <el-table v-else :data="currentEquipment.inspectionRecords" border class="w-full">
            <el-table-column prop="inspectionDate" label="检查日期" width="120"></el-table-column>
            <el-table-column prop="inspector" label="检查人员" width="100"></el-table-column>
            <el-table-column prop="inspectionType" label="检查类型" width="120"></el-table-column>
            <el-table-column prop="result" label="检查结果" width="100"></el-table-column>
            <el-table-column prop="nextInspectionDate" label="下次检查日期" width="120"></el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </AppDialog>

    <!-- 批量导入对话框 -->
    <AppDialog
      v-model="importDialogVisible"
      title="批量导入设备"
      mode="form"
      width="600px"
    >
      <div class="import-content">
        <el-alert
          title="导入说明"
          type="info"
          :closable="false"
          show-icon
        >
          <template #default>
            <div>
              <p>1. 请先下载模板文件，按照模板格式填写设备信息</p>
              <p>2. 支持Excel文件格式（.xlsx, .xls）</p>
              <p>3. 设备编号不能重复，如有重复将跳过该行</p>
              <p>4. 必填字段：设备编号、设备名称、设备状态</p>
            </div>
          </template>
        </el-alert>

        <div class="upload-section">
          <el-upload
            ref="uploadRef"
            class="import-upload"
            drag
            :auto-upload="false"
            :on-change="handleFileChange"
            :file-list="fileList"
            accept=".xlsx,.xls"
            :limit="1"
            :on-exceed="handleExceed"
          >
            <el-icon class="el-icon--upload"><Upload /></el-icon>
            <div class="el-upload__text">
              将文件拖到此处，或<em>点击上传</em>
            </div>
            <template #tip>
              <div class="el-upload__tip">
                只能上传xlsx/xls文件，且不超过10MB
              </div>
            </template>
          </el-upload>
        </div>

        <div v-if="importPreview.length > 0" class="preview-section">
          <h4>数据预览（前5条）</h4>
          <el-table :data="importPreview.slice(0, 5)" border class="w-full" max-height="300">
            <el-table-column prop="code" label="设备编号" width="120"></el-table-column>
            <el-table-column prop="name" label="设备名称" width="150"></el-table-column>
            <el-table-column prop="model" label="型号" width="100"></el-table-column>
            <el-table-column prop="manufacturer" label="制造商" width="120"></el-table-column>
            <el-table-column prop="location" label="位置" width="100"></el-table-column>
            <el-table-column prop="status" label="状态" width="80">
              <template #default="scope">
                <el-tag :type="getStatusType(scope.row.status)" size="small">
                  {{ getStatusText(scope.row.status) }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>
          <p class="preview-info">共 {{ importPreview.length }} 条数据</p>
        </div>

        <div v-if="importResult.total > 0" class="result-section">
          <el-alert
            :title="`导入完成：成功 ${importResult.success} 条，失败 ${importResult.failed} 条`"
            :type="importResult.failed > 0 ? 'warning' : 'success'"
            :closable="false"
            show-icon
          >
            <template #default>
              <div v-if="importResult.errors.length > 0">
                <p>失败原因：</p>
                <ul>
                  <li v-for="(error, index) in importResult.errors.slice(0, 5)" :key="index">
                    {{ getApiErrorMessage(error, '导入失败') }}
                  </li>
                  <li v-if="importResult.errors.length > 5">
                    ...还有 {{ importResult.errors.length - 5 }} 条错误
                  </li>
                </ul>
              </div>
            </template>
          </el-alert>
        </div>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="closeImportDialog">取消</el-button>
          <el-button type="primary" @click="downloadTemplate">下载模板</el-button>
          <el-button
            type="success"
            @click="executeImport"
            :loading="importing"
            :disabled="importPreview.length === 0"
          >
            {{ importing ? '导入中...' : '开始导入' }}
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useAiBusinessHandoff } from '@/utils/aiBusinessHandoff'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatLocalDate } from '@/utils/format';
import { formatDate } from '@/utils/helpers/dateUtils'
import { ref, reactive, onMounted, onDeactivated, onBeforeUnmount, computed, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { equipmentApi } from '@/api'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { Plus, Download, Upload, Edit, Delete } from '@element-plus/icons-vue'
import { useAuthStore } from '@/stores/auth'
import { loadExcelJS } from '@/utils/lazyVendors'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
// 权限store
const authStore = useAuthStore()

// 权限计算属性（修复：之前未定义导致运行时 TypeError）
const canDelete = computed(() => authStore.hasPermission('production:equipment:delete'));

// 数据加载状态
const loading = ref(false)
const equipmentListRequests = usePageRequestScope({
  onLeave: () => { loading.value = false },
  onResume: () => {
    fetchEquipmentList()
    fetchEquipmentStats()
  }
})
const mutationBusy = ref(false)

// 表格数据
const tableData = ref([])
const total = ref(0)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(10))

// 统计数据
const stats = reactive({
  total: 0,
  normal: 0,
  maintenance: 0,
  repair: 0,
  scrapped: 0
})

// 搜索表单
const searchForm = reactive({
  keyword: '',
  code: '',
  name: '',
  status: ''
})
useAiBusinessHandoff((query, reload) => {
  searchForm.keyword = query.keyword
  searchForm.code = ''
  searchForm.name = ''
  searchForm.status = query.status
  currentPage.value = query.page
  if (query.pageSize) pageSize.value = query.pageSize
  if (reload) void fetchEquipmentList()
})

// 新增/编辑表单
const formRef = ref(null)
const form = reactive({
  id: '',
  code: '',
  name: '',
  model: '',
  manufacturer: '',
  purchaseDate: '',
  inspectionDate: '',
  nextInspectionDate: '',
  location: '',
  status: 'normal',
  responsiblePerson: '',
  specs: '',
  description: ''
})

// 表单校验规则
const rules = {
  code: [{ required: true, message: '请输入设备编号', trigger: 'blur' }],
  name: [{ required: true, message: '请输入设备名称', trigger: 'blur' }],
  status: [{ required: true, message: '请选择设备状态', trigger: 'change' }]
}

// 对话框控制
const dialogVisible = ref(false)
const dialogTitle = ref('新增设备')
const isEdit = ref(false)

// 查看设备详情相关
const viewDialogVisible = ref(false)
const currentEquipment = ref({})
const activeTab = ref('maintenance')
const detailTableRef = ref(null)
const detailLoading = ref(false)
let detailRequest = 0
let detailReady = false
const { previousItem: previousEquipment, nextItem: nextEquipment, hasPrevious, hasNext, setCurrentItem } = useListDetailNavigation(tableData)
const detailBusy = computed(() => loading.value || detailLoading.value || dialogVisible.value)
const detailNavigation = computed(() => ({
  hasPrevious: hasPrevious.value, hasNext: hasNext.value, loading: detailBusy.value,
  previous: () => { if (!detailBusy.value && previousEquipment.value) viewEquipment(previousEquipment.value) },
  next: () => { if (!detailBusy.value && nextEquipment.value) viewEquipment(nextEquipment.value) }
}))
const invalidateDetail = () => { detailRequest += 1; detailLoading.value = false; detailReady = false }
watch(viewDialogVisible, visible => { if (!visible) invalidateDetail() }, { flush: 'sync' })
onDeactivated(() => { viewDialogVisible.value = false; invalidateDetail() })
onBeforeUnmount(invalidateDetail)

// 批量导入相关
const importDialogVisible = ref(false)
const uploadRef = ref(null)
const fileList = ref([])
const importPreview = ref([])
const importing = ref(false)
const importResult = reactive({
  total: 0,
  success: 0,
  failed: 0,
  errors: []
})

// 初始化
onMounted(() => {
  fetchEquipmentList()
  fetchEquipmentStats()
})

// 获取设备列表
const fetchEquipmentList = async () => {
  const isCurrent = equipmentListRequests.start('list')
  if (!isCurrent()) return
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      ...searchForm
    }
    const res = await equipmentApi.getEquipmentList(params)
    if (!isCurrent()) return
    // axios 拦截器已解包，res.data 就是业务数据
    const data = res.data || res
    tableData.value = data.list || data.data?.list || []
    total.value = data.total || data.data?.total || 0
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取设备列表失败', error)
    ElMessage.error('获取设备列表失败')
  } finally {
    if (isCurrent()) loading.value = false
  }
}

// 获取设备统计信息
const fetchEquipmentStats = async () => {
  try {
    const res = await equipmentApi.getEquipmentStats()
    // axios 拦截器已解包，res.data 就是业务数据
    const data = res.data || res
    Object.assign(stats, data)
  } catch (error) {
    console.error('获取设备统计信息失败', error)
  }
}

// 重置搜索条件
const resetSearch = () => {
  Object.keys(searchForm).forEach(key => {
    searchForm[key] = ''
  })
  currentPage.value = 1
  fetchEquipmentList()
}
const searchEquipment = () => { currentPage.value = 1; return fetchEquipmentList() }

// 打开添加/编辑对话框
const openDialog = (edit, row) => {
  viewDialogVisible.value = false
  isEdit.value = edit
  dialogTitle.value = edit ? '编辑设备' : '新增设备'

  if (edit && row) {
    Object.keys(form).forEach(key => {
      form[key] = row[key] !== undefined ? row[key] : ''
    })
  } else {
    Object.keys(form).forEach(key => {
      form[key] = key === 'status' ? 'normal' : ''
    })
  }

  dialogVisible.value = true
}

// 提交表单
const submitForm = async () => {
  if (mutationBusy.value || !formRef.value) return

  await formRef.value.validate(async (valid) => {
    if (valid && !mutationBusy.value) {
      mutationBusy.value = true
      try {
        if (isEdit.value) {
          // 编辑设备
          await equipmentApi.updateEquipment(form.id, form)
          ElMessage.success('设备信息更新成功')
          dialogVisible.value = false
          fetchEquipmentList()
          fetchEquipmentStats()
        } else {
          // 新增设备
          await equipmentApi.createEquipment(form)
          ElMessage.success('设备添加成功')
          dialogVisible.value = false
          fetchEquipmentList()
          fetchEquipmentStats()
        }
      } catch (error) {
        console.error('保存设备信息失败', error)
        const errMsg = getApiErrorMessage(error, '请检查设备资料后重试')
        ElMessage.error(`保存设备信息失败: ${errMsg}`)
      } finally {
        mutationBusy.value = false
      }
    }
  })
}

// 查看设备详情
const viewEquipment = async (row) => {
  if (row?.id == null) return
  const request = ++detailRequest
  detailLoading.value = true
  viewDialogVisible.value = true
  try {
    const res = await equipmentApi.getEquipmentById(row.id)
    if (request !== detailRequest || !viewDialogVisible.value) return
    // axios 拦截器已解包
    currentEquipment.value = { ...row, ...(res.data || res) }
    detailReady = true
    setCurrentItem(currentEquipment.value)
    activeTab.value = 'maintenance'
    tableData.value = tableData.value.map(item => String(item.id) === String(row.id) ? { ...item, ...currentEquipment.value } : item)
  } catch (error) {
    if (request !== detailRequest || !viewDialogVisible.value) return
    console.error('获取设备详情失败', error)
    ElMessage.error('获取设备详情失败')
    if (!detailReady) viewDialogVisible.value = false
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}

// 删除设备（由表格 el-popconfirm 完成确认后直接执行）
const deleteEquipment = async (row) => {
  if (mutationBusy.value || !canDelete.value) return
  mutationBusy.value = true
  try {
    await equipmentApi.deleteEquipment(row.id)
    ElMessage.success('设备删除成功')
    if (viewDialogVisible.value && String(currentEquipment.value.id) === String(row.id)) viewDialogVisible.value = false
    fetchEquipmentList()
    fetchEquipmentStats()
  } catch (error) {
    console.error('删除设备失败', error)
    ElMessage.error(getApiErrorMessage(error, '删除设备失败'))
  } finally {
    mutationBusy.value = false
  }
}

// 分页相关
const handleSizeChange = (size) => {
  currentPage.value = 1
  pageSize.value = size
  fetchEquipmentList()
}

const handleCurrentChange = (page) => {
  currentPage.value = page
  fetchEquipmentList()
}

// 获取状态对应的类型
const getStatusType = (status) => {
  const map = {
    normal: 'success',
    idle: 'info',
    offline: 'info',
    maintenance: 'warning',
    repair: 'danger',
    scrapped: 'info'
  }
  return map[status] || 'info'
}

// 获取状态对应的文本
const getStatusText = (status) => {
  const map = {
    normal: '正常',
    idle: '闲置',
    offline: '离线',
    maintenance: '维护中',
    repair: '维修中',
    scrapped: '已报废'
  }
  return map[status] || '未知'
}

// 批量导入相关方法
const showImportDialog = () => {
  importDialogVisible.value = true
  resetImportData()
}

const closeImportDialog = () => {
  importDialogVisible.value = false
  resetImportData()
}

const resetImportData = () => {
  fileList.value = []
  importPreview.value = []
  importing.value = false
  Object.assign(importResult, {
    total: 0,
    success: 0,
    failed: 0,
    errors: []
  })
  if (uploadRef.value) {
    uploadRef.value.clearFiles()
  }
}

const handleFileChange = (file) => {
  if (file.raw) {
    parseExcelFile(file.raw)
  }
}

const handleExceed = () => {
  ElMessage.warning('只能上传一个文件')
}

const parseExcelFile = async (file) => {
  try {
    const ExcelJS = await loadExcelJS()
    const reader = new FileReader()

    reader.onload = async (e) => {
      try {
        const arrayBuffer = e.target.result
        const workbook = new ExcelJS.Workbook()
        await workbook.xlsx.load(arrayBuffer)
        const worksheet = workbook.worksheets[0]

        // 读取数据为数组格式
        const extractExcelCellValue = (raw) => {
          if (raw === null || raw === undefined) return ''
          if (raw instanceof Date) return raw
          if (typeof raw === 'object') {
            if (Array.isArray(raw.richText)) return raw.richText.map(part => part?.text || '').join('')
            if (raw.result !== undefined) return extractExcelCellValue(raw.result)
            if (raw.text !== undefined) return raw.text
          }
          return raw
        }
        const jsonData = []
        worksheet.eachRow((row) => {
          const rowData = []
          row.eachCell((cell, colNumber) => {
            rowData[colNumber - 1] = extractExcelCellValue(cell.value)
          })
          jsonData.push(rowData)
        })

        if (jsonData.length < 2) {
          ElMessage.error('文件中没有有效数据')
          return
        }

        // 解析数据（跳过标题行）
        const headers = jsonData[0]
        const dataRows = jsonData.slice(1)

        const parsedData = dataRows.map((row) => {
          const rowData = {}
          headers.forEach((header, colIndex) => {
            const value = row[colIndex]
            switch (header) {
              case '设备编号':
                rowData.code = value || ''
                break
              case '设备名称':
                rowData.name = value || ''
                break
              case '型号':
                rowData.model = value || ''
                break
              case '制造商':
                rowData.manufacturer = value || ''
                break
              case '采购日期':
                rowData.purchaseDate = value ? formatExcelDate(value) : ''
                break
              case '检验日期':
                rowData.inspectionDate = value ? formatExcelDate(value) : ''
                break
              case '下次检验日期':
                rowData.nextInspectionDate = value ? formatExcelDate(value) : ''
                break
              case '位置':
                rowData.location = value || ''
                break
              case '状态':
                rowData.status = mapStatusFromText(value) || 'normal'
                break
              case '责任人':
                rowData.responsiblePerson = value || ''
                break
              case '规格':
                rowData.specs = value || ''
                break
              case '描述':
                rowData.description = value || ''
                break
            }
          })
          return rowData
        }).filter(item => item.code && item.name) // 过滤掉必填字段为空的行

        importPreview.value = parsedData
        ElMessage.success(`解析成功，共 ${parsedData.length} 条有效数据`)

      } catch (error) {
        console.error('解析Excel文件失败:', error)
        ElMessage.error('解析Excel文件失败，请检查文件格式')
      }
    }

    reader.readAsArrayBuffer(file.raw || file)
  } catch (error) {
    console.error('读取文件失败:', error)
    ElMessage.error('读取文件失败')
  }
}

const formatExcelDate = (excelDate) => {
  if (excelDate instanceof Date && !isNaN(excelDate.getTime())) {
    return formatLocalDate(excelDate)
  } else if (typeof excelDate === 'number' && Number.isFinite(excelDate)) {
    // Excel日期序列号转换（按本地日期解读，避免 UTC 偏移）
    const utcMillis = (excelDate - 25569) * 86400 * 1000
    const utcDate = new Date(utcMillis)
    if (!isNaN(utcDate.getTime())) {
      return `${utcDate.getUTCFullYear()}-${String(utcDate.getUTCMonth() + 1).padStart(2, '0')}-${String(utcDate.getUTCDate()).padStart(2, '0')}`
    }
  } else if (typeof excelDate === 'string') {
    const trimmed = excelDate.trim()
    if (!trimmed) return ''
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
    const date = new Date(trimmed)
    if (!isNaN(date.getTime())) {
      return formatLocalDate(date)
    }
  }
  return ''
}

const mapStatusFromText = (statusText) => {
  const statusMap = {
    '正常': 'normal',
    '闲置': 'idle',
    '离线': 'offline',
    '维护中': 'maintenance',
    '维修中': 'repair',
    '已报废': 'scrapped'
  }
  return statusMap[statusText] || 'normal'
}

const executeImport = async () => {
  if (importPreview.value.length === 0) {
    ElMessage.warning('没有可导入的数据')
    return
  }

  importing.value = true

  try {
    const res = await equipmentApi.importEquipment({ equipments: importPreview.value })
    // axios 拦截器已解包
    const result = res.data || res
    Object.assign(importResult, result)

    ElMessage.success(`导入完成：成功 ${result.success} 条，失败 ${result.failed} 条`)

    // 刷新列表
    fetchEquipmentList()
    fetchEquipmentStats()

    // 如果全部成功，关闭对话框
    if (result.failed === 0) {
      setTimeout(() => {
        closeImportDialog()
      }, 2000)
    }
  } catch (error) {
    console.error('导入设备失败:', error)
    ElMessage.error(`导入设备失败：${getApiErrorMessage(error, '请检查导入文件后重试')}`)
  } finally {
    importing.value = false
  }
}

const downloadTemplate = async () => {
  try {
    const ExcelJS = await loadExcelJS()
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('设备导入模板')

    // 设置列（key 与示例行 camelCase 字段严格对齐）
    worksheet.columns = [
      { header: '设备编号', key: 'code', width: 15 },
      { header: '设备名称', key: 'name', width: 20 },
      { header: '型号', key: 'model', width: 15 },
      { header: '制造商', key: 'manufacturer', width: 15 },
      { header: '采购日期', key: 'purchaseDate', width: 12 },
      { header: '检验日期', key: 'inspectionDate', width: 12 },
      { header: '下次检验日期', key: 'nextInspectionDate', width: 15 },
      { header: '位置', key: 'location', width: 15 },
      { header: '状态', key: 'status', width: 10 },
      { header: '责任人', key: 'responsiblePerson', width: 12 },
      { header: '规格', key: 'specs', width: 20 },
      { header: '描述', key: 'description', width: 30 }
    ]

    // 添加导入模板示例行
    worksheet.addRow({
      code: 'EQ001',
      name: '数控机床1号',
      model: 'CNC-2000',
      manufacturer: '某某机械',
      purchaseDate: '2024-01-15',
      inspectionDate: '2024-01-20',
      nextInspectionDate: '2025-01-20',
      location: '车间A-01',
      status: '正常',
      responsiblePerson: '张三',
      specs: '精度±0.01mm',
      description: '高精度数控机床'
    })
    worksheet.addRow({
      code: 'EQ002',
      name: '焊接机器人',
      model: 'WR-500',
      manufacturer: '机器人公司',
      purchaseDate: '2024-02-10',
      inspectionDate: '2024-02-15',
      nextInspectionDate: '2024-08-15',
      location: '车间B-02',
      status: '维护中',
      responsiblePerson: '李四',
      specs: '负载50kg',
      description: '六轴焊接机器人'
    })

    // 生成并下载文件
    const buffer = await workbook.xlsx.writeBuffer()
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = '设备导入模板.xlsx'
    link.click()
    window.URL.revokeObjectURL(url)
  } catch (error) {
    console.error('下载模板失败:', error)
    ElMessage.error('下载模板失败')
  }
}

// 格式化日期
// formatDate 已统一引用公共实现
const refreshBatchData = () => Promise.all([fetchEquipmentList(), fetchEquipmentStats()])
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'production:equipment:delete', execute: row => equipmentApi.deleteEquipment(row.id) }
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

.header-actions {
  display: flex;
  gap: 12px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
}

/* 统计卡片状态颜色 */
.stat-card.normal .stat-value {
  color: var(--color-success);
}

.stat-card.maintenance .stat-value {
  color: var(--color-warning);
}

.stat-card.repair .stat-value {
  color: var(--color-danger);
}

.stat-card.scrapped .stat-value {
  color: var(--color-text-secondary);
}

/* 批量导入样式 */
.import-content {
  .upload-section {
    margin: 20px 0;
  }

  .preview-section {
    margin: 20px 0;

    h4 {
      margin-bottom: 12px;
      color: var(--color-text-primary);
    }

    .preview-info {
      margin-top: 8px;
      font-size: 14px;
      color: var(--color-text-regular);
    }
  }

  .result-section {
    margin: 20px 0;
  }
}

.import-upload {
  width: 100%;
}

:deep(.el-upload-dragger) {
  width: 100%;
}


:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
