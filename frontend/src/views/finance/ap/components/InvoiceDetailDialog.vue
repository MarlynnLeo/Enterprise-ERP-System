<!--
/**
 * InvoiceDetailDialog.vue
 * @description 采购发票详情查看对话框（AppDialog mode=view，支持单据内完整业务操作与上一条/下一条切换）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <AppDialog
    title="发票详情查看"
    mode="view"
    content-width="wide"
    width="940px"
    :model-value="modelValue"
    :loading="loading"
    :detail-navigation="detailNavigation ? { ...detailNavigation, loading: loading || detailNavigation.loading } : null"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="dialog-header">
        <div class="dialog-header-left">
          <span class="dialog-title">采购发票详情</span>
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
        <el-descriptions-item label="系统编号">
          <strong>{{ invoice.invoiceNumber || '-' }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="供应商发票号">
          {{ invoice.supplierInvoiceNumber || '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="供应商名称">
          <strong>{{ invoice.supplierName || '-' }}</strong>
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
        <el-descriptions-item label="已付金额">
          <span class="text-success">{{ formatSettlementAmount(invoice.paidAmount, invoice) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="剩余应付">
          <span :class="Number(invoice.balanceAmount) > 0 ? 'text-warning' : ''">
            {{ formatSettlementAmount(invoice.balanceAmount, invoice) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="付款条款">
          {{ invoice.terms || '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="单据状态">
          <el-tag size="small" :type="getStatusType(invoice)">{{ getStatusText(invoice) }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="关联记账凭证">
          <el-link
            v-if="invoice.voucherId || invoice.voucherNumber"
            type="primary"
            :underline="false"
            @click.stop="emit('open-voucher', invoice)"
            title="穿透查看总账记账凭证"
          >
            {{ invoice.voucherDisplayNumber || invoice.voucherNumber || '查看凭证' }}
          </el-link>
          <span v-else class="text-gray-400">未生成凭证</span>
        </el-descriptions-item>
        <el-descriptions-item label="关联采购订单">
          <el-link
            v-if="invoice.relatedOrderId || invoice.relatedOrderNo"
            type="primary"
            :underline="false"
            @click.stop="emit('open-order', invoice)"
            title="查看关联采购订单"
          >
            {{ invoice.relatedOrderNo || '查看采购订单' }}
          </el-link>
          <span v-else class="text-gray-400">无关联采购订单</span>
        </el-descriptions-item>
        <el-descriptions-item label="财务审核人">
          {{ invoice.approvedByName || invoice.approvedBy || '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="审核时间">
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
          prop="materialName"
          label="物料/服务"
          min-width="150"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            {{ row.materialName || row.productName || row.description || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="description" label="规格描述" min-width="160" show-overflow-tooltip />
        <el-table-column prop="quantity" label="数量" width="90" align="right" />
        <el-table-column prop="unitPrice" label="单价" width="120" align="right">
          <template #default="scope">
            {{ formatSettlementAmount(scope.row.unitPrice, invoice) }}
          </template>
        </el-table-column>
        <el-table-column prop="amount" label="金额" width="130" align="right">
          <template #default="scope">
            {{ formatSettlementAmount(scope.row.amount, invoice) }}
          </template>
        </el-table-column>
      </el-table>
      <EmptyState v-else description="暂无明细项" :image-size="64" />

      <!-- 付款核销记录（对标 A3 往来数据链） -->
      <InvoiceSettlementHistory
        kind="ap"
        :invoice="invoice"
        :records="invoice.paymentRecords || []"
        :loading="historyLoading"
        :error="historyError"
        @retry="emit('retry-history')"
      />
    </div>

    <!-- 弹窗底部操作栏：所有业务流转均在单据内完成 -->
    <template #footer>
      <div class="dialog-footer flex justify-between items-center w-full">
        <div v-if="invoice.id" :inert="loading" class="footer-left flex items-center gap-2">
          <el-button
            v-if="settlementCurrency(invoice) === 'CNY'"
            v-permission="'finance:ap:view'"
            size="small"
            :icon="Printer"
            @click="emit('print')"
          >
            打印
          </el-button>
          <el-button
            v-if="invoice.voucherId || invoice.voucherNumber"
            type="primary"
            plain
            size="small"
            @click="emit('open-voucher', invoice)"
          >
            查看凭证 ({{ invoice.voucherDisplayNumber || invoice.voucherNumber }})
          </el-button>
        </div>
        <div class="footer-right flex items-center gap-2">
          <div v-if="invoice.id" :inert="loading" style="display: contents">
          <!-- 草稿发票操作：编辑、确认发票、取消发票 -->
          <el-button
            v-if="invoice.status === '草稿'"
            type="primary"
            size="small"
            :loading="saveInvoiceLoading"
            @click="emit('edit', invoice)"
            v-permission="'finance:ap:update'"
          >
            编辑
          </el-button>
          <el-button
            v-if="invoice.status === '草稿'"
            type="success"
            size="small"
            :loading="statusChanging"
            @click="emit('confirm', invoice)"
            v-permission="'finance:ap:approve'"
          >
            确认发票
          </el-button>
          <el-button
            v-if="
              invoice.status === '草稿' ||
              (['已确认', '已逾期'].includes(invoice.status) &&
                Math.abs(Number(invoice.paidAmount || 0)) < 0.005)
            "
            type="warning"
            size="small"
            :loading="statusChanging"
            @click="emit('cancel', invoice)"
            v-permission="'finance:ap:approve'"
          >
            取消发票
          </el-button>

          <!-- 已确认 / 部分付款：付款核销登记 -->
          <el-button
            v-if="
              ['已确认', '部分付款', '已逾期'].includes(invoice.status) &&
              Number(invoice.balanceAmount) > 0
            "
            type="success"
            size="small"
            @click="emit('payment', invoice)"
            v-permission="'finance:ap:pay'"
          >
            记录付款
          </el-button>

          <!-- 红字冲销 / 折让 -->
          <CreditNoteActions
            v-if="['已确认', '部分付款', '已付款'].includes(invoice.status)"
            kind="ap"
            :invoice="invoice"
            @changed="emit('changed')"
          />
          </div>

          <el-button size="small" @click="$emit('update:modelValue', false)">关闭</el-button>
        </div>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { onMounted, onBeforeUnmount } from 'vue';
import { Printer } from '@element-plus/icons-vue';
import { formatSettlementAmount, settlementCurrency } from '../../components/settlementCurrency';
import InvoiceSettlementHistory from '../../components/InvoiceSettlementHistory.vue';
import CreditNoteActions from '../../components/CreditNoteActions.vue';

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false,
  },
  invoice: {
    type: Object,
    default: () => ({}),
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
  loading: {
    type: Boolean,
    default: false,
  },
  historyLoading: {
    type: Boolean,
    default: false,
  },
  historyError: {
    type: String,
    default: '',
  },
  statusChanging: {
    type: Boolean,
    default: false,
  },
  saveInvoiceLoading: {
    type: Boolean,
    default: false,
  },
  getStatusType: {
    type: Function,
    default: () => 'info',
  },
  getStatusText: {
    type: Function,
    default: () => '',
  },
});

const emit = defineEmits([
  'update:modelValue',
  'edit',
  'confirm',
  'cancel',
  'payment',
  'open-voucher',
  'open-order',
  'print',
  'changed',
  'retry-history',
]);

const handleKeydown = (e) => {
  if (!props.modelValue || !props.detailNavigation) return;
  const target = e.target;
  const isInput =
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable);
  if (isInput) return;

  if (e.key === 'PageUp') {
    e.preventDefault();
    if (props.detailNavigation.hasPrevious && !props.loading) {
      props.detailNavigation.previous();
    }
  } else if (e.key === 'PageDown') {
    e.preventDefault();
    if (props.detailNavigation.hasNext && !props.loading) {
      props.detailNavigation.next();
    }
  }
};

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<style scoped>
.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding-right: 28px;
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
  font-size: 12px;
  color: var(--color-text-secondary);
  background: var(--el-fill-color-light, var(--color-bg-hover));
  padding: 2px 8px;
  border-radius: 4px;
}

.invoice-detail-body {
  min-height: 200px;
}

.total-highlight {
  font-size: 14px;
  color: var(--color-primary);
}

.detail-items-table {
  margin-top: 8px;
  margin-bottom: 16px;
}

.entry-nav-group :deep(.el-button) {
  padding: 5px 10px;
}

.dialog-footer {
  padding-top: 10px;
}

.footer-left {
  display: flex;
  align-items: center;
}

.footer-right {
  display: flex;
  align-items: center;
}
</style>
