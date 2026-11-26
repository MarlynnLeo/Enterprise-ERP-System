<template>
  <AppDialog
    :model-value="modelValue"
    @update:model-value="handleVisibilityChange"
    :title="title"
    :mode="readonly ? 'view' : 'form'"
    width="600px"
    :detail-navigation="readonly ? detailNavigation : null"
    :detail-source="readonly ? detailSource : null"
    :detail-record="readonly ? editData : null"
    :detail-loading="detailLoading"
    :show-close="!submitting"
    :close-on-click-modal="!submitting"
    :close-on-press-escape="!submitting"
    @close="handleClose"
    @closed="!modelValue && resetForm()"
  >
    <el-descriptions v-if="readonly" :column="2" border>
      <el-descriptions-item label="客户编码">{{ form.code || '-' }}</el-descriptions-item>
      <el-descriptions-item label="客户名称">{{ form.name || '-' }}</el-descriptions-item>
      <el-descriptions-item label="客户类型">{{ customerTypeText }}</el-descriptions-item>
      <el-descriptions-item label="联系人">{{ form.contactPerson || '-' }}</el-descriptions-item>
      <el-descriptions-item label="联系电话">{{ form.contactPhone || '-' }}</el-descriptions-item>
      <el-descriptions-item label="电子邮箱">{{ form.email || '-' }}</el-descriptions-item>
      <el-descriptions-item label="信用额度">{{ form.creditLimit ?? '-' }}</el-descriptions-item>
      <el-descriptions-item label="收款账期">{{ form.paymentTermDays != null ? `${form.paymentTermDays} 天` : '-' }}</el-descriptions-item>
      <el-descriptions-item label="状态">
        <el-tag :type="form.status === 1 ? 'success' : 'danger'">
          {{ form.status === 1 ? '启用' : '禁用' }}
        </el-tag>
      </el-descriptions-item>
      <el-descriptions-item label="地址" :span="2">{{ form.address || '-' }}</el-descriptions-item>
      <el-descriptions-item label="备注" :span="2">{{ form.remark || '-' }}</el-descriptions-item>
    </el-descriptions>
    <el-form v-else :model="form" :disabled="submitting" :rules="rules" ref="formRef" label-width="100px">
      <el-form-item label="客户编码" prop="code">
        <el-input v-model="form.code" placeholder="请输入客户编码（如：C0001）" :disabled="readonly || isEdit">
          <template #append v-if="!isEdit">
            <el-button @click="generateCode">自动生成</el-button>
          </template>
        </el-input>
      </el-form-item>
      <el-form-item label="客户名称" prop="name">
        <el-input v-model="form.name" placeholder="请输入客户名称"></el-input>
      </el-form-item>
      <el-form-item label="客户类型" prop="customerType">
        <el-select v-model="form.customerType" placeholder="请选择客户类型" class="w-full">
          <el-option label="直销客户" value="direct"></el-option>
          <el-option label="经销商" value="distributor"></el-option>
          <el-option label="零售客户" value="retail"></el-option>
        </el-select>
      </el-form-item>
      <el-form-item label="联系人" prop="contactPerson">
        <el-input v-model="form.contactPerson" placeholder="请输入联系人"></el-input>
      </el-form-item>
      <el-form-item label="联系电话" prop="contactPhone">
        <el-input v-model="form.contactPhone" placeholder="请输入联系电话"></el-input>
      </el-form-item>
      <el-form-item label="电子邮箱" prop="email">
        <el-input v-model="form.email" placeholder="请输入电子邮箱"></el-input>
      </el-form-item>
      <el-form-item v-if="canMaintainCredit" label="信用额度" prop="creditLimit">
        <el-input-number v-model="form.creditLimit" :min="0" :precision="2" :step="100" placeholder="请输入信用额度"></el-input-number>
      </el-form-item>
      <el-form-item label="收款账期(天)" prop="paymentTermDays">
        <el-input-number
          v-model="form.paymentTermDays"
          :min="0"
          :max="3650"
          :step="1"
          controls-position="right"
          class="w-full"
          placeholder="默认 30 天"
        />
      </el-form-item>
      <el-form-item label="地址">
        <el-input v-model="form.address" type="textarea" :rows="2" placeholder="请输入地址"></el-input>
      </el-form-item>
      <el-form-item label="状态">
        <el-radio-group v-model="form.status">
          <el-radio :value="1">启用</el-radio>
          <el-radio :value="0">禁用</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="备注">
        <el-input v-model="form.remark" type="textarea" :rows="3" placeholder="请输入备注"></el-input>
      </el-form-item>
    </el-form>
    <template #footer>
      <span class="dialog-footer">
        <el-button :disabled="submitting" @click="handleClose">{{ readonly ? '关闭' : '取消' }}</el-button>
        <el-button v-if="!readonly" type="primary" @click="submitForm" :loading="submitting">确定</el-button>
      </span>
    </template>
    </AppDialog>
