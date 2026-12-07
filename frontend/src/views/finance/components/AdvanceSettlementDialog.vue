<template>
  <AppDialog
    :model-value="modelValue"
    :title="kind === 'ar' ? '客户预收款登记与核销（2203）' : '供应商预付款登记与核销（1123）'"
    mode="table"
    width="860px"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-tabs v-model="activeTab">
      <el-tab-pane :label="kind === 'ar' ? '待核销预收款' : '待核销预付款'" name="list">
        <div class="toolbar-row">
          <el-button :loading="loadingList" size="small" @click="loadList">刷新列表</el-button>
        </div>
        <el-table v-loading="loadingList" :data="advances" border class="w-full" max-height="360">
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="settlementNumber" label="单据编号" width="150" />
          <el-table-column prop="partnerName" :label="kind === 'ar' ? '客户' : '供应商'" min-width="150" />
          <el-table-column prop="settlementDate" label="日期" width="110" />
          <el-table-column label="原币总额" width="120" align="right">
            <template #default="{ row }">
              {{ row.currencyCode }} {{ Number(row.totalAmount || 0).toFixed(2) }}
            </template>
          </el-table-column>
          <el-table-column label="待核销余额" width="130" align="right">
            <template #default="{ row }">
              <strong>{{ row.currencyCode }} {{ Number(row.unappliedAmount || 0).toFixed(2) }}</strong>
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="120"
            align="left"
            header-align="left"
            class-name="operation-column"
            header-class-name="operation-column-header"
          >
            <template #default="{ row }">
              <div class="table-actions">
                <el-button
                  v-if="Number(row.unappliedAmount) > 0.005"
                  v-permission="applyPermission"
                  type="primary"
                  size="small"
                  @click="openApply(row)"
                >
                  {{ kind === 'ar' ? '冲应收' : '冲应付' }}
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="applyingAdvance" class="apply-panel">
          <div class="apply-panel__title">
            正在使用 <strong>{{ applyingAdvance.settlementNumber }}</strong>（可用
            {{ applyingAdvance.currencyCode }} {{ Number(applyingAdvance.unappliedAmount).toFixed(2) }}）
            {{ kind === 'ar' ? '核销应收发票' : '核销应付发票' }}
          </div>
          <el-form :model="applyForm" label-width="100px" class="mt-sm">
            <el-form-item label="目标发票">
              <el-select
                v-model="applyForm.invoiceId"
                :loading="loadingInvoices"
                placeholder="选择同一客商待核销蓝字发票"
                class="w-full"
                @change="syncApplyMax"
              >
                <el-option
                  v-for="inv in candidateInvoices"
                  :key="inv.id"
                  :value="inv.id"
                  :label="`${inv.invoiceNumber}（未清 ${inv.currencyCode || 'CNY'} ${Number(inv.balanceAmount).toFixed(2)}）`"
                />
              </el-select>
            </el-form-item>
            <el-form-item label="核销日期">
              <el-date-picker v-model="applyForm.applyDate" type="date" value-format="YYYY-MM-DD" class="w-full" />
            </el-form-item>
            <el-form-item label="核销金额">
              <el-input-number v-model="applyForm.amount" :min="0.01" :precision="2" class="w-full" />
            </el-form-item>
            <div class="apply-panel__actions">
              <el-button @click="applyingAdvance = null">取消</el-button>
              <el-button type="primary" :loading="savingApply" @click="submitApply">
                确认生成转账核销凭证
              </el-button>
            </div>
          </el-form>
        </div>
      </el-tab-pane>

      <el-tab-pane
        v-if="canCreateAdvance"
        :label="kind === 'ar' ? '登记新预收款' : '登记新预付款'"
        name="create"
      >
        <el-form ref="createFormRef" :model="createForm" label-width="110px">
          <el-form-item :label="kind === 'ar' ? '客户' : '供应商'" required>
            <el-select v-model="createForm.partnerId" filterable placeholder="请选择客商" class="w-full">
              <el-option
                v-for="p in partners"
                :key="p.id"
                :value="p.id"
                :label="p.name"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="业务日期" required>
            <el-date-picker v-model="createForm.date" type="date" value-format="YYYY-MM-DD" class="w-full" />
          </el-form-item>
          <el-form-item label="币种">
            <el-select v-model="createForm.currencyCode" class="w-full" @change="handleCurrencyChange">
              <el-option label="人民币 (CNY)" value="CNY" />
              <el-option label="美元 (USD)" value="USD" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="createForm.currencyCode !== 'CNY'" label="入账汇率" required>
            <el-input-number v-model="createForm.exchangeRate" :min="0.0001" :precision="4" class="w-full" />
          </el-form-item>
          <el-form-item label="收付银行账户" required>
            <el-select v-model="createForm.bankAccountId" placeholder="请选择同币种银行账户" class="w-full">
              <el-option
                v-for="acc in filteredBanks"
                :key="acc.id"
                :value="acc.id"
                :label="`${acc.bankName || ''} ${acc.accountName} (${acc.currencyCode || 'CNY'})`"
              />
            </el-select>
          </el-form-item>
          <el-form-item :label="kind === 'ar' ? '预收金额' : '预付金额'" required>
            <el-input-number v-model="createForm.amount" :min="0.01" :precision="2" class="w-full" />
          </el-form-item>
          <el-form-item label="备注">
            <el-input v-model="createForm.notes" type="textarea" placeholder="填写关联销售/采购合同说明" />
          </el-form-item>
          <div class="apply-panel__actions">
            <el-button type="primary" :loading="savingCreate" @click="submitCreate">
              {{ kind === 'ar' ? '确认登记预收款并记账' : '确认登记预付款并记账' }}
            </el-button>
          </div>
        </el-form>
      </el-tab-pane>
    </el-tabs>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { financeApi } from '@/api/finance';
