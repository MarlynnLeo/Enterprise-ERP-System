<template>
      <AppDialog v-model="dialogOpen" title="添加检验标准" mode="form" width="500px">
        <el-form :model="newStandardForm" label-width="100px">
          <el-form-item label="项目" required>
            <el-input
              :model-value="newStandardForm.item_name"
              placeholder="请输入检验项目名称"
              @update:model-value="emit('update-field', 'item_name', $event)"
            />
          </el-form-item>
          <el-form-item label="检验要求/标准" required>
            <el-input
              :model-value="newStandardForm.standard"
              placeholder="请输入检验要求/标准"
              @update:model-value="emit('update-field', 'standard', $event)"
            />
          </el-form-item>
          <el-form-item label="检测方法">
            <el-input
              :model-value="newStandardForm.method"
              placeholder="请输入检测方法"
              @update:model-value="emit('update-field', 'method', $event)"
            />
          </el-form-item>

          <!-- 所有类型都可维护可选的标准尺寸和公差。 -->
          <el-form-item label="标准尺寸">
            <el-input
              :model-value="newStandardForm.dimension_value"
              placeholder="可选"
              type="number"
              :step="0.001"
              @update:model-value="updateNumber('dimension_value', $event)"
            />
          </el-form-item>
          <el-form-item label="上公差(+)">
            <el-input
              :model-value="newStandardForm.tolerance_upper"
              placeholder="可选，例如 0.5"
              type="number"
              :step="0.001"
              @update:model-value="updateNumber('tolerance_upper', $event)"
            />
          </el-form-item>
          <el-form-item label="下公差(-)">
            <el-input
              :model-value="newStandardForm.tolerance_lower"
              placeholder="可选，例如 -0.5"
              type="number"
              :step="0.001"
              @update:model-value="updateNumber('tolerance_lower', $event)"
            />
          </el-form-item>
        </el-form>
        <template #footer>
          <el-button @click="dialogOpen = false">取消</el-button>
          <el-button
            v-permission="'quality:templates:create'"
            type="primary"
            @click="emit('save')"
            :loading="savingStandard"
            >保存</el-button
          >
        </template>
      </AppDialog>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  visible: { type: Boolean, default: false },
  newStandardForm: { type: Object, required: true },
  savingStandard: { type: Boolean, default: false },
})

const emit = defineEmits(['update:visible', 'update-field', 'save'])

const updateNumber = (key, val) => {
  if (val === '' || val === null || val === undefined) {
    emit('update-field', key, null)
    return
  }
  const num = Number(val)
  emit('update-field', key, Number.isNaN(num) ? val : num)
}

const dialogOpen = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val),
})
</script>
