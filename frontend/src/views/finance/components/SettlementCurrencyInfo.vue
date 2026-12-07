<template>
  <el-form-item label="原币币种">
    <span>{{ currency === 'USD' ? '美元 USD' : currency === 'CNY' ? '人民币 CNY' : currency }}</span>
  </el-form-item>
  <el-form-item label="会计凭证">
    <span>收付款登记成功后自动生成</span>
  </el-form-item>
  <el-alert v-if="retryNotice" :title="retryNotice" type="warning" :closable="false" class="mb-md" />
  <template v-if="currency !== 'CNY'">
    <el-form-item label="结算即期汇率" prop="exchangeRate">
      <el-input
        :model-value="exchangeRateValue"
        inputmode="decimal"
        placeholder="输入收付汇当日即期汇率（默认带出发票确认汇率）"
        @update:model-value="emit('update:exchangeRate', $event)"
      >
        <template #prepend>1 {{ currency }} =</template>
        <template #append>CNY</template>
      </el-input>
    </el-form-item>
    <el-form-item label="预计本位金额">
      <div>
        <div>{{ validRate ? formatSettlementAmount(Number(form.amount || 0) * Number(exchangeRateValue)) : '-' }} CNY</div>
        <div class="currency-hint">支持按当日即期汇率结算，与原发票确认汇率的差额将自动计入「财务费用-汇兑损益（660304）」。</div>
      </div>
    </el-form-item>
  </template>
</template>

<script setup>
import { computed } from 'vue'
import { formatSettlementAmount, settlementCurrency } from './settlementCurrency'

const props = defineProps({
  form: { type: Object, required: true },
  exchangeRate: { type: [String, Number], default: undefined },
  retryNotice: String,
})
const emit = defineEmits(['update:exchangeRate'])
const exchangeRateValue = computed(() =>
  props.exchangeRate !== undefined ? props.exchangeRate : props.form?.exchangeRate
)
const currency = computed(() => settlementCurrency(props.form))
const validRate = computed(() => Number.isFinite(Number(exchangeRateValue.value)) && Number(exchangeRateValue.value) > 0)
</script>

<style scoped>
.currency-hint { color: var(--color-text-secondary); font-size: 12px; line-height: 1.5; }
</style>
