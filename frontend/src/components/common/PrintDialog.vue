<template>
  <AppDialog
    v-model="visible"
    :title="title || '打印预览'"
    mode="preview"
    width="920px"
    :close-on-click-modal="false"
    :loading="loading"
    @opened="fitPreviewText"
  >
    <div class="print-preview-container">
      <div v-if="error" class="error-message">
        <el-alert :title="error" type="error" show-icon :closable="false" />
      </div>

      <div v-else class="preview-content">
        <iframe
          ref="previewIframe"
          class="preview-iframe"
          sandbox="allow-same-origin allow-modals"
          :srcdoc="previewHtml"
          @load="onPreviewLoaded"
        ></iframe>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" @click="handlePrint" :disabled="loading || error || !previewHtml">
          打印
        </el-button>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'

import printService from '@/services/printService';
import { autoFitPrintDocument } from '@/utils/printAutoFit'

const props = defineProps({
  modelValue: Boolean,
  title: String,
  templateType: {
    type: String,
    required: true
  },
  module: {
    type: String,
    default: 'finance'
  },
  data: {
    type: Object,
    default: () => ({})
  }
});

const emit = defineEmits(['update:modelValue']);

const visible = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val)
});

const loading = ref(false);
const error = ref('');
const previewHtml = ref('');
const previewIframe = ref(null);
const previewSession = useDialogLoadSession(visible, loading)
let fitTimer

const fitPreviewText = () => {
  const previewDocument = previewIframe.value?.contentDocument
  if (previewDocument) autoFitPrintDocument(previewDocument)
}

const onPreviewLoaded = () => {
  fitPreviewText()
  clearTimeout(fitTimer)
  fitTimer = setTimeout(fitPreviewText, 120)
}

const generatePreview = async () => {
  const session = previewSession.begin()
  if (!session) return

  try {
    const html = await printService.generateByDefaultTemplate(props.module, props.templateType, props.data);
    if (!session.isCurrent()) return
    previewHtml.value = html
    error.value = ''
  } catch (err) {
    if (!session.isCurrent()) return
    console.error('生成打印预览失败:', err);
    error.value = '生成打印预览失败，请检查模板配置或联系管理员';
  } finally {
    session.finish()
  }
};

const handlePrint = () => {
  if (previewIframe.value && previewIframe.value.contentWindow) {
    fitPreviewText()
    previewIframe.value.contentWindow.print();
  }
};

watch([() => props.modelValue, () => props.data, () => props.module, () => props.templateType], ([open]) => {
  if (open) generatePreview()
}, { deep: true, immediate: true });
onBeforeUnmount(() => clearTimeout(fitTimer))
</script>

<style scoped>
.print-preview-container {
  min-height: 400px;
  display: flex;
  flex-direction: column;
}

.preview-content {
  flex: 1;
  border: 1px solid var(--color-border-base);
  background-color: var(--color-bg-hover);
  padding: 20px;
  display: flex;
  justify-content: center;
}

.preview-iframe {
  width: 100%;
  height: 600px;
  background-color: var(--color-bg-base);
  border: none;
  box-shadow: var(--shadow-sm);
}

.error-message {
  padding: 20px;
}
</style>