</template>

<script setup>
import { ref, reactive, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { baseDataApi } from '@/api/baseData'
import { parsePaginatedData } from '@/utils/responseParser'
import { normalizeCustomerStatus } from '@/utils/customerStatus'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useDialogFormSession } from '@/composables/useDialogFormSession'
import { useAuthStore } from '@/stores/auth'
import { canMaintainMaterialPrices } from '@/utils/priceVisibility'

const props = defineProps({
  modelValue: Boolean,
  editData: {
    type: Object,
    default: null
  },
  title: {
    type: String,
    default: '新增客户'
  },
  readonly: {
    type: Boolean,
    default: false
  },
  detailNavigation: { type: Object, default: null },
  detailSource: { type: Object, default: null },
  detailLoading: { type: Boolean, default: false }
})

const emit = defineEmits(['update:modelValue', 'success'])

const authStore = useAuthStore()
const canMaintainCredit = computed(() =>
  canMaintainMaterialPrices((code) => authStore.hasPermission(code))
)
const creditLimitMasked = ref(false)
const formRef = ref(null)
const { submitting, beginSubmission, captureSession, invalidate } = useDialogFormSession(props)
let codeRequest = 0

// 判断是否编辑模式
const isEdit = ref(false)

const form = reactive({
  id: '',
  code: '',
  name: '',
  customerType: 'direct',
  contactPerson: '',
  contactPhone: '',
  email: '',
  address: '',
  creditLimit: 0,
  paymentTermDays: 30,
  status: 1,
  remark: ''
})

const customerTypeText = computed(() => {
  const map = { direct: '直销客户', distributor: '经销商', retail: '零售客户' }
  return map[form.customerType] || form.customerType || '-'
})

const rules = {
  name: [{ required: true, message: '请输入客户名称', trigger: 'blur' }],
  email: [{ type: 'email', message: '请输入正确的邮箱地址', trigger: 'blur' }]
}

// 监听editData变化以初始化表单
const fillForm = (newVal) => {
  isEdit.value = true
  creditLimitMasked.value = newVal.creditLimit === '***'
  Object.assign(form, {
    id: newVal.id || '',
    code: newVal.code || '',
    name: newVal.name || '',
    customerType: newVal.customerType || 'direct',
    contactPerson: newVal.contactPerson || '',
    contactPhone: newVal.contactPhone || '',
    email: newVal.email || '',
    address: newVal.address || '',
    creditLimit: creditLimitMasked.value ? '***' : (parseFloat(newVal.creditLimit) || 0),
    paymentTermDays:
      newVal.paymentTermDays != null && newVal.paymentTermDays !== ''
        ? Number(newVal.paymentTermDays)
        : 30,
    status: normalizeCustomerStatus(newVal.status),
    remark: newVal.remark || ''
  })
}

const handleClose = () => {
  if (submitting.value || !props.modelValue) return
  invalidate()
  emit('update:modelValue', false)
}
const handleVisibilityChange = (visible) => {
  if (!visible) handleClose()
  else emit('update:modelValue', true)
}

