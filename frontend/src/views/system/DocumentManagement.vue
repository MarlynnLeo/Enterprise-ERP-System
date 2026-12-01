<template>
  <div class="module-page page-container">
    <!-- 页面头部卡片 -->
    <PageHeader title="文档管理" subtitle="统一管理合同、图纸、规格书、报告等业务文档">
      <template #actions>
<el-button type="primary" v-permission="'system:documents:create'" @click="openForm">上传文档</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="文档名称">
          <el-input v-model="keyword" placeholder="文档名称" clearable @keyup.enter="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="分类">
          <el-select v-model="filterCategory" placeholder="全部" clearable @change="handleSearch">
            <el-option label="合同" value="contract" /><el-option label="图纸" value="drawing" />
            <el-option label="规格书" value="specification" /><el-option label="报告" value="report" />
            <el-option label="证书" value="certificate" /><el-option label="手册" value="manual" /><el-option label="其他" value="other" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="文档管理" :loading="loading" :data="tableData" v-loading="loading" border stripe :batch-actions="batchActions" :batch-loading="saving || deleting" :batch-refresh="fetchList">
      <el-table-column prop="name" label="文档名称" min-width="200" show-overflow-tooltip />
      <el-table-column prop="category" label="分类" width="80">
        <template #default="{ row }">{{ catLabel[row.category] || row.category }}</template>
      </el-table-column>
      <el-table-column prop="fileName" label="文件名" width="180" show-overflow-tooltip />
      <el-table-column prop="version" label="版本" width="60" />
      <el-table-column prop="fileSize" label="大小" width="80">
        <template #default="{ row }">{{ (row.fileSize / 1024).toFixed(0) }}KB</template>
      </el-table-column>
      <el-table-column prop="downloadCount" label="下载" width="60" />
      <el-table-column prop="createdByName" label="上传人" width="100" />
      <el-table-column prop="createdAt" label="上传时间" width="160" />
      <template #actions="{ row }">
          <div class="table-actions">
            <el-button v-if="row.fileUrl && row.fileUrl !== 'manual'" size="small" type="primary" v-permission="'system:documents:view'" @click="handleDownload(row)">
              <el-icon><Download /></el-icon> 下载
            </el-button>
            <el-tag v-else size="small" type="info">无附件</el-tag>
            <el-popconfirm title="确定删除？" @confirm="handleDelete(row.id)">
              <template #reference>
                <el-button size="small" type="danger" v-permission="'system:documents:delete'">
                  <el-icon><Delete /></el-icon> 删除
                </el-button>
              </template>
            </el-popconfirm>
          </div>
        </template>
    </BusinessTable>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="paginationTotal"
          :layout="totalExact ? 'total, sizes, prev, pager, next, jumper' : 'sizes, prev, pager, next'"
          @change="fetchList"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="formVis"
      title="上传文档"
      mode="form"
      width="500px"
      :show-close="!saving"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
    >
      <el-form :model="form" :disabled="saving" label-width="90px">
        <el-form-item label="文档名称" required><el-input v-model="form.name" /></el-form-item>
        <el-form-item label="分类">
          <el-select v-model="form.category" class="w-full">
            <el-option v-for="(l,k) in catLabel" :key="k" :label="l" :value="k" />
          </el-select>
        </el-form-item>
        <el-form-item label="文件">
          <el-upload
            v-model:file-list="fileList"
            :accept="ATTACHMENT_ACCEPT"
            :disabled="saving"
            :auto-upload="false"
            :before-upload="beforeUploadFile"
            :on-change="onFileChange"
            :on-remove="onFileRemove"
            :limit="1"
          >
            <el-button type="primary">选择文件</el-button>
          </el-upload>
        </el-form-item>
        <el-form-item label="版本"><el-input v-model="form.version" placeholder="1.0" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="formVis = false">取消</el-button>
        <el-button type="primary" v-permission="'system:documents:create'" @click="handleSave" :loading="saving">保存</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Download, Delete } from '@element-plus/icons-vue'
import { documentApi } from '@/api/enhanced'
import { commonApi } from '@/api/common'
import { buildResourceUrl } from '@/config/app'
import { useAuthStore } from '@/stores/auth'
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_EXTENSIONS,
  ATTACHMENT_MAX_SIZE_MB,
  ATTACHMENT_MIME_TYPES
} from '@/constants/attachmentUpload'

const loading = ref(false)
const saving = ref(false)
const deleting = ref(false)
const authStore = useAuthStore()
let uploadedFile = null
let uploadedUrl = ''
const keyword = ref('')
const filterCategory = ref('')
const page = ref(1)
const total = ref(0)
const totalExact = ref(true)
const hasMore = ref(false)
const tableData = ref([])
const formVis = ref(false)
const form = ref({})
const fileList = ref([])

const catLabel = { contract:'合同', drawing:'图纸', specification:'规格书', report:'报告', certificate:'证书', manual:'手册', other:'其他' }
const pageSize = ref(getThemeDefaultPageSize())
let listRequest = 0
const paginationTotal = computed(() => {
  if (totalExact.value) return total.value
  return (page.value - 1) * pageSize.value + tableData.value.length + (hasMore.value ? 1 : 0)
})

