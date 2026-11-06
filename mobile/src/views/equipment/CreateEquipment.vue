<template>
  <div class="create-page">
    <NavBar title="新增设备" left-arrow @click-left="leave">
      <template #right>
        <Button type="primary" size="small" :loading="submitting" :disabled="completed" @click="handleSubmit">保存</Button>
      </template>
    </NavBar>

    <div class="content">
      <Form ref="formRef" :disabled="locked">
        <CellGroup inset title="基本信息">
          <Field v-model="form.code" name="code" label="设备编号" placeholder="请输入设备编号" :rules="[{ required: true, message: '请输入设备编号' }]" />
          <Field v-model="form.name" name="name" label="设备名称" placeholder="请输入设备名称" :rules="[{ required: true, message: '请输入设备名称' }]" />
          <Field v-model="form.model" name="model" label="类别/型号" placeholder="请输入类别或型号" />
          <Field v-model="form.manufacturer" name="manufacturer" label="厂商" placeholder="请输入厂商" />
          <Field v-model="form.specs" name="specs" label="规格" placeholder="请输入规格参数" />
        </CellGroup>

        <CellGroup inset title="使用信息">
          <Field v-model="form.location" name="location" label="位置" placeholder="请输入所在位置" />
          <Field v-model="form.responsiblePerson" name="responsiblePerson" label="负责人" placeholder="请输入负责人" />
          <Cell title="设备状态" is-link :value="statusText" @click="!locked && (showStatusPicker = true)" />
          <Field v-model="form.purchaseDate" name="purchaseDate" label="购置日期" type="date" />
          <Field v-model="form.inspectionDate" name="inspectionDate" label="检验日期" type="date" />
          <Field v-model="form.nextInspectionDate" name="nextInspectionDate" label="下次检验" type="date" />
        </CellGroup>

        <CellGroup inset title="备注">
          <Field v-model="form.description" name="description" type="textarea" rows="3" autosize placeholder="请输入设备说明" />
        </CellGroup>
      </Form>

      <div class="submit-area">
        <Button type="primary" block round :loading="submitting" :disabled="completed" @click="handleSubmit">保存设备</Button>
      </div>
    </div>

    <Popup v-model:show="showStatusPicker" round position="bottom">
      <Picker :columns="statusOptions" @confirm="onStatusConfirm" @cancel="showStatusPicker = false" />
    </Popup>
  </div>
</template>

<script setup>
  import { computed, reactive, ref, onBeforeUnmount } from 'vue'
  import { useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Field, Form, NavBar, Picker, Popup, showToast } from 'vant'
  import { equipmentApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import dayjs from 'dayjs'

  const router = useRouter()
  const authStore = useAuthStore()
  const formRef = ref()
  const submitting = ref(false)
  const completed = ref(false)
  const locked = computed(() => submitting.value || completed.value)
  const showStatusPicker = ref(false)
  let active = true
  onBeforeUnmount(() => { active = false })

  const form = reactive({
    code: '',
    name: '',
    model: '',
    manufacturer: '',
    specs: '',
    location: '',
    responsiblePerson: '',
    status: 'normal',
    purchaseDate: '',
    inspectionDate: '',
    nextInspectionDate: '',
    description: ''
  })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })
  const leave = () => { if (!submitting.value) router.back() }
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value

  const statusOptions = [
    { text: '正常', value: 'normal' },
    { text: '闲置', value: 'idle' },
    { text: '离线', value: 'offline' },
    { text: '保养中', value: 'maintenance' },
    { text: '维修中', value: 'repair' },
    { text: '报废', value: 'scrapped' }
  ]

  const statusText = computed(() => statusOptions.find((item) => item.value === form.status)?.text || form.status)

  const onStatusConfirm = ({ selectedOptions }) => {
    if (locked.value) return
    form.status = selectedOptions[0]?.value || 'normal'
    showStatusPicker.value = false
  }

  const handleSubmit = async () => {
    if (!active || locked.value) return
    if (!authStore.hasPermission('production:equipment:create')) return showToast('没有设备新增权限')
    submitting.value = true
    showStatusPicker.value = false
    const generation = authStore.getSessionGeneration?.()
    const isCurrent = () => active && generation === authStore.getSessionGeneration?.()
    const payload = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, String(value || '').trim()]))
    for (const key of ['purchaseDate', 'inspectionDate', 'nextInspectionDate']) if (!payload[key]) payload[key] = null
    try {
      await formRef.value?.validate()
      if (!isCurrent() || !authStore.hasPermission('production:equipment:create')) return
      if (!payload.code || !payload.name) return showToast('请填写设备编号和名称')
      if (!statusOptions.some(option => option.value === payload.status)) return showToast('请选择有效的设备状态')
      if (['purchaseDate', 'inspectionDate', 'nextInspectionDate'].some(key => payload[key] && !validDate(payload[key]))) return showToast('请填写有效的设备日期')
      if (payload.inspectionDate && payload.nextInspectionDate && payload.nextInspectionDate < payload.inspectionDate) return showToast('下次检验日期不能早于本次检验日期')
      await equipmentApi.createEquipment(payload)
      completed.value = true
      if (!isCurrent()) return
      markSaved()
      submitting.value = false
      showToast({ type: 'success', message: '设备已创建' })
      await router.back()
    } catch (error) {
      if (isCurrent()) showToast(completed.value ? '设备已创建，请返回查看台账' : getApiErrorMessage(error, '保存设备失败，请重试'))
    } finally {
      submitting.value = false
    }
  }
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background: var(--bg-primary);
  }

  .content {
    padding: 12px 0 24px;
  }

  .submit-area {
    padding: 20px 16px;
  }
</style>