const resetForm = () => {
  if (formRef.value) formRef.value.resetFields()
  creditLimitMasked.value = false
  form.id = ''
  form.code = ''
  form.name = ''
  form.customerType = 'direct'
  form.contactPerson = ''
  form.contactPhone = ''
  form.email = ''
  form.address = ''
  form.creditLimit = 0
  form.paymentTermDays = 30
  form.status = 1
  form.remark = ''
  isEdit.value = false
}

watch([() => props.modelValue, () => props.editData, () => props.readonly], ([visible, data]) => {
  if (!visible) return
  resetForm()
  if (visible && data) fillForm(data)
  const isCurrent = captureSession()
  nextTick(() => { if (isCurrent()) formRef.value?.clearValidate?.() })
}, { immediate: true, deep: true })

// 自动生成客户编码
const generateCode = async () => {
  if (submitting.value || !props.modelValue || props.readonly || isEdit.value) return
  const request = ++codeRequest
  const isCurrent = captureSession()
  const previousCode = form.code
  const canApply = () => isCurrent() && request === codeRequest && !submitting.value && !isEdit.value && form.code === previousCode
  try {
    const now = new Date()
    const year = now.getFullYear().toString().slice(-2)
    const month = (now.getMonth() + 1).toString().padStart(2, '0')
    const prefix = `KH${year}${month}`

    const response = await baseDataApi.getCustomers({ page: 1, pageSize: 100, code: prefix })
    if (!canApply()) return
    const { list, total: matchCount } = parsePaginatedData(response, { enableLog: false })
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const suffixPattern = new RegExp(`^${escapedPrefix}(\\d+)$`)
    const maxSuffix = (list || []).reduce((max, item) => {
      const m = String(item?.code || '').match(suffixPattern)
      const num = m ? Number(m[1]) : 0
      return Number.isFinite(num) && num > max ? num : max
    }, 0)
    const nextSeq = Math.max(maxSuffix, Number(matchCount) || 0) + 1
    const newCode = `${prefix}${String(nextSeq).padStart(4, '0')}`
    form.code = newCode
    ElMessage.success(`已生成编码: ${newCode}`)
  } catch (error) {
    if (!canApply()) return
    console.error('生成编码失败:', error)
    ElMessage.error('生成编码失败')
  }
}

// 提交表单
const submitForm = async () => {
  if (!formRef.value) return
  const submission = beginSubmission()
  if (!submission) return
  try {
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid || !submission.isCurrent()) return
    const customerId = form.id
    const editing = isEdit.value
    const formData = {
      code: form.code,
      name: form.name.trim(),
      contactPerson: form.contactPerson ? form.contactPerson.trim() : '',
      contactPhone: form.contactPhone ? form.contactPhone.trim() : '',
      email: form.email ? form.email.trim() : '',
      address: form.address ? form.address.trim() : '',
      customerType: form.customerType || 'direct',
      paymentTermDays:
        form.paymentTermDays != null && form.paymentTermDays !== ''
          ? Number(form.paymentTermDays)
          : 30,
      status: normalizeCustomerStatus(form.status),
      remark: form.remark ? form.remark.trim() : ''
    }
    if (canMaintainCredit.value && !creditLimitMasked.value && form.creditLimit !== '***') {
      formData.creditLimit = parseFloat(form.creditLimit) || 0
    }

    if (editing) await baseDataApi.updateCustomer(customerId, formData)
    else await baseDataApi.createCustomer(formData)
    if (!submission.isCurrent()) return
    ElMessage.success(editing ? '编辑成功' : '新增成功')
    submitting.value = false
    handleClose()
    emit('success')
  } catch (error) {
    if (!submission.isCurrent()) return
    console.error('保存客户失败:', error)
    ElMessage.error(`保存失败: ${getApiErrorMessage(error, '保存客户失败')}`)
  } finally {
    submission.finish()
  }
}
</script>
