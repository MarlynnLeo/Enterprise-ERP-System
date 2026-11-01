<template>
  <Popup :show="show" position="bottom" round :close-on-click-overlay="false" :style="{ maxHeight: '90%' }" @update:show="close">
    <div class="account-form">
      <h3>{{ account ? '编辑科目' : '新建科目' }}</h3>
      <Form :disabled="submitting" @submit="save">
        <Field v-model="form.accountCode" name="accountCode" label="科目代码" :readonly="Boolean(account)" :rules="required('请输入科目代码')" />
        <Field v-model="form.accountName" name="accountName" label="科目名称" :rules="required('请输入科目名称')" />
        <Field :model-value="form.accountType" label="科目类型" readonly is-link :rules="required('请选择科目类型')" @click="!submitting && (showType = true)" />
        <Cell v-if="account?.parentId" title="当前上级科目" :value="account.parentName || account.parentCode || `#${account.parentId}`" />
        <Field v-model="form.parentCode" label="上级科目" :disabled="form.clearParent" :placeholder="account?.parentId ? '填写新上级代码，留空保留原上级' : '填写科目代码，可选'" />
        <Cell v-if="account?.parentId" title="清除上级科目"><template #right-icon><Switch v-model="form.clearParent" :disabled="submitting" size="22" /></template></Cell>
        <Field :model-value="form.isDebit ? '借方' : '贷方'" label="借贷方向" readonly is-link @click="!submitting && (form.isDebit = !form.isDebit)" />
        <Field v-model="form.currencyCode" label="币种" placeholder="CNY" maxlength="3" :rules="[{ validator: value => /^[A-Za-z]{3}$/.test(value), message: '请输入三位币种代码' }]" />
        <Field v-model="form.description" label="科目说明" type="textarea" rows="2" />
        <Cell title="是否启用"><template #right-icon><Switch v-model="form.isActive" :disabled="submitting" size="22" /></template></Cell>
        <div class="actions">
          <Button block :disabled="submitting" @click="close">取消</Button>
          <Button block type="primary" native-type="submit" :loading="submitting">{{ account ? '更新科目' : '创建科目' }}</Button>
        </div>
      </Form>
    </div>
  </Popup>
  <Popup v-model:show="showType" position="bottom">
    <Picker :columns="types" @cancel="showType = false" @confirm="chooseType" />
  </Popup>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Popup, Form, Field, Cell, Button, Switch, Picker, showToast } from 'vant'
import { financeApi } from '@/api'
import { extractApiList } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useAuthStore } from '@/stores/auth'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'

const props = defineProps({ show: Boolean, account: { type: Object, default: null } })
const emit = defineEmits(['update:show', 'saved'])
const auth = useAuthStore()
const submitting = ref(false)
const showType = ref(false)
const types = ['资产', '负债', '所有者权益', '收入', '成本', '费用'].map(value => ({ text: value, value }))
const form = reactive({ accountCode: '', accountName: '', accountType: '', parentCode: '', clearParent: false, isDebit: true, currencyCode: 'CNY', description: '', isActive: true })
const required = message => [{ required: true, message }]
const { markSaved, confirmDiscard } = useUnsavedChanges(form, { enabled: computed(() => props.show), busy: submitting })
let session = 0
let disposed = false
let closing = false
onBeforeUnmount(() => { disposed = true; session += 1 })
watch(() => [props.show, props.account?.id], () => {
  session += 1
  showType.value = false
  if (!props.show) return
  const account = props.account
  Object.assign(form, {
    accountCode: account?.accountCode || '', accountName: account?.accountName || '', accountType: account?.accountType || '',
    parentCode: '', clearParent: false, isDebit: account ? Boolean(account.isDebit) : true,
    currencyCode: account?.currencyCode || 'CNY', description: account?.description || '', isActive: account ? Boolean(account.isActive) : true
  })
  markSaved()
}, { immediate: true })
const close = async () => {
  if (submitting.value || closing) return
  closing = true
  try { if (await confirmDiscard()) { showType.value = false; emit('update:show', false) } }
  finally { closing = false }
}
const chooseType = ({ selectedOptions }) => {
  if (submitting.value || !selectedOptions?.[0]) return
  form.accountType = selectedOptions[0].value
  if (!props.account) form.isDebit = ['资产', '成本', '费用'].includes(form.accountType)
  showType.value = false
}
const save = async () => {
  if (submitting.value || !props.show || disposed) return
  const permission = props.account ? 'finance:accounts:update' : 'finance:accounts:create'
  if (!auth.hasPermission(permission)) return showToast('当前账号无权保存科目')
  if (!form.accountCode.trim() || !form.accountName.trim() || !types.some(type => type.value === form.accountType)) return showToast('请填写科目代码、名称和类型')
  if (!/^[A-Za-z]{3}$/.test(form.currencyCode)) return showToast('请输入三位币种代码')
  const account = props.account
  const token = session
  const snapshot = JSON.parse(JSON.stringify(form))
  const current = () => !disposed && token === session && props.show && String(props.account?.id || '') === String(account?.id || '')
  submitting.value = true
  try {
    let parentId = account?.parentId || null
    // A previously saved parent ID is retained until the user supplies a different code.
    if (snapshot.clearParent) parentId = null
    else if (snapshot.parentCode.trim()) {
      const response = await financeApi.getAccounts({ accountCode: snapshot.parentCode.trim(), page: 1, pageSize: 20 })
      if (!current()) return
      const parent = extractApiList(response).find(item => String(item.accountCode) === snapshot.parentCode.trim())
      if (!parent?.id) throw new Error('上级科目不存在，请检查科目代码')
      if (String(parent.id) === String(account?.id)) throw new Error('上级科目不能选择当前科目')
      parentId = parent.id
    }
    if (!current() || !auth.hasPermission(permission)) return
    const payload = {
      accountCode: snapshot.accountCode.trim(), accountName: snapshot.accountName.trim(), accountType: snapshot.accountType,
      parentId, isDebit: snapshot.isDebit ? 1 : 0, currencyCode: snapshot.currencyCode.toUpperCase(), description: snapshot.description.trim(), isActive: snapshot.isActive ? 1 : 0
    }
    if (account) await financeApi.updateAccount(account.id, payload)
    else await financeApi.createAccount(payload)
    if (!current()) return
    markSaved(snapshot)
    showToast(account ? '科目更新成功' : '科目创建成功')
    emit('update:show', false)
    emit('saved')
  } catch (error) {
    if (current()) showToast(getApiErrorMessage(error, '保存失败，请重试'))
  } finally { submitting.value = false }
}
</script>

<style scoped>
.account-form { padding: 16px 12px calc(20px + var(--safe-area-bottom, 0px)); overflow-y: auto; }
.account-form h3 { margin: 0 0 14px; }
.actions { display: flex; gap: 12px; margin-top: 18px; }
</style>