import { parseListData } from '@/utils/responseParser';
import { formatLocalDate } from '@/utils/format';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { useAuthStore } from '@/stores/auth';
import { loadSettlementBankAccounts } from './loadSettlementBankAccounts';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  kind: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue', 'changed']);
const authStore = useAuthStore();

const activeTab = ref('list');
const loadingList = ref(false);
const advances = ref([]);
const partners = ref([]);
const banks = ref([]);

const applyPermission = computed(() =>
  props.kind === 'ar'
    ? ['finance:ar:approve', 'finance:ar:update', 'finance:ar:receive']
    : ['finance:ap:approve', 'finance:ap:update', 'finance:ap:pay']
);
const canCreateAdvance = computed(() => {
  const code = props.kind === 'ar' ? 'finance:ar:receive' : 'finance:ap:pay';
  return typeof authStore.hasPermission === 'function' ? authStore.hasPermission(code) : true;
});

const createForm = reactive({
  partnerId: null,
  date: formatLocalDate(new Date()),
  currencyCode: 'CNY',
  exchangeRate: 1,
  bankAccountId: null,
  amount: 0,
  notes: '',
});
const savingCreate = ref(false);

const applyingAdvance = ref(null);
const candidateInvoices = ref([]);
const loadingInvoices = ref(false);
const savingApply = ref(false);
const applyForm = reactive({
  invoiceId: null,
  applyDate: formatLocalDate(new Date()),
  amount: 0,
});

const filteredBanks = computed(() =>
  banks.value.filter(
    (b) => String(b.currencyCode || 'CNY').toUpperCase() === createForm.currencyCode
  )
);

const handleCurrencyChange = () => {
  createForm.bankAccountId = null;
  createForm.exchangeRate = createForm.currencyCode === 'CNY' ? 1 : 7.1;
};

const loadList = async () => {
  loadingList.value = true;
  try {
    const res = await financeApi.getAdvances(props.kind, { onlyOpen: 'true' });
    advances.value = parseListData(res, { enableLog: false });
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '加载预收/预付列表失败'));
  } finally {
    loadingList.value = false;
  }
};

