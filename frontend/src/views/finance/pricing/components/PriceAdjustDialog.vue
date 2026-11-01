<template>
  <!-- 价格调整表单对话框 -->
  <AppDialog
    v-model="visible"
    title="调整物料价格"
    mode="form"
    width="500px"
    :close-on-click-modal="false"
    :show-close="!submitting"
    :close-on-press-escape="!submitting"
  >
    <el-form :model="form" :disabled="submitting" label-width="100px" ref="formRef">
      <el-form-item label="物料编码">
        <el-input :model-value="form.materialCode" disabled />
      </el-form-item>
      <el-form-item label="物料名称">
        <el-input :model-value="form.materialName" disabled />
      </el-form-item>
      <el-form-item label="原始采购价">
        <el-input-number
          :model-value="form.originalPrice"
          disabled
          class="w-full"
          :controls="false"
        />
      </el-form-item>
      <el-form-item label="调整后价格" prop="adjustedPrice" required>
        <el-input-number
          :model-value="form.adjustedPrice"
          :min="0"
          :precision="2"
          :step="0.01"
          class="w-full"
          @update:model-value="updateFormField('adjustedPrice', $event)"
        />
      </el-form-item>
      <el-form-item label="调整原因" prop="adjustmentReason" required>
        <el-input
          :model-value="form.adjustmentReason"
          type="textarea"
          :rows="3"
          placeholder="请输入调整原因"
          @update:model-value="updateFormField('adjustmentReason', $event)"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="submitting" @click="handleClose">取消</el-button>
      <el-button v-permission="'finance:pricing:update'" type="primary" @click="handleSave" :loading="submitting">保存</el-button>
    </template>
    </AppDialog>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  modelValue: Boolean,
  form: {
    type: Object,
    required: true
  },
  submitting: Boolean
});

const emit = defineEmits(['update:modelValue', 'update:form', 'save']);

const visible = computed({
  get: () => props.modelValue,
  set: (val) => { if (!props.submitting) emit('update:modelValue', val); }
});

const handleClose = () => {
  visible.value = false;
};

const updateFormField = (field, value) => {
  if (props.submitting) return;
  emit('update:form', { ...props.form, [field]: value });
};

const handleSave = () => {
  if (props.submitting) return;
  emit('save');
};
</script>
