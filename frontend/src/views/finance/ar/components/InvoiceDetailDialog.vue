<!--
/**
 * InvoiceDetailDialog.vue
 * @description 发票详情查看对话框（AppDialog mode=view，支持单据内完整业务操作与上一条/下一条切换）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <AppDialog
    title="发票详情"
    mode="view"
    content-width="wide"
    width="920px"
    :model-value="modelValue"
    :loading="loading"
    :detail-navigation="detailNavigation ? { ...detailNavigation, loading: loading || detailNavigation.loading } : null"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="dialog-header">
        <div class="dialog-header-left">
          <span class="dialog-title">销售发票详情</span>
          <span v-if="currentIndex >= 0 && invoiceTotal > 0" class="dialog-page-tag">
            第 {{ currentIndex + 1 }} / {{ invoiceTotal }} 条
          </span>
          <el-tag :type="getStatusType(invoice)" size="small" class="dialog-status-tag">
            {{ getStatusText(invoice) }}
          </el-tag>
        </div>
      </div>
    </template>

    <div :aria-busy="loading" class="invoice-detail-body">
      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="发票编号">
          <strong>{{ invoice.invoiceNumber || '-' }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="客户名称">
          <strong>{{ invoice.customerName || '-' }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="开票日期">{{ invoice.invoiceDate || '-' }}</el-descriptions-item>
        <el-descriptions-item label="到期日期">{{ invoice.dueDate || '-' }}</el-descriptions-item>
        <el-descriptions-item label="结算币种">{{ settlementCurrency(invoice) }}</el-descriptions-item>
        <el-descriptions-item v-if="settlementCurrency(invoice) !== 'CNY'" label="确认汇率">
          {{ invoice.exchangeRate ?? '未确认' }}
        </el-descriptions-item>
        <el-descriptions-item label="未税金额">
          {{ formatSettlementAmount(invoice.amountExcludingTax, invoice) }}
        </el-descriptions-item>
        <el-descriptions-item label="税额">
          {{ formatSettlementAmount(invoice.taxAmount, invoice) }}
        </el-descriptions-item>
        <el-descriptions-item label="价税合计">
          <strong class="total-highlight">{{ formatSettlementAmount(invoice.totalAmount, invoice) }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="已收金额">
          <span class="text-success">{{ formatSettlementAmount(invoice.paidAmount, invoice) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="剩余金额">
          <span :class="Number(invoice.balanceAmount) > 0 ? 'text-warning' : ''">
            {{ formatSettlementAmount(invoice.balanceAmount, invoice) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="单据状态">
          <el-tag size="small" :type="getStatusType(invoice)">{{ getStatusText(invoice) }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="关联记账凭证">
          <el-link
            v-if="invoice.voucherId || invoice.voucherNumber"
            type="primary"
            :underline="false"
            @click.stop="$emit('open-voucher', invoice)"
            title="穿透联查记账凭证"
          >
            {{ invoice.voucherDisplayNumber || invoice.voucherNumber || '查看凭证' }}
          </el-link>
          <span v-else class="text-gray-400">未记账/未生成凭证</span>
        </el-descriptions-item>
        <el-descriptions-item label="关联销售订单">
          <el-link
            v-if="invoice.relatedOrderId || invoice.relatedOrderNo"
            type="primary"
            :underline="false"
            @click.stop="$emit('open-order', invoice)"
            title="查看关联销售订单详情"
          >
            {{ invoice.relatedOrderNo || '查看订单' }}
          </el-link>
          <span v-else class="text-gray-400">直接开票</span>
        </el-descriptions-item>
        <el-descriptions-item label="财务审核人">
          {{ invoice.approvedByName || invoice.approvedBy || '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="财务审核时间">
          {{ invoice.approvedAt || '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">
          {{ invoice.notes || '无' }}
        </el-descriptions-item>
      </el-descriptions>

      <el-divider content-position="center">发票明细项</el-divider>

      <el-table
        v-if="(invoice.items || []).length"
        :data="invoice.items || []"
        border
        size="small"
        class="w-full detail-items-table"
      >
        <el-table-column
          prop="productName"
          label="商品/服务名称"
          min-width="150"
          show-overflow-tooltip
        >
          <template #default="scope">
            {{ scope.row.productName || scope.row.name || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="description" label="规格型号/描述" min-width="160" show-overflow-tooltip />
        <el-table-column prop="quantity" label="数量" width="100" align="right" header-align="right" />
        <el-table-column prop="unitPrice" label="单价" width="110" align="right" header-align="right">
          <template #default="scope">
            {{ formatSettlementAmount(scope.row.unitPrice, invoice) }}
          </template>
        </el-table-column>
        <el-table-column prop="amount" label="金额" width="110" align="right" header-align="right">
          <template #default="scope">
            {{ formatSettlementAmount(scope.row.amount, invoice) }}
          </template>
        </el-table-column>
      </el-table>
      <EmptyState v-else description="暂无明细项" :image-size="64" />

      <InvoiceSettlementHistory
        kind="ar"
        :invoice="invoice"
        :records="invoice.payments || []"
        :loading="historyLoading"
        :error="historyError"
        @retry="$emit('retry-history')"
      />
    </div>

    <!-- 单据内操作按钮栏 -->
    <template #footer>
      <div class="dialog-footer">
        <div v-if="invoice.id" :inert="loading" class="dialog-footer-left">
          <el-button
            v-if="invoice && invoice.voucherId"
            type="info"
            plain
            size="default"
            :icon="Document"
            @click="$emit('open-voucher', invoice)"
            title="穿透查阅关联总账记账凭证"
          >
            查看凭证 ({{ invoice.voucherDisplayNumber || invoice.voucherNumber }})
          </el-button>
        </div>
        <div class="dialog-footer-actions">
          <div v-if="invoice.id" :inert="loading" style="display: contents">
          <!-- 草稿发票操作：编辑、确认发票、取消/作废 -->
          <template v-if="invoice && invoice.status === '草稿'">
            <el-button
              type="primary"
              size="default"
              :icon="Edit"
              :loading="editLoading"
              @click="$emit('edit', invoice)"
              v-permission="'finance:ar:update'"
            >
              编辑
            </el-button>
            <el-button
              type="success"
              size="default"
              :icon="Check"
              :disabled="statusChanging"
              @click="$emit('confirm', invoice)"
              v-permission="'finance:ar:approve'"
            >
              确认发票
            </el-button>
            <el-button
              type="danger"
              plain
              size="default"
              :icon="Close"
              :disabled="statusChanging"
              @click="$emit('cancel', invoice)"
              v-permission="'finance:ar:approve'"
            >
              取消
            </el-button>
          </template>

          <!-- 已确认 / 部分付款 / 已逾期操作：收款核销、红字、未收款取消 -->
          <template v-else-if="invoice && ['已确认', '部分付款', '已逾期'].includes(invoice.status)">
            <el-button
              v-if="Number(invoice.balanceAmount) > 0"
              type="success"
              size="default"
              :icon="Money"
              @click="$emit('payment', invoice)"
              v-permission="'finance:ar:receive'"
            >
              收款
            </el-button>
            <CreditNoteActions kind="ar" :invoice="invoice" @changed="$emit('changed')" />
            <el-button
              v-if="Math.abs(Number(invoice.paidAmount || 0)) < 0.005"
              type="warning"
              plain
              size="default"
              :disabled="statusChanging"
              @click="$emit('cancel', invoice)"
              v-permission="'finance:ar:approve'"
            >
              取消
            </el-button>
          </template>

          <el-button
            v-if="settlementCurrency(invoice) === 'CNY'"
            v-permission="'finance:ar:view'"
            type="primary"
            plain
            size="default"
            :icon="Printer"
            @click="$emit('print')"
          >
            打印
          </el-button>
          </div>
          <el-button size="default" @click="$emit('update:modelValue', false)">关闭</el-button>
        </div>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { Edit, Check, Close, Money, Printer, Document } from '@element-plus/icons-vue';
import CreditNoteActions from '../../components/CreditNoteActions.vue';
import InvoiceSettlementHistory from '../../components/InvoiceSettlementHistory.vue';
import { formatSettlementAmount, settlementCurrency } from '../../components/settlementCurrency';

defineProps({
  modelValue: {
    type: Boolean,
    default: false,
  },
  invoice: {
    type: Object,
    default: () => ({}),
  },
  historyLoading: {
    type: Boolean,
    default: false,
  },
  historyError: {
    type: String,
    default: '',
  },
  loading: {
    type: Boolean,
    default: false,
  },
  statusChanging: {
    type: Boolean,
    default: false,
  },
  editLoading: {
    type: Boolean,
    default: false,
  },
  detailNavigation: {
    type: Object,
    default: null,
  },
  currentIndex: {
    type: Number,
    default: -1,
  },
  invoiceTotal: {
    type: Number,
    default: 0,
  },
  getStatusType: {
    type: Function,
    required: true,
  },
  getStatusText: {
    type: Function,
    required: true,
  },
});

defineEmits([
  'update:modelValue',
  'print',
  'retry-history',
  'edit',
  'confirm',
  'cancel',
  'payment',
  'open-voucher',
  'open-order',
  'changed',
]);
</script>

<style scoped>
.dialog-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding-right: 32px;
}

.dialog-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dialog-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.dialog-page-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  background-color: var(--el-fill-color-light, #f0f2f5);
  color: var(--el-text-color-secondary, #606266);
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
}

.dialog-status-tag {
  margin-left: 2px;
}

.dialog-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.invoice-detail-body {
  margin-top: 4px;
}

.total-highlight {
  color: var(--color-primary);
  font-size: 14px;
}

.text-success {
  color: var(--el-color-success, #67c23a);
}

.text-warning {
  color: var(--el-color-warning, #e6a23c);
}

.detail-items-table {
  font-variant-numeric: tabular-nums;
}

.dialog-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  flex-wrap: wrap;
  gap: 10px;
}

.dialog-footer-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dialog-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
</style>
