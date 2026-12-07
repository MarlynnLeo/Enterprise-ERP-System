<template>
  <AppDialog
    :model-value="modelValue"
    :title="kind === 'ar' ? '客户往来月度对账单' : '供应商往来月度对账单'"
    mode="table"
    width="920px"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form :inline="true" :model="queryForm" class="statement-filter">
      <el-form-item :label="kind === 'ar' ? '对账客户' : '对账供应商'">
        <el-select
          v-model="queryForm.partnerId"
          filterable
          placeholder="请选择客商"
          class="partner-select"
        >
          <el-option v-for="p in partners" :key="p.id" :value="p.id" :label="p.name" />
        </el-select>
      </el-form-item>
      <el-form-item label="币种">
        <el-select v-model="queryForm.currencyCode" class="currency-select">
          <el-option label="CNY" value="CNY" />
          <el-option label="USD" value="USD" />
        </el-select>
      </el-form-item>
      <el-form-item label="起止日期">
        <el-date-picker
          v-model="queryForm.dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          range-separator="至"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
        />
      </el-form-item>
      <el-form-item>
        <el-button type="primary" :loading="loading" @click="fetchStatement">生成对账单</el-button>
        <el-button v-if="statement" @click="printStatement">打印对账函</el-button>
      </el-form-item>
    </el-form>

    <template v-if="statement">
      <el-descriptions :column="4" border size="small" class="mb-md">
        <el-descriptions-item :label="kind === 'ar' ? '客户名称' : '供应商名称'">
          {{ statement.partner?.name }}
        </el-descriptions-item>
        <el-descriptions-item label="期初未结余额">
          {{ statement.currencyCode }} {{ fmt(statement.summary?.openingBalance) }}
        </el-descriptions-item>
        <el-descriptions-item :label="kind === 'ar' ? '本期应收增加' : '本期应付增加'">
          {{ statement.currencyCode }} {{ fmt(statement.summary?.periodInvoiced) }}
        </el-descriptions-item>
        <el-descriptions-item :label="kind === 'ar' ? '本期实收/预收' : '本期实付/预付'">
          {{ statement.currencyCode }} {{ fmt(statement.summary?.periodSettled) }}
        </el-descriptions-item>
        <el-descriptions-item label="对账期间" :span="2">
          {{ statement.period?.startDate }} 至 {{ statement.period?.endDate }}
        </el-descriptions-item>
        <el-descriptions-item label="期末应结余额" :span="2">
          <strong>{{ statement.currencyCode }} {{ fmt(statement.summary?.closingBalance) }}</strong>
        </el-descriptions-item>
      </el-descriptions>

      <el-table :data="statement.lines || []" border max-height="380" class="w-full">
        <el-table-column type="selection" width="45" fixed="left" />
        <el-table-column prop="date" label="业务日期" width="115" />
        <el-table-column prop="docType" label="单据类型" width="110" />
        <el-table-column prop="docNumber" label="单据编号" width="160" />
        <el-table-column :label="kind === 'ar' ? '本期应收' : '本期应付'" width="130" align="right">
          <template #default="{ row }">{{ fmt(row.increaseAmount) }}</template>
        </el-table-column>
        <el-table-column :label="kind === 'ar' ? '本期已收' : '本期已付'" width="130" align="right">
          <template #default="{ row }">{{ fmt(row.settleAmount) }}</template>
        </el-table-column>
        <el-table-column label="逐笔结余" width="135" align="right">
          <template #default="{ row }">
            <strong>{{ fmt(row.runningBalance) }}</strong>
          </template>
        </el-table-column>
        <el-table-column prop="notes" label="备注" min-width="160" show-overflow-tooltip />
      </el-table>
    </template>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { financeApi } from '@/api/finance';
import { parseDataObject, parseListData } from '@/utils/responseParser';
import { formatLocalDate } from '@/utils/format';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { escapeHtml } from '@/utils/htmlSecurity';
import printService from '@/services/printService';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  kind: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue']);

