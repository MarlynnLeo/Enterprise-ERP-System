<!--
/**
 * InvoiceFormDialog.vue
 * @description 新增/编辑发票表单对话框
 * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <AppDialog :show-close="!saveLoading" :close-on-press-escape="!saveLoading" :close-on-click-modal="!saveLoading"
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    :title="title"
    mode="form"
    width="700px"
  >
    <el-form :disabled="saveLoading" :model="editableForm" :rules="invoiceRules" ref="invoiceFormRef" label-width="110px">
      <!-- 第一行：发票编号 + 客户（这里客户用下拉，但因为很重要所以放第一行） -->
      <el-row :gutter="20">
        <el-col :span="12">
          <el-form-item label="发票编号" prop="invoiceNumber">
            <el-input v-model="editableForm.invoiceNumber" placeholder="系统自动生成" disabled></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="客户" prop="customerId">
            <el-select v-model="editableForm.customerId" placeholder="请选择客户" filterable remote :remote-method="query => $emit('customer-search', query)" :loading="customerLoading" class="w-full">
              <el-option
                v-for="customer in customerOptions"
                :key="customer.id"
                :label="customer.name"
                :value="customer.id"
              ></el-option>
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <el-row v-if="!editableForm.id" :gutter="20">
        <el-col :span="24">
          <el-form-item label="关联销售订单">
            <el-select
              v-model="editableForm.sourceId"
              placeholder="可选：选择销售订单自动带出客户与商品明细"
              clearable
              filterable
              remote
              :remote-method="query => $emit('sales-order-search', query)"
              :loading="salesOrderLoading"
              class="w-full"
              @change="val => $emit('sales-order-select', val)"
            >
              <el-option
                v-for="order in salesOrderOptions"
                :key="order.id"
                :label="[order.orderNo, order.customerName].filter(Boolean).join(' - ')"
                :value="order.id"
              />
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 第二行：开票日期 + 到期日期 -->
      <el-row :gutter="20">
        <el-col :span="12">
          <el-form-item label="开票日期" prop="invoiceDate">
            <el-date-picker
              v-model="editableForm.invoiceDate"
              type="date"
              placeholder="选择开票日期"
              format="YYYY-MM-DD"
              value-format="YYYY-MM-DD"
              class="w-full"
              @change="() => invoiceFormRef?.validateField?.('dueDate')?.catch?.(() => {})"
            ></el-date-picker>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="到期日期" prop="dueDate">
            <el-date-picker
              v-model="editableForm.dueDate"
              type="date"
              placeholder="选择到期日期"
              format="YYYY-MM-DD"
              value-format="YYYY-MM-DD"
              class="w-full"
            ></el-date-picker>
          </el-form-item>
        </el-col>
      </el-row>

      <InvoiceCurrencyFields :form="editableForm" />
      <!-- 发票明细项 -->
      <el-form-item label="发票明细" prop="items" class="invoice-items-form-item">
        <div class="invoice-items w-full">
          <div class="details-table-container">
          <el-table :data="editableForm.items" border size="small" class="w-full">
            <el-table-column label="商品/服务" width="140">
              <template #default="scope">
                <el-select v-model="scope.row.productId" placeholder="输入商品编码或名称" filterable remote :remote-method="query => $emit('product-search', query)" :loading="productLoading" size="small" class="w-full" @change="() => handleProductChange(scope.row)">
                  <el-option
                    v-for="product in productOptions"
                    :key="product.id"
                    :label="[product.code, product.name].filter(Boolean).join(' - ')"
                    :value="product.id"
                  ></el-option>
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="描述" width="120">
              <template #default="scope">
                <el-input v-model="scope.row.description" placeholder="描述" size="small"></el-input>
              </template>
            </el-table-column>
            <el-table-column label="数量" width="80">
              <template #default="scope">
                <el-input v-model="scope.row.quantity" placeholder="数量" size="small" @input="calculateItemAmount(scope.row)"></el-input>
              </template>
            </el-table-column>
            <el-table-column label="单价" width="90">
              <template #default="scope">
                <el-input v-model="scope.row.unitPrice" placeholder="单价" size="small" @input="calculateItemAmount(scope.row)"></el-input>
              </template>
            </el-table-column>
            <el-table-column label="金额" width="100">
              <template #default="scope">
                {{ formatSettlementAmount(scope.row.amount, editableForm) }}
              </template>
            </el-table-column>
            <el-table-column label="操作" min-width="60" :resizable="false" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="scope">
                <el-button
                  type="danger"
                  size="small"
                  @click="removeInvoiceItem(scope.$index)"
                  v-permission="editableForm.id ? 'finance:ar:update' : 'finance:ar:create'"
                  class="py-4">
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div class="add-item mt-10">
          <el-button v-permission="editableForm.id ? 'finance:ar:update' : 'finance:ar:create'" type="primary" size="small" @click="addInvoiceItem">添加明细项</el-button>
        </div>
        </div>
      </el-form-item>

      <!-- 税率和总计 -->
      <div class="invoice-total invoice-total-box">
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="税率" label-width="60px">
              <el-select v-model="editableForm.taxRate" placeholder="税率" size="small" class="w-full">
                <el-option
                  v-for="rate in vatRateOptions"
                  :key="rate"
                  :label="financeStore.formatTaxRate(rate)"
                  :value="rate"
                />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="16">
            <div class="flex-col pt-4">
              <div class="flex-between text-md">
                <span>小计：</span>
                <span>{{ formatSettlementAmount(subtotalAmount, editableForm) }}</span>
              </div>
              <div class="flex-between text-md">
                <span>税额：</span>
                <span>{{ formatSettlementAmount(taxAmount, editableForm) }}</span>
              </div>
              <div class="total-line-primary">
                <span>总计：</span>
                <span>{{ formatSettlementAmount(totalAmount, editableForm) }}</span>
              </div>
            </div>
          </el-col>
        </el-row>
      </div>

      <el-form-item label="备注" label-width="60px" class="mt-md">
        <el-input
          v-model="editableForm.notes"
          type="textarea"
          :rows="2"
          placeholder="请输入备注信息"
        ></el-input>
      </el-form-item>
    </el-form>
    <template #footer>
      <span class="dialog-footer">
        <el-button :disabled="saveLoading" @click="$emit('update:modelValue', false)">取消</el-button>
        <el-button v-permission="editableForm.id ? 'finance:ar:update' : 'finance:ar:create'" type="primary" @click="$emit('save')" :loading="saveLoading">确认</el-button>
      </span>
    </template>
    </AppDialog>
</template>

<script setup>
import InvoiceCurrencyFields from '../../components/InvoiceCurrencyFields.vue'
import { invoiceCurrencyRules } from '../../components/invoiceCurrency'
import { computed, ref } from 'vue'
import { formatSettlementAmount } from '../../components/settlementCurrency'
import { useFinanceStore } from '@/stores/finance'
import { storeToRefs } from 'pinia'

const financeStore = useFinanceStore()
const { vatRateOptions } = storeToRefs(financeStore)

const props = defineProps({
  modelValue: {
    type: Boolean,
    default: false
  },
  title: {
    type: String,
    default: '新增销售发票'
  },
  form: {
    type: Object,
    required: true
  },
  customerOptions: {
    type: Array,
    default: () => []
  },
  productOptions: {
    type: Array,
    default: () => []
  },
  salesOrderOptions: {
    type: Array,
    default: () => []
  },
  customerLoading: Boolean,
  productLoading: Boolean,
  salesOrderLoading: Boolean,
  saveLoading: {
    type: Boolean,
    default: false
  }
})

defineEmits(['update:modelValue', 'save', 'customer-search', 'product-search', 'sales-order-search', 'sales-order-select'])

const editableForm = computed(() => props.form)
const invoiceFormRef = ref(null)

// 表单验证规则
const invoiceRules = {
  ...invoiceCurrencyRules(() => editableForm.value),
  customerId: [
    { required: true, message: '请选择客户', trigger: 'change' }
  ],
  invoiceDate: [
    { required: true, message: '请选择开票日期', trigger: 'change' }
  ],
  dueDate: [
    { required: true, message: '请选择到期日期', trigger: 'change' },
    {
      validator: (_rule, value, callback) => {
        if (value && editableForm.value.invoiceDate && value < editableForm.value.invoiceDate) {
          return callback(new Error('到期日期不能早于开票日期'))
        }
        callback()
      },
      trigger: 'change'
    }
  ],
  items: [
    {
      validator: (_rule, value, callback) => {
        if (!Array.isArray(value) || value.length === 0) {
          return callback(new Error('请至少添加一个发票明细项'))
        }
        if (
          value.some(
            item =>
              !Number.isInteger(Number(item.productId)) ||
              Number(item.productId) <= 0 ||
              !Number.isFinite(Number(item.quantity)) ||
              Number(item.quantity) <= 0 ||
              !Number.isFinite(Number(item.unitPrice)) ||
              Number(item.unitPrice) <= 0
          )
        ) {
          return callback(new Error('请确保所有明细项的产品、数量和单价都已填写完整'))
        }
        callback(totalAmount.value > 0 ? undefined : new Error('价税合计必须大于0'))
      },
      trigger: 'change'
    }
  ]
}

// 计算单项金额（整数化精度控制，避免浮点误差）
const calculateItemAmount = (item) => {
  const quantity = parseFloat(item.quantity) || 0
  const unitPrice = parseFloat(item.unitPrice) || 0
  item.amount = Math.round(quantity * unitPrice * 100) / 100
}

// 计算小计（整数化累加，避免多行累计误差放大）
const subtotalAmount = computed(() => {
  const totalCents = editableForm.value.items.reduce((sum, item) => sum + Math.round((item.amount || 0) * 100), 0)
  return totalCents / 100
})

// 计算税额
const taxAmount = computed(() => {
  return Math.round(subtotalAmount.value * editableForm.value.taxRate * 100) / 100
})

// 计算总计
const totalAmount = computed(() => {
  return Math.round((subtotalAmount.value + taxAmount.value) * 100) / 100
})

const calculateSubtotal = () => subtotalAmount.value
const calculateTax = () => taxAmount.value
const calculateTotal = () => totalAmount.value

// 添加发票明细项
const addInvoiceItem = () => {
  editableForm.value.items.push({
    productId: null,
    description: '',
    quantity: 1,
    unitPrice: 0,
    amount: 0
  })
}

// 监听产品ID变化，自动填充单价
const handleProductChange = (item) => {
  if (item.productId) {
    const selectedProduct = props.productOptions.find(p => p.id === item.productId)
    if (selectedProduct) {
      item.unitPrice = editableForm.value.currencyCode === 'USD' ? 0 : selectedProduct.price || 0
      item.description = selectedProduct.description || ''
      calculateItemAmount(item)
    }
  }
}

// 移除发票明细项
const removeInvoiceItem = (index) => {
  editableForm.value.items.splice(index, 1)
}

// 暴露方法和计算函数供父组件调用
defineExpose({
  validate: callback => invoiceFormRef.value?.validate(callback),
  clearValidate: () => invoiceFormRef.value?.clearValidate(),
  calculateTotal,
  calculateSubtotal,
  calculateTax
})
</script>

<style scoped>
.invoice-items {
  margin-bottom: var(--spacing-lg);
}
.invoice-items h3 {
  margin-bottom: 10px;
}
.invoice-items .details-table-container {
  width: 100%;
  overflow-x: auto;
}
.invoice-items .el-table {
  min-width: 650px;
}
.add-item {
  margin-top: 10px;
  display: flex;
  justify-content: center;
}
.invoice-total {
  margin: 20px 0;
}
.invoice-items .details-table-container {
  width: 100%;
  overflow-x: auto;
}
.invoice-items .el-table {
  min-width: 550px;
}
/* 对话框自适应高度 */
/* 移除操作列右侧空白 */
.invoice-items :deep(.el-table__body-wrapper .el-table__cell:last-child) {
  padding-right: 8px;
}
.invoice-items :deep(.el-table__header-wrapper .el-table__cell:last-child) {
  padding-right: 8px;
}
</style>