const loadOptions = async () => {
  try {
    banks.value = await loadSettlementBankAccounts(financeApi);
  } catch {
    banks.value = [];
  }
  try {
    const partyRes = await financeApi.tax.getPartyOptions({
      type: props.kind === 'ar' ? 'customer' : 'supplier',
    });
    partners.value = parseListData(partyRes, { enableLog: false });
  } catch {
    partners.value = [];
  }
};

const openApply = async (row) => {
  applyingAdvance.value = row;
  applyForm.invoiceId = null;
  applyForm.applyDate = formatLocalDate(new Date());
  applyForm.amount = Number(row.unappliedAmount || 0);
  loadingInvoices.value = true;
  candidateInvoices.value = [];
  try {
    const fn = props.kind === 'ar' ? financeApi.getARInvoices : financeApi.getAPInvoices;
    const res = await fn({
      page: 1,
      pageSize: 100,
      ...(props.kind === 'ar' ? { customerId: row.partnerId } : { supplierId: row.partnerId }),
    });
    const all = parseListData(res, { enableLog: false });
    candidateInvoices.value = all.filter(
      (inv) =>
        Number(inv.totalAmount) > 0 &&
        Number(inv.balanceAmount) > 0 &&
        String(inv.currencyCode || 'CNY').toUpperCase() === String(row.currencyCode || 'CNY').toUpperCase()
    );
    if (candidateInvoices.value.length === 1) {
      applyForm.invoiceId = candidateInvoices.value[0].id;
      syncApplyMax();
    }
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '加载待核销发票失败'));
  } finally {
    loadingInvoices.value = false;
  }
};

const syncApplyMax = () => {
  if (!applyingAdvance.value) return;
  const inv = candidateInvoices.value.find((i) => String(i.id) === String(applyForm.invoiceId));
  const advAvail = Number(applyingAdvance.value.unappliedAmount || 0);
  const invAvail = inv ? Number(inv.balanceAmount || 0) : advAvail;
  applyForm.amount = Math.round(Math.min(advAvail, invAvail) * 100) / 100;
};

const submitApply = async () => {
  if (!applyingAdvance.value || !applyForm.invoiceId || !(applyForm.amount > 0)) {
    ElMessage.warning('请选择目标发票并填写核销金额');
    return;
  }
  savingApply.value = true;
  try {
    await financeApi.applyAdvance(props.kind, applyingAdvance.value.id, {
      invoiceId: applyForm.invoiceId,
      applyDate: applyForm.applyDate,
      amount: applyForm.amount,
    });
    ElMessage.success(props.kind === 'ar' ? '预收冲应收核销完成' : '预付冲应付核销完成');
    applyingAdvance.value = null;
    await loadList();
    emit('changed');
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '核销失败'));
  } finally {
    savingApply.value = false;
  }
};

const submitCreate = async () => {
  if (!createForm.partnerId || !createForm.bankAccountId || !(createForm.amount > 0)) {
    ElMessage.warning('请完整填写客商、银行账户与金额');
    return;
  }
  savingCreate.value = true;
  try {
    await financeApi.createAdvance(props.kind, { ...createForm });
    ElMessage.success(props.kind === 'ar' ? '预收款已登记' : '预付款已登记');
    createForm.amount = 0;
    createForm.notes = '';
    activeTab.value = 'list';
    await loadList();
    emit('changed');
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '登记失败'));
  } finally {
    savingCreate.value = false;
  }
};

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      applyingAdvance.value = null;
      loadList();
      loadOptions();
    }
  }
);
</script>

<style scoped>
.toolbar-row {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 10px;
}

.apply-panel {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.apply-panel__title {
  font-size: 13px;
  color: var(--el-text-color-primary);
  margin-bottom: 10px;
}

.apply-panel__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