const today = formatLocalDate(new Date());
const monthStart = `${today.slice(0, 7)}-01`;
const queryForm = reactive({
  partnerId: null,
  currencyCode: 'CNY',
  dateRange: [monthStart, today],
});
const partners = ref([]);
const loading = ref(false);
const statement = ref(null);

const fmt = (val) => Number(val || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const loadPartners = async () => {
  try {
    const res = await financeApi.tax.getPartyOptions({
      type: props.kind === 'ar' ? 'customer' : 'supplier',
    });
    partners.value = parseListData(res, { enableLog: false });
  } catch {
    partners.value = [];
  }
};

const fetchStatement = async () => {
  if (!queryForm.partnerId || !Array.isArray(queryForm.dateRange) || queryForm.dateRange.length < 2) {
    ElMessage.warning('请选择客商与起止日期');
    return;
  }
  loading.value = true;
  try {
    const res = await financeApi.getReconciliationStatement(props.kind, {
      partnerId: queryForm.partnerId,
      currencyCode: queryForm.currencyCode,
      startDate: queryForm.dateRange[0],
      endDate: queryForm.dateRange[1],
    });
    statement.value = parseDataObject(res);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '生成对账单失败'));
  } finally {
    loading.value = false;
  }
};

const printStatement = async () => {
  if (!statement.value) return;
  const s = statement.value;
  const title = props.kind === 'ar' ? '客户往来对账单' : '供应商往来对账单';
  const rowsHtml = (s.lines || [])
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.date)}</td><td>${escapeHtml(r.docType)}</td><td>${escapeHtml(r.docNumber)}</td><td style="text-align:right">${escapeHtml(fmt(r.increaseAmount))}</td><td style="text-align:right">${escapeHtml(fmt(r.settleAmount))}</td><td style="text-align:right">${escapeHtml(fmt(r.runningBalance))}</td><td>${escapeHtml(r.notes || '')}</td></tr>`
    )
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title>
    <style>body{font-family:"Microsoft YaHei",sans-serif;font-size:12px;color:#111;padding:12mm}h2{text-align:center;margin:0 0 12px}
    .meta{display:flex;justify-content:space-between;margin-bottom:10px}table{width:100%;border-collapse:collapse}
    th,td{border:1px solid #666;padding:5px 6px}th{background:#f2f2f2}.sign{display:flex;justify-content:space-between;margin-top:28px}</style></head>
    <body><h2>${escapeHtml(title)}</h2>
    <div class="meta"><span>往来单位：${escapeHtml(s.partner?.name || '')}</span><span>期间：${escapeHtml(s.period?.startDate)} 至 ${escapeHtml(s.period?.endDate)}</span><span>币种：${escapeHtml(s.currencyCode)}</span></div>
    <div class="meta"><span>期初余额：${escapeHtml(fmt(s.summary?.openingBalance))}</span><span>本期增加：${escapeHtml(fmt(s.summary?.periodInvoiced))}</span><span>本期结算：${escapeHtml(fmt(s.summary?.periodSettled))}</span><span><strong>期末余额：${escapeHtml(fmt(s.summary?.closingBalance))}</strong></span></div>
    <table><thead><tr><th>日期</th><th>类型</th><th>单据编号</th><th>本期增加</th><th>本期结算</th><th>结余</th><th>备注</th></tr></thead><tbody>${rowsHtml}</tbody></table>
    <div class="sign"><span>发出单位签章：__________________</span><span>对方确认签章：__________________</span></div></body></html>`;
  await printService.printDocument(html);
};

watch(
  () => props.modelValue,
  (visible) => {
    if (visible && !partners.value.length) {
      loadPartners();
    }
  }
);
</script>

<style scoped>
.statement-filter {
  margin-bottom: 12px;
}

.partner-select {
  width: 220px;
}

.currency-select {
  width: 100px;
}
</style>
