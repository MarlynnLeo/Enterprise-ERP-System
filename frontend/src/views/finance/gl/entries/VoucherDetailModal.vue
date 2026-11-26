<template>
  <AppDialog
    :model-value="modelValue"
    :title="dialogTitle"
    mode="view"
    width="960px"
    :loading="loading"
    @update:model-value="val => emit('update:modelValue', val)"
  >
    <div :aria-busy="loading" class="voucher-detail-modal-body">
      <div v-if="error" class="voucher-error-state py-4 text-center">
        <el-alert :title="error" type="error" show-icon :closable="false" />
        <div class="mt-3">
          <el-button type="primary" size="small" @click="fetchVoucherDetail">重新加载</el-button>
        </div>
      </div>
      <div v-else-if="entry && entry.id">
        <!-- 顶部工具栏 -->
        <div class="voucher-modal-toolbar mb-3 flex items-center justify-between bg-gray-50 p-2.5 rounded border border-gray-200">
          <div class="toolbar-left flex items-center gap-2">
            <span class="text-sm font-semibold text-gray-700">
              凭证编号: <span class="text-primary-600">{{ entry.entryNumber }}</span>
            </span>
            <el-tag :type="entry.isPosted ? 'success' : 'warning'" size="small">
              {{ entry.isPosted ? '已记账' : '未记账' }}
            </el-tag>
            <el-tag v-if="entry.isReversed" type="danger" size="small">
              已冲销
            </el-tag>
          </div>
          <div class="toolbar-right flex items-center gap-2">
            <el-button
              type="primary"
              plain
              size="small"
              :icon="Notebook"
              :disabled="loading || !entry?.id || !items[0]?.accountId"
              @click="openSubLedger"
            >
              明细账簿
            </el-button>
            <el-button
              type="primary"
              size="small"
              :icon="Printer"
              :loading="printLoading"
              :disabled="loading || !!error || !entry?.id"
              @click="handlePrint"
            >
              打印凭证
            </el-button>
          </div>
        </div>

        <!-- 凭证主单据票面 -->
        <EntryVoucherSheet
          :entry="entry"
          :items="items"
        />
      </div>
      <div v-else class="text-gray-400 text-center py-8">
        暂无凭证数据
      </div>
    </div>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Notebook, Printer } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { formatDate } from '@/utils/helpers/dateUtils';
import { formatDocumentType } from './voucherPresentation';
import printService from '@/services/printService';
import { appendVoucherPrintAudit } from './voucherPrintAudit';
import { buildVoucherLedgerTarget } from './ledgerNavigation';
import EntryVoucherSheet from './EntryVoucherSheet.vue';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false,
  },
  voucherId: {
    type: [Number, String],
    default: null,
  },
});

const emit = defineEmits(['update:modelValue']);
const router = useRouter();

const loading = ref(false);
const printLoading = ref(false);
const error = ref('');
const entry = ref(null);
const items = ref([]);
const detailRequests = usePageRequestScope({ onLeave: () => {
  loading.value = false;
  printLoading.value = false;
  emit('update:modelValue', false);
} });

const dialogTitle = computed(() => {
  if (!entry.value?.id) return '记账凭证详情';
  const prefix = entry.value.voucherWord && entry.value.voucherNumber
    ? `${entry.value.voucherWord}-${entry.value.voucherNumber}`
    : (entry.value.entryNumber || '');
  return `记账凭证详情 - ${prefix}`;
});

const normalizeEntry = (raw) => {
  if (!raw) return {};
  return {
    ...raw,
    entryDate: formatDate(raw.entryDate),
    postingDate: formatDate(raw.postingDate),
    documentTypeLabel: raw.documentTypeLabel || formatDocumentType(raw.documentType),
    entryNumber: raw.entryNumber
      || (raw.voucherWord && raw.voucherNumber ? `${raw.voucherWord}-${raw.voucherNumber}` : raw.id),
  };
};

