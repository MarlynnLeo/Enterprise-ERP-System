<template>
  <!-- 定价设置 -->
  <AppDialog
    v-model="visible"
    title="定价设置"
    mode="form"
    width="600px"
    :loading="activeTab === 'strategy-fields' && fieldsLoading"
    :show-close="!batchBusy && !fieldsMutating && !saving"
    :close-on-click-modal="false"
    :close-on-press-escape="!batchBusy && !fieldsMutating && !saving"
  >
    <div class="settings-content">
      <el-tabs v-model="activeTab" :inert="saving">
        <!-- 预警阈值设置 -->
        <el-tab-pane label="预警阈值" name="thresholds">
          <el-form :disabled="saving" label-width="150px" class="settings-form">
            <el-form-item label="低利润率阈值 (%)">
              <el-input-number
                :model-value="form.lowMarginThreshold"
                :min="0"
                :max="100"
                :step="1"
                @update:model-value="updateFormField('lowMarginThreshold', $event)"
              />
              <div class="form-tip">低于此阈值的产品将显示警告标记</div>
            </el-form-item>
            <el-form-item label="成本变动阈值 (%)">
              <el-input-number
                :model-value="form.costVarianceThreshold"
                :min="0"
                :max="100"
                :step="1"
                @update:model-value="updateFormField('costVarianceThreshold', $event)"
              />
              <div class="form-tip">成本变动超过此阈值时显示警告</div>
            </el-form-item>
            <el-form-item label="最低利润率限制 (%)">
              <el-input-number
                :model-value="form.minProfitMargin"
                :min="-100"
                :max="100"
                :step="1"
                @update:model-value="updateFormField('minProfitMargin', $event)"
              />
              <div class="form-tip">定价时利润率不能低于此值</div>
            </el-form-item>
            <el-form-item label="允许成本价销售">
              <el-switch :model-value="form.allowCostPrice" @update:model-value="updateFormField('allowCostPrice', $event)" />
              <div class="form-tip">开启后允许0%利润率定价</div>
            </el-form-item>
            <el-form-item label="默认筛选">
              <el-select :model-value="form.defaultFilter" placeholder="无" clearable @update:model-value="updateFormField('defaultFilter', $event)">
                <el-option label="低利润率" value="low_margin" />
                <el-option label="成本变动" value="cost_variance" />
                <el-option label="未定价" value="no_pricing" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 策略字段管理 -->
        <el-tab-pane label="策略字段" name="strategy-fields">
          <div class="strategy-fields-header">
            <el-button v-permission="'finance:pricing:create'" type="primary" :disabled="fieldsLoading || fieldsMutating || batchBusy" @click="$emit('add-field')">
              <el-icon><Plus /></el-icon> 新增字段
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="refreshFields"
            :loading="fieldsLoading || fieldsMutating"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          />
          <el-table ref="fieldTableRef" :data="strategyFields" row-key="id" border stripe :aria-busy="fieldsLoading" max-height="400"
            @selection-change="onBatchSelectionChange">
            <el-table-column type="selection" width="45" fixed="left" :selectable="() => !fieldsLoading && !fieldsMutating && !batchBusy" />
            <el-table-column prop="fieldLabel" label="显示标签" min-width="120" />
            <el-table-column prop="fieldName" label="字段名" width="150">
              <template #default="{ row }">
                <code>{{ row.fieldName }}</code>
              </template>
            </el-table-column>
            <el-table-column prop="fieldType" label="类型" width="80">
              <template #default="{ row }">
                <el-tag size="small" :type="row.fieldType === 'amount' ? 'primary' : 'warning'">
                  {{ row.fieldType === 'amount' ? '金额' : '百分比' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="unit" label="单位" width="60" />
            <el-table-column label="计入成本" width="80">
              <template #default="{ row }">
                <el-icon v-if="row.isAdditive" color="var(--color-success)"><Check /></el-icon>
                <el-icon v-else color="var(--color-text-secondary)"><Close /></el-icon>
              </template>
            </el-table-column>
            <el-table-column prop="description" label="描述" show-overflow-tooltip />
            <el-table-column prop="isActive" label="状态" width="80">
              <template #default="{ row }">
                <el-switch
                  v-permission="'finance:pricing:update'"
                  :model-value="row.isActive"
                  :active-value="1"
                  :inactive-value="0"
                  :disabled="fieldsLoading || fieldsMutating || batchBusy || checkedRows.length > 1"
                  @change="$emit('toggle-field', row, $event)"
                />
              </template>
            </el-table-column>
            <el-table-column v-if="checkedRows.length < 2 && !batchBusy" label="操作" min-width="200" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="{ row }">
                <div class="table-actions">
                  <el-button size="small" :disabled="fieldsLoading || fieldsMutating" @click="$emit('edit-field', row)" v-permission="'finance:pricing:update'">
                    <el-icon><Edit /></el-icon> 编辑
                  </el-button>
                  <el-button type="danger" size="small" :disabled="fieldsLoading || fieldsMutating" @click="$emit('delete-field', row)" v-permission="'finance:pricing:delete'">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </div>

    <template #footer>
      <div class="drawer-footer">
        <el-button v-permission="'finance:pricing:update'" type="info" plain :disabled="saving" @click="$emit('reset')" v-if="activeTab === 'thresholds'">恢复默认</el-button>
        <div class="flex-1"></div>
        <el-button :disabled="batchBusy || fieldsMutating || saving" @click="visible = false">取消</el-button>
        <el-button v-permission="'finance:pricing:update'" type="primary" :loading="saving" @click="$emit('save')" v-if="activeTab === 'thresholds'">保存设置</el-button>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { computed, ref } from 'vue';
import { Plus, Check, Close, Edit, Delete } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection';
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions';

const props = defineProps({
  modelValue: Boolean,
  form: {
    type: Object,
    required: true
  },
  strategyFields: {
    type: Array,
    default: () => []
  },
  fieldsLoading: Boolean,
  fieldsMutating: Boolean,
  saving: Boolean,
  refreshFields: Function,
  activeTab: {
    type: String,
    default: 'thresholds'
  }
});

const emit = defineEmits([
  'update:modelValue',
  'update:activeTab',
  'update:form',
  'save',
  'reset',
  'add-field',
  'edit-field',
  'delete-field',
  'toggle-field'
]);

const visible = computed({
  get: () => props.modelValue,
  set: (val) => { if (!batchBusy.value && !props.fieldsMutating && !props.saving) emit('update:modelValue', val); }
});

const activeTab = computed({
  get: () => props.activeTab,
  set: (val) => emit('update:activeTab', val)
});

const updateFormField = (field, value) => {
  emit('update:form', { ...props.form, [field]: value });
};
const fieldTableRef = ref(null);
const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(() => props.strategyFields, fieldTableRef);
const batchActions = createFinanceBatchActions('strategyFields', financeApi);
</script>

<style scoped>
.settings-content {
  padding: 0 20px;
}

.settings-form {
  max-width: 500px;
}

.form-tip {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-top: 4px;
}

.strategy-fields-header {
  margin-bottom: 16px;
}

.drawer-footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
