<!--
/**
 * FirstArticleViewDialog.vue
 * @description 首检详情查看弹窗
 */
-->
<template>
  <AppDialog v-model="dialogVisible" title="首检详情" mode="view"
    :detail-source="detailSource" :detail-record="inspection"
    :detail-navigation="resolvedDetailNavigation" :detail-loading="detailLoading" :loading="loading"
    @closed="$emit('closed')">
    <el-descriptions :column="2" border>
      <el-descriptions-item label="检验单号">{{ inspection?.inspectionNo }}</el-descriptions-item>
      <el-descriptions-item label="生产任务号">{{ inspection?.taskCode || inspection?.task_code }}</el-descriptions-item>
      <el-descriptions-item label="产品编码">{{ inspection?.productCode }}</el-descriptions-item>
      <el-descriptions-item label="产品名称">{{ inspection?.productName }}</el-descriptions-item>
      <el-descriptions-item label="产品型号">{{ inspection?.productSpecs || inspection?.itemSpecs || '-' }}</el-descriptions-item>
      <el-descriptions-item label="批次号">{{ inspection?.batchNo }}</el-descriptions-item>
      <el-descriptions-item label="检验类型">
        <el-tag :type="inspection?.isFullInspection ? 'warning' : 'primary'" size="small">
          {{ inspection?.isFullInspection ? '全检' : '抽检' }}
        </el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="检验数量">{{ inspection?.quantity }} {{ inspection?.unit }}</el-descriptions-item>
      <el-descriptions-item label="合格数量">{{ inspection?.qualifiedQuantity || 0 }} {{ inspection?.unit }}</el-descriptions-item>
      <el-descriptions-item label="不合格数量">{{ inspection?.unqualifiedQuantity || 0 }} {{ inspection?.unit }}</el-descriptions-item>
      <el-descriptions-item label="首检结果">
        <el-tag :type="getResultType(inspection?.firstArticleResult)">
          {{ getResultText(inspection?.firstArticleResult) }}
        </el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="可继续生产">
        <el-tag :type="inspection?.productionCanContinue ? 'success' : 'info'" size="small">
          {{ inspection?.productionCanContinue ? '是' : '否' }}
        </el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="检验员">{{ inspection?.inspectorName || '-' }}</el-descriptions-item>
      <el-descriptions-item label="计划日期">{{ formatDate(inspection?.plannedDate) }}</el-descriptions-item>
      <el-descriptions-item label="实际日期">{{ formatDate(inspection?.actualDate) }}</el-descriptions-item>
      <el-descriptions-item label="备注" :span="2">{{ inspection?.note || '-' }}</el-descriptions-item>
    </el-descriptions>

    <!-- 检验项目明细 -->
    <div v-if="inspectionItems.length > 0" class="mt-20">
      <el-divider content-position="center">检验项目明细</el-divider>
      <el-table :data="inspectionItems" border size="small">
        <el-table-column prop="itemName" label="检验项目" />
        <el-table-column prop="standardValue" label="标准值" />
        <el-table-column prop="actualValue" label="实测值" />
        <el-table-column prop="result" label="结果" width="100">
          <template #default="{ row }">
            <el-tag :type="getResultType(row.result)" size="small">
              {{ getResultText(row.result) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="note" label="备注" />
      </el-table>
    </div>

    <template #footer>
      <el-button @click="dialogVisible = false">关闭</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed } from 'vue'
import 'dayjs'
import { formatDate } from '@/utils/helpers/dateUtils'

const props = defineProps({
  visible: Boolean,
  inspection: Object,
  detailSource: { type: Object, default: null },
  detailRecord: { type: Object, default: null },
  detailNavigation: { type: Object, default: null },
  detailLoading: Boolean,
  loading: Boolean
})
const emit = defineEmits(['update:visible', 'closed'])

const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

const inspectionItems = computed(() => (props.inspection?.items || props.inspection?.inspectionItems || []).map(item => ({
  ...item,
  standardValue: item.standard || item.standardValue || '-',
  note: item.remark || item.remarks || item.note || '-',
  result: ['passed', 'qualified', 'pass', '合格'].includes(item.result) ? 'passed'
    : ['failed', 'unqualified', 'fail', '不合格'].includes(item.result) ? 'failed' : 'pending'
})))
const resolvedDetailNavigation = computed(() => props.detailNavigation ||
  props.detailSource?.getDetailNavigation?.(props.detailRecord || props.inspection))

// formatDate: 使用公共实现
const getResultText = (result) => ({
  pending: '待检验',
  passed: '合格',
  failed: '不合格',
  conditional: '有条件放行'
}[result] || '未知')

const getResultType = (result) => ({
  pending: 'info',
  passed: 'success',
  failed: 'danger',
  conditional: 'warning'
}[result] || 'info')
</script>