const fetchVoucherDetail = async () => {
  const id = props.voucherId;
  const isCurrent = detailRequests.start('voucher');
  if (!props.modelValue || !id || !isCurrent()) {
    entry.value = null;
    items.value = [];
    return;
  }

  if (String(entry.value?.id ?? '') !== String(id)) {
    entry.value = null;
    items.value = [];
  }

  loading.value = true;
  error.value = '';
  try {
    const res = await financeApi.getEntry(id);
    if (!isCurrent()) return;
    const data = res.data?.entry ?? res.data;
    if (!data?.id || String(data.id) !== String(id)) {
      throw new Error('未获取到有效凭证数据');
    }
    let rawItems = data.items;
    if (!rawItems) {
      const itemsRes = await financeApi.getEntryItems(id);
      if (!isCurrent()) return;
      rawItems = itemsRes.data || [];
    }
    entry.value = normalizeEntry(data);
    items.value = Array.isArray(rawItems) ? rawItems : [];
  } catch (err) {
    if (!isCurrent()) return;
    console.error('获取凭证失败:', err);
    const message = err.message || '加载凭证明细失败，请重试';
    if (entry.value?.id) ElMessage.error(message);
    else error.value = message;
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

watch(
  () => [props.modelValue, props.voucherId],
  ([visible, id], previous = []) => {
    const [, prevId] = Array.isArray(previous) ? previous : [];
    detailRequests.start('voucher');
    detailRequests.start('print');
    printLoading.value = false;
    if (String(id ?? '') !== String(prevId ?? '')) {
      entry.value = null;
      items.value = [];
      error.value = '';
    }
    if (visible && id) {
      fetchVoucherDetail();
    } else if (!visible) {
      error.value = '';
      loading.value = false;
    }
  },
  { immediate: true, flush: 'sync' }
);

// 穿透科目明细账
const openSubLedger = () => {
  if (loading.value || !entry.value?.id) return;
  const firstItem = items.value[0];
  const target = buildVoucherLedgerTarget(firstItem, { entryDate: entry.value.entryDate });
  if (!target) return;
  emit('update:modelValue', false);
  router.push(target);
};

// 打印凭证
const handlePrint = async () => {
  if (loading.value || printLoading.value || !entry.value?.id) return;
  const isCurrent = detailRequests.start('print');
  if (!isCurrent()) return;
  printLoading.value = true;
  try {
    const e = entry.value;
    const its = items.value;
    const html = await printService.generateByDefaultTemplate('finance', 'gl_voucher', {
      entry_number: e.entryNumber || '',
      document_no: e.entryNumber || '',
      entry_date: e.entryDate || '',
      posting_date: e.postingDate || '',
      document_type: e.documentTypeLabel || '',
      voucher_word: e.voucherWord || '',
      voucher_number: e.voucherNumber || '',
      attachment_count: e.attachmentCount ?? 0,
      description: e.description || '',
      prepared_by: e.createdBy || '',
      creator_name: e.createdBy || '',
      approved_by: e.approverName || '',
      approver_name: e.approverName || '',
      posted_by: e.postedBy || '',
      print_time: new Date().toLocaleString(),
      items: its.map((item, index) => ({
        index: index + 1,
        account_code: item.accountCode || '',
        account_name: item.accountName || '',
        description: item.description || '',
        debit_amount: item.debitAmount != null ? Number(item.debitAmount).toFixed(2) : '',
        credit_amount: item.creditAmount != null ? Number(item.creditAmount).toFixed(2) : '',
      })),
      total_debit: (e.totalDebit != null ? Number(e.totalDebit) : its.reduce((s, it) => s + (Number(it.debitAmount) || 0), 0)).toFixed(2),
      total_credit: (e.totalCredit != null ? Number(e.totalCredit) : its.reduce((s, it) => s + (Number(it.creditAmount) || 0), 0)).toFixed(2),
    });
    if (isCurrent()) await printService.previewDocument(appendVoucherPrintAudit(html, e, its));
  } catch (err) {
    if (!isCurrent()) return;
    console.error('打印凭证失败:', err);
    ElMessage.error('打印凭证失败');
  } finally {
    if (isCurrent()) printLoading.value = false;
  }
};
</script>

<style scoped>
.voucher-detail-modal-body {
  min-height: 240px;
}
.voucher-modal-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
}
.toolbar-left,
.toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.toolbar-left > span { overflow-wrap: anywhere; }
</style>