const fetchList = async () => {
  const request = ++listRequest
  loading.value = true
  try {
    const res = await documentApi.getList({ keyword: keyword.value, category: filterCategory.value, page: page.value, pageSize: pageSize.value })
    if (request !== listRequest) return
    const d = res.data || res
    tableData.value = d.list || []
    total.value = d.total || 0
    totalExact.value = d.totalExact !== false
    hasMore.value = d.hasMore === true
  } catch (error) {
    if (request === listRequest) {
      tableData.value = []
      total.value = 0
      hasMore.value = false
      ElMessage.error(getApiErrorMessage(error, '加载失败'))
    }
  } finally {
    if (request === listRequest) loading.value = false
  }
}

const handleSearch = () => { page.value = 1; return fetchList() }

const resetSearch = () => {
  keyword.value = ''
  filterCategory.value = ''
  page.value = 1
  fetchList()
}

const openForm = () => {
  if (saving.value || !authStore.hasPermission('system:documents:create')) return
  uploadedFile = null; uploadedUrl = ''
  form.value = { name: '', category: 'other', version: '1.0', description: '' }; fileList.value = []; formVis.value = true
}

const validateDocumentFile = (rawFile, fallbackMeta = {}) => {
  const fileName = String(rawFile?.name || fallbackMeta?.name || '').trim()
  const fileSize = Number(rawFile?.size ?? fallbackMeta?.size ?? 0)
  const maxSizeBytes = ATTACHMENT_MAX_SIZE_MB * 1024 * 1024
  if (!Number.isFinite(fileSize) || fileSize < 0 || fileSize > maxSizeBytes) {
    ElMessage.error(`文件大小不能超过 ${ATTACHMENT_MAX_SIZE_MB}MB`)
    return false
  }

  const dotIndex = fileName.lastIndexOf('.')
  const extension = dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : ''
  const mimeType = String(rawFile?.type || fallbackMeta?.type || '').split(';', 1)[0].trim().toLowerCase()
  const hasSupportedExtension = ATTACHMENT_EXTENSIONS.includes(extension)
  const hasSupportedMime = !mimeType || ATTACHMENT_MIME_TYPES.includes(mimeType)
  const isOctetStreamExcel =
    mimeType === 'application/octet-stream' && ['.xls', '.xlsx', '.csv'].includes(extension)
  const hasSupportedType =
    hasSupportedExtension &&
    hasSupportedMime &&
    (mimeType !== 'application/octet-stream' || isOctetStreamExcel)

  if (!hasSupportedType) {
    ElMessage.error('不支持的文件类型')
    return false
  }
  return true
}

const beforeUploadFile = (rawFile) => validateDocumentFile(rawFile)

const onFileChange = (file) => {
  if (saving.value) return
  const rawFile = file?.raw || file
  if (!validateDocumentFile(rawFile, file)) {
    fileList.value = []
    onFileRemove()
    return
  }
  uploadedFile = null; uploadedUrl = ''
  form.value.file_name = file.name || rawFile?.name
  form.value.file_size = file.size ?? rawFile?.size
  form.value.file_type = rawFile?.type
  form.value._file = rawFile
}

const onFileRemove = () => {
  if (saving.value) return
  uploadedFile = null; uploadedUrl = ''
  delete form.value._file
  delete form.value.file_name
  delete form.value.file_size
  delete form.value.file_type
}

const handleSave = async () => {
  if (saving.value || !authStore.hasPermission('system:documents:create')) return
  if (!form.value.name?.trim()) return ElMessage.warning('请输入文档名称')
  if (form.value._file && !validateDocumentFile(form.value._file, {
    name: form.value.file_name,
    size: form.value.file_size,
    type: form.value.file_type
  })) {
    return
  }
  saving.value = true
  const { _file: file, ...metadata } = form.value
  metadata.name = metadata.name.trim()
  try {
    // 如果有文件，先上传
    let fileUrl = file && file === uploadedFile ? uploadedUrl : ''
    if (file && !fileUrl) {
      const fd = new FormData()
      fd.append('file', file)
      const uploadRes = await commonApi.uploadFile(fd)
      fileUrl = uploadRes.data?.url || uploadRes.data?.filePath || ''
      if (!fileUrl) throw new Error('上传未返回文件地址，请重试')
      uploadedFile = file
      uploadedUrl = fileUrl
    }
    await documentApi.create({ ...metadata, file_url: fileUrl || 'manual' })
    ElMessage.success('上传成功'); formVis.value = false; fetchList()
  } catch (e) { ElMessage.error(getApiErrorMessage(e, '上传失败')) }
  finally { saving.value = false }
}

const handleDownload = async (row) => {
  if (!authStore.hasPermission('system:documents:view')) return
  try {
    const res = await documentApi.download(row.id)
    const d = res.data || res
    const fileUrl = buildResourceUrl(d?.fileUrl)
    if (fileUrl) window.open(fileUrl, '_blank', 'noopener,noreferrer')
    else ElMessage.info('无文件链接')
  } catch { ElMessage.error('下载失败') }
}

const handleDelete = async (id) => {
  if (deleting.value || !authStore.hasPermission('system:documents:delete')) return
  deleting.value = true
  try {
    await documentApi.delete(id)
    ElMessage.success('已删除')
    tableData.value = tableData.value.filter(row => row.id !== id)
    if (!tableData.value.length && page.value > 1) page.value -= 1
    await fetchList()
  }
  catch { ElMessage.error('删除失败') }
  finally { deleting.value = false }
}

onMounted(fetchList)
onBeforeUnmount(() => { listRequest += 1 })
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:documents:delete', execute: row => documentApi.delete(row.id) }
]
</script>

<style scoped>
</style>
