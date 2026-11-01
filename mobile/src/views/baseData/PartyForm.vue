<template>
  <div class="party-form-page">
    <NavBar :title="`${isEdit ? '编辑' : '新建'}${label}`" left-arrow @click-left="router.back()" />
    <Cell v-if="loadError" title="资料读取失败，点击重试" is-link @click="loadRecord" />
    <Loading v-if="loading" vertical>读取资料中...</Loading>
    <Form ref="formRef" @submit="submitForm">
      <CellGroup inset title="基本信息">
        <Field v-model="form.name" :disabled="locked" name="name" :label="`${label}名称`" :rules="[{ required: true, message: '请输入名称' }]" />
        <Field v-model="form.code" :disabled="locked" name="code" :label="`${label}编码`" :readonly="isSupplier || isEdit" placeholder="留空由系统生成" />
        <Field v-model="form.contactPerson" :disabled="locked" name="contactPerson" label="联系人" />
        <Field v-model="form.contactPhone" :disabled="locked" name="contactPhone" label="联系电话" type="tel" />
        <Field v-model="form.email" :disabled="locked" name="email" label="邮箱" />
        <Field v-model="form.address" :disabled="locked" name="address" label="地址" type="textarea" />
      </CellGroup>
      <CellGroup inset title="结算信息">
        <Field v-model="form.paymentTermDays" :disabled="locked" name="paymentTermDays" label="账期（天）" type="digit" :rules="[{ validator: validTerm, message: '账期须为0至3650的整数' }]" />
        <Field v-if="!isSupplier" v-model="form.creditLimit" :disabled="locked" name="creditLimit" label="信用额度" type="number" :rules="[{ validator: validCredit, message: '信用额度须为非负数' }]" />
        <Field v-if="!isSupplier" v-model="typeName" :disabled="locked" name="customerType" label="客户类型" readonly is-link @click="!locked && (typePicker = true)" />
        <Cell title="启用"><template #value><Switch v-model="enabled" :disabled="locked" size="20" /></template></Cell>
        <Field v-model="form.remark" :disabled="locked" name="remark" label="备注" type="textarea" />
      </CellGroup>
      <div class="submit-area"><Button type="primary" block round native-type="submit" :loading="submitting" :disabled="locked && !submitting">保存{{ label }}</Button></div>
    </Form>
    <Popup v-model:show="typePicker" position="bottom" round>
      <Picker :columns="types" @confirm="selectType" @cancel="typePicker = false" />
    </Popup>
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Field, Form, Loading, NavBar, Picker, Popup, Switch, showToast } from 'vant'
  import { baseDataApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
  import { useAuthStore } from '@/stores/auth'
  const props = defineProps({ resource: { type: String, required: true } })
  const route = useRoute()
  const router = useRouter()
  const authStore = useAuthStore()
  const isSupplier = computed(() => props.resource === 'supplier')
  const label = computed(() => isSupplier.value ? '供应商' : '客户')
  const isEdit = computed(() => Boolean(route.params.id))
  const loading = ref(false), loadError = ref(false), ready = ref(false)
  const submitting = ref(false), completed = ref(false), typePicker = ref(false)
  const formRef = ref()
  const defaults = () => ({ name: '', code: '', contactPerson: '', contactPhone: '', email: '', address: '', status: 1, paymentTermDays: 30, creditLimit: 0, customerType: 'direct', remark: '' })
  const form = reactive(defaults())
  const locked = computed(() => submitting.value || completed.value || loading.value || !ready.value)
  const enabled = computed({ get: () => Number(form.status) === 1, set: value => { form.status = value ? 1 : 0 } })
  const types = [{ text: '直销客户', value: 'direct' }, { text: '经销商', value: 'distributor' }, { text: '零售客户', value: 'retail' }]
  const typeName = computed(() => types.find(item => item.value === form.customerType)?.text || form.customerType)
  const validTerm = value => value !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 3650
  const validCredit = value => value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0
  const { markSaved } = useUnsavedChanges(form, { busy: computed(() => submitting.value || loading.value) })
  let requestId = 0, disposed = false
  onBeforeUnmount(() => { disposed = true; requestId++ })
  const selectType = ({ selectedOptions }) => { if (!locked.value && selectedOptions[0]) form.customerType = selectedOptions[0].value; typePicker.value = false }
  const loadRecord = async () => {
    const request = ++requestId
    const id = route.params.id
    ready.value = false; loadError.value = false; loading.value = false; completed.value = false; Object.assign(form, defaults())
    if (!id) { ready.value = true; markSaved(); return }
    loading.value = true
    try {
      const response = await (isSupplier.value ? baseDataApi.getSupplier(id) : baseDataApi.getCustomer(id))
      if (disposed || request !== requestId) return
      const data = extractApiData(response, null)
      if (!data?.id) throw new Error('资料不存在或已删除')
      for (const key of Object.keys(form)) if (data[key] !== undefined && data[key] !== null) form[key] = data[key]
      ready.value = true; markSaved()
    } catch (error) { if (!disposed && request === requestId) { loadError.value = true; showToast(getApiErrorMessage(error, '资料读取失败')) } }
    finally { if (request === requestId) loading.value = false }
  }
  const submitForm = async () => {
    if (locked.value || disposed) return
    const permission = `basedata:${isSupplier.value ? 'suppliers' : 'customers'}:${isEdit.value ? 'update' : 'create'}`
    if (!authStore.hasPermission(permission)) return
    submitting.value = true
    const id = route.params.id
    const request = requestId
    const snapshot = { ...form }
    try {
      await formRef.value.validate()
      if (disposed || request !== requestId || !authStore.hasPermission(permission)) return
      const data = { ...snapshot, name: snapshot.name.trim(), contactPerson: snapshot.contactPerson.trim(), contactPhone: snapshot.contactPhone.trim(), paymentTermDays: Number(snapshot.paymentTermDays), creditLimit: Number(snapshot.creditLimit) }
      if (!data.name || !validTerm(form.paymentTermDays) || (!isSupplier.value && !validCredit(form.creditLimit))) throw new Error('请核对名称、账期与信用额度')
      if (isSupplier.value) { delete data.customerType; delete data.creditLimit }
      if (isSupplier.value) await (id ? baseDataApi.updateSupplier(id, data) : baseDataApi.createSupplier(data))
      else await (id ? baseDataApi.updateCustomer(id, data) : baseDataApi.createCustomer(data))
      completed.value = true
      if (!disposed) { markSaved(); submitting.value = false; showToast(`${label.value}已保存`); router.back() }
    } catch (error) { if (!disposed && !Array.isArray(error)) showToast(getApiErrorMessage(error, '保存失败，请重试')) }
    finally { submitting.value = false }
  }
  watch(() => [props.resource, route.params.id], loadRecord, { immediate: true })
</script>

<style scoped>
  .party-form-page { min-height: 100%; background: var(--bg-primary); }
  .submit-area { padding: 20px 16px; }
</style>
