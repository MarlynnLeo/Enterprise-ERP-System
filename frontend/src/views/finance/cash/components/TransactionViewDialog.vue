<template>
    <AppDialog
      v-model="dialogOpen"
      title="银行流水详情"
      :detail-navigation="navigation"
      mode="view"
      content-width="wide"
      width="820px"
    >
      <template #header>
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">银行流水详情</span>
            <span
              v-if="currentIndex >= 0 && totalCount > 0"
              class="dialog-page-tag"
            >
              第 {{ currentIndex + 1 }} / {{ totalCount }} 笔
            </span>
            <el-tag :type="getAuditStatusType(currentTransaction.status)" size="small">
              {{ getAuditStatusText(currentTransaction.status) }}
            </el-tag>
          </div>
        </div>
      </template>

      <div class="transaction-detail-header">
        <div class="detail-item">
          <span class="label">交易日期：</span>
          <span class="value">{{ formatDate(currentTransaction.transactionDate) }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易单号：</span>
          <span class="value">{{ currentTransaction.transactionNumber || '-' }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易账户：</span>
          <span class="value">{{ currentTransaction.accountName || '-' }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易类型：</span>
          <el-tag
            :type="
              currentTransaction.type === 'income'
                ? 'success'
                : currentTransaction.type === 'expense'
                  ? 'danger'
                  : 'info'
            "
            size="small"
          >
            {{ getTransactionTypeText(currentTransaction.type, bankConfig) }}
          </el-tag>
        </div>
      </div>

      <el-descriptions :column="2" border class="mt-20">
        <el-descriptions-item label="交易金额">
          <span
            :class="
              currentTransaction.type === 'income'
                ? 'positive-value'
                : currentTransaction.type === 'expense'
                  ? 'negative-value'
                  : ''
            "
          >
            {{ formatCurrency(currentTransaction.amount) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="交易对方">{{
          currentTransaction.relatedParty || currentTransaction.counterparty || '-'
        }}</el-descriptions-item>
        <el-descriptions-item label="交易分类">{{
          getCategoryDisplayText(currentTransaction.category, bankConfig)
        }}</el-descriptions-item>
        <el-descriptions-item label="支付方式">{{
          getPaymentMethodDisplayText(currentTransaction.paymentMethod, bankConfig)
        }}</el-descriptions-item>
        <el-descriptions-item label="参考号">{{
          currentTransaction.referenceNumber || '-'
        }}</el-descriptions-item>
        <el-descriptions-item label="关联发票">
          <el-link
            v-if="currentTransaction.relatedInvoiceId"
            type="primary"
            @click="emit('jump-invoice', currentTransaction)"
          >
            {{ currentTransaction.relatedInvoiceNumber || '查看关联发票' }}
          </el-link>
          <span v-else>-</span>
        </el-descriptions-item>
        <el-descriptions-item label="对账状态">
          <el-tag :type="currentTransaction.isReconciled ? 'success' : 'info'" size="small">
            {{ currentTransaction.isReconciled ? '已对账' : '未对账' }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="审核状态">
          <el-tag :type="getAuditStatusType(currentTransaction.status)" size="small">
            {{ getAuditStatusText(currentTransaction.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="交易描述" :span="2">{{
          currentTransaction.description || '-'
        }}</el-descriptions-item>
      </el-descriptions>

      <template #footer>
        <div class="dialog-footer flex justify-between items-center w-full">
          <div class="footer-left flex items-center gap-2">
            <el-button
              v-permission="'finance:cash:view'"
              size="small"
              :icon="Printer"
              @click="emit('print')"
            >
              打印
            </el-button>
            <el-button
              v-if="currentTransaction.relatedInvoiceId"
              type="primary"
              plain
              size="small"
              @click="emit('jump-invoice', currentTransaction)"
            >
              查看发票
            </el-button>
          </div>
          <div class="footer-right flex items-center gap-2">
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
              v-permission="'finance:cash:update'"
              size="small"
              type="warning"
              :icon="Edit"
              :disabled="actionPending"
              @click="emit('edit', currentTransaction)"
            >
              编辑
            </el-button>
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
              v-permission="'finance:cash:update'"
              size="small"
              type="success"
              :icon="Promotion"
              :disabled="actionPending"
              @click="emit('submit-audit', currentTransaction)"
            >
              提交审核
            </el-button>
            <el-button
              v-if="
                currentTransaction.status === 'pending' || currentTransaction.status === 'reviewed'
              "
              v-permission="'finance:cash:approve'"
              size="small"
              type="info"
              :icon="Check"
              :disabled="actionPending"
              @click="emit('audit', currentTransaction)"
            >
              审核
            </el-button>
            <el-button
              v-if="canVoidTransaction(currentTransaction)"
              v-permission="'finance:cash:approve'"
              size="small"
              type="danger"
              :loading="actionPending"
              @click="emit('void', currentTransaction)"
            >
              作废冲销
            </el-button>
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
              v-permission="'finance:cash:delete'"
              size="small"
              type="danger"
              :icon="Delete"
              :disabled="actionPending"
              @click="emit('delete', currentTransaction)"
            >
              删除
            </el-button>
            <el-button size="small" @click="dialogOpen = false">关闭</el-button>
          </div>
        </div>
      </template>
    </AppDialog>
</template>

<script setup>
import { computed } from 'vue'
import { Edit, Promotion, Check, Delete, Printer } from '@element-plus/icons-vue'
import { formatDisplayDate as formatDate } from '@/utils/format'
import {
  formatCurrency,
  getTransactionTypeText,
  getCategoryDisplayText,
  getPaymentMethodDisplayText,
  getAuditStatusType,
  getAuditStatusText,
  canVoidTransaction,
} from '../composables/transactionHelpers'

const props = defineProps({
  visible: { type: Boolean, default: false },
  navigation: { type: Object, default: () => ({}) },
  currentTransaction: { type: Object, default: () => ({}) },
  currentIndex: { type: Number, default: -1 },
  totalCount: { type: Number, default: 0 },
  actionPending: { type: Boolean, default: false },
  bankConfig: { type: Object, default: () => ({}) },
})

const emit = defineEmits([
  'update:visible',
  'print',
  'jump-invoice',
  'edit',
  'submit-audit',
  'audit',
  'void',
  'delete',
])

const dialogOpen = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val),
})
</script>
<style scoped src="../transactions.css"></style>
