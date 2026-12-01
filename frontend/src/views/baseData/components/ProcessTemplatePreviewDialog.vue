<!--
/**
 * ProcessTemplatePreviewDialog.vue
 * @description 文件预览对话框 - 基于 AppDialog mode="preview"
 */
-->
<template>
  <AppDialog
    v-model="visible"
    mode="preview"
    :title="fileName"
    :close-on-click-modal="false"
    @close="handleClose"
  >
    <!-- Word文档预览 -->
    <VueOfficeDocx
      v-if="(fileType === '.docx' || fileType === '.doc') && previewObjectUrl"
      :src="previewObjectUrl"
      class="preview-fill"
      @error="handleDocError"
    />

    <!-- Excel文档预览 -->
    <VueOfficeExcel
      v-else-if="(fileType === '.xlsx' || fileType === '.xls') && previewObjectUrl"
      :src="previewObjectUrl"
      class="preview-fill"
      @error="handleDocError"
    />

    <!-- 图片直接安全预览（避免 iframe 触及 CSP frame-src 'none'） -->
    <div v-else-if="isImageType && previewObjectUrl" class="preview-image-box">
      <el-image :src="previewObjectUrl" fit="contain" />
    </div>

    <!-- 其它文件类型（如 PDF）提示通过受控下载接口查看，避免被 CSP frame-src 'none' 拦截 -->
    <div v-else class="preview-fallback">
      <EmptyState :description="previewLoading ? '正在加载附件预览...' : '该文件格式需下载到本地查看，请点击下方“下载文件”按钮'" />
    </div>

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
      <el-button type="primary" @click="handleDownload">下载文件</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { commonApi } from '@/api'
import { buildResourceUrl } from '@/config/app'
import '@vue-office/docx/lib/v3/index.css'
import '@vue-office/excel/lib/v3/index.css'

const VueOfficeDocx = defineAsyncComponent(() => import('@vue-office/docx/lib/v3/index.js'))
const VueOfficeExcel = defineAsyncComponent(() => import('@vue-office/excel/lib/v3/index.js'))

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  doc: { type: Object, default: null }
})

const emit = defineEmits(['update:modelValue'])

const visible = ref(false)
const fileUrl = ref('')
const controlledDownloadUrl = ref('')
const previewObjectUrl = ref('')
const previewLoading = ref(false)
const fileName = ref('')
const fileType = ref('')
let previewRequest = 0

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif'])
const isImageType = computed(() => IMAGE_EXTENSIONS.has(fileType.value))

const revokePreviewUrl = () => {
  if (previewObjectUrl.value) {
    window.URL.revokeObjectURL(previewObjectUrl.value)
    previewObjectUrl.value = ''
  }
}

const toControlledDownloadPath = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('/api/base-data/download-file?filePath=')) return trimmed
  if (trimmed.startsWith('/uploads/')) {
    return `/api/base-data/download-file?filePath=${encodeURIComponent(trimmed)}`
  }
  return buildResourceUrl(trimmed)
}

const loadPreviewBlob = async () => {
  revokePreviewUrl()
  const target = controlledDownloadUrl.value
  if (!props.modelValue || !target) return
  if (!target.startsWith('/api/base-data/download-file?filePath=')) return
  const ext = fileType.value
  if (!['.docx', '.doc', '.xlsx', '.xls'].includes(ext) && !IMAGE_EXTENSIONS.has(ext)) return
  const token = ++previewRequest
  previewLoading.value = true
  try {
    const response = await commonApi.downloadResource(target)
    if (token !== previewRequest || !props.modelValue) return
    previewObjectUrl.value = window.URL.createObjectURL(new Blob([response.data]))
  } catch (error) {
    if (token === previewRequest) {
      console.error('预览加载失败:', error)
    }
  } finally {
    if (token === previewRequest) previewLoading.value = false
  }
}

watch(() => props.modelValue, (val) => {
  visible.value = val
  if (val) void loadPreviewBlob()
  else revokePreviewUrl()
})
watch(visible, (val) => { emit('update:modelValue', val) })

watch(() => props.doc, (doc) => {
  if (doc && doc.url) {
    fileUrl.value = doc.url
    controlledDownloadUrl.value = toControlledDownloadPath(doc.url)
    fileName.value = doc.name || doc.url
    const idx = fileName.value.lastIndexOf('.')
    fileType.value = idx >= 0 ? fileName.value.substring(idx).toLowerCase() : ''
    if (visible.value) void loadPreviewBlob()
  } else {
    fileUrl.value = ''
    controlledDownloadUrl.value = ''
    fileName.value = ''
    fileType.value = ''
    revokePreviewUrl()
  }
}, { immediate: true })

onBeforeUnmount(() => {
  previewRequest += 1
  revokePreviewUrl()
})

const handleClose = () => {
  visible.value = false
  revokePreviewUrl()
}


const handleDocError = (error) => {
  console.error('文档渲染失败:', error)
  ElMessage.error('文档加载失败，请尝试下载到本地查看')
}

const handleDownload = async () => {
  try {
    const downloadUrl = controlledDownloadUrl.value || toControlledDownloadPath(fileUrl.value)
    if (!downloadUrl.startsWith('/api/base-data/download-file?filePath=')) {
      throw new Error('拒绝下载非受控附件地址')
    }
    const response = await commonApi.downloadResource(downloadUrl)
    const blob = new Blob([response.data])
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName.value
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)
    ElMessage.success('文件下载成功')
  } catch (error) {
    console.error('文件下载失败:', error)
    ElMessage.error('文件下载失败: ' + (getApiErrorMessage(error, '未知错误')))
  }
}
</script>

<style scoped>
.preview-fill {
  height: 100%;
}
.preview-image-box {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 240px;
}
.preview-image-box .el-image {
  width: 100%;
  height: 65vh;
}
.preview-fallback {
  padding: 24px 0;
}
</style>
