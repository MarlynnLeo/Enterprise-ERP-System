<template>
  <div class="create-page">
    <NavBar title="制定保养计划" :left-arrow="!submitting" @click-left="leave" />

    <div class="content">
      <CellGroup inset title="选择设备">
        <Cell title="设备" is-link :value="selectedEquipmentName" :disabled="locked" @click="openEquipmentPicker" />
      </CellGroup>

      <Form ref="formRef">
        <CellGroup inset title="保养内容">
          <Field :model-value="maintenanceTypeText" label="保养类型" readonly is-link :disabled="locked" @click="openTypePicker" />
          <Field v-model="form.maintenanceDate" name="maintenanceDate" label="保养日期" type="date" :disabled="locked" :rules="[{ required: true, message: '请选择保养日期' }]" />
          <Field v-model="form.nextMaintenanceDate" name="nextMaintenanceDate" label="下次保养" type="date" :disabled="locked" />
          <Field v-model="form.maintenancePerson" name="maintenancePerson" label="保养人" placeholder="请输入保养人" :disabled="locked" maxlength="50" />
          <Field v-model="form.cost" name="cost" label="预算费用" type="number" placeholder="0.00" :disabled="locked" />
          <Field v-model="form.partsReplaced" name="partsReplaced" label="备件" placeholder="请输入计划更换备件" :disabled="locked" />
          <Field v-model="form.description" name="description" label="保养说明" type="textarea" rows="3" autosize placeholder="请输入保养内容" :disabled="locked" />
          <Field v-model="form.remarks" name="remarks" label="备注" type="textarea" rows="2" autosize :disabled="locked" />
        </CellGroup>
      </Form>

      <div class="submit-area">
        <Button v-if="!submitted" v-permission="'production:equipment:update'" type="primary" block round :loading="submitting" @click="handleSubmit">保存计划</Button>
        <Button v-else type="primary" block round @click="leave">保养计划已保存，返回</Button>
      </div>
    </div>

    <Popup v-model:show="showTypePicker" round position="bottom">
      <Picker title="保养类型" :columns="maintenanceTypes" @confirm="onTypeConfirm" @cancel="showTypePicker = false" />
    </Popup>
    <Popup v-model:show="showEquipmentPicker" round position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <Search v-model="keyword" placeholder="搜索设备" :disabled="locked" @search="fetchEquipments" />
        <div v-if="equipmentError" role="alert">{{ equipmentError }}<Button size="small" :loading="equipmentLoading" :disabled="locked" @click="fetchEquipments">重新加载设备</Button></div>
        <div class="picker-list">
          <Cell v-for="item in equipments" :key="item.id" :title="item.name" :label="item.code || item.model" :disabled="locked" clickable @click="pickEquipment(item)" />
          <Empty v-if="!equipmentLoading && !equipmentError && equipments.length === 0" description="暂无设备" />
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Empty, Field, Form, NavBar, Picker, Popup, Search, showToast } from 'vant'
  import dayjs from 'dayjs'
  import { equipmentApi } from '@/api'
  import { collectApiPages } from '@/utils/apiHelper'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()
  const authStore = useAuthStore()
  const formRef = ref()
  const submitting = ref(false)
  const submitted = ref(false)
  const locked = computed(() => submitting.value || submitted.value)
  const equipmentLoading = ref(false)
  const equipmentError = ref('')
  let equipmentRequest = 0
  let active = true
  const showEquipmentPicker = ref(false)
  const showTypePicker = ref(false)
  const keyword = ref('')
  const equipments = ref([])
  const selectedEquipment = ref(null)

  const form = reactive({
    maintenanceType: 'routine',
    maintenanceDate: dayjs().format('YYYY-MM-DD'),
    nextMaintenanceDate: '',
    maintenancePerson: '',
    description: '',
    cost: '',
    partsReplaced: '',
    remarks: '',
    status: 'pending'
  })

  const maintenanceTypes = [
    { text: '日常保养', value: 'routine' },
    { text: '预防性保养', value: 'preventive' },
    { text: '故障维修', value: 'corrective' }
  ]
  const maintenanceTypeText = computed(() => maintenanceTypes.find(item => item.value === form.maintenanceType)?.text || '')
  const onTypeConfirm = ({ selectedOptions }) => {
    if (locked.value) return
    form.maintenanceType = selectedOptions[0]?.value || 'routine'
    showTypePicker.value = false
  }

  const selectedEquipmentName = computed(() => selectedEquipment.value?.name || '请选择设备')
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value
  const leave = async () => {
    if (submitting.value) return
    try { await router.back() } catch { if (active) showToast(submitted.value ? '保养计划已保存，请返回查看记录' : '返回失败，请重试') }
  }
  const openEquipmentPicker = () => { if (!locked.value) showEquipmentPicker.value = true }
  const openTypePicker = () => { if (!locked.value) showTypePicker.value = true }

  const fetchEquipments = async () => {
    if (locked.value) return
    const request = ++equipmentRequest
    equipmentLoading.value = true
    equipmentError.value = ''
    try {
      const rows = await collectApiPages(params => equipmentApi.getList(params), { keyword: keyword.value || undefined, pageSize: 50 }, () => active && request === equipmentRequest)
      if (!active || request !== equipmentRequest) return
      equipments.value = rows
    } catch {
      if (!active || request !== equipmentRequest) return
      equipments.value = []
      equipmentError.value = '设备加载失败，请重新加载'
    } finally { if (active && request === equipmentRequest) equipmentLoading.value = false }
  }

  const pickEquipment = (item) => {
    if (locked.value) return
    selectedEquipment.value = item
    showEquipmentPicker.value = false
  }

  const handleSubmit = async () => {
    if (!active || locked.value) return
    if (!authStore.hasPermission('production:equipment:update')) return showToast('没有设备编辑权限')
    if (!selectedEquipment.value) return showToast('请选择设备')
    const cost = form.cost === '' || form.cost == null ? null : Number(form.cost)
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return showToast('预算费用必须是大于或等于0的有效数字')
    if (cost !== null && ((typeof form.cost === 'string' && !/^\d+(\.\d{1,2})?$/.test(form.cost.trim())) || cost > 99999999.99 || Math.abs(cost * 100 - Math.round(cost * 100)) > 0.000001)) return showToast('预算费用最多两位小数且不能超过99999999.99')
    if (!validDate(form.maintenanceDate)) return showToast('请选择有效的保养日期')
    if (form.nextMaintenanceDate && (!validDate(form.nextMaintenanceDate) || form.nextMaintenanceDate < form.maintenanceDate)) return showToast('下次保养日期必须有效且不能早于保养日期')
    if (!maintenanceTypes.some(item => item.value === form.maintenanceType)) return showToast('请选择有效的保养类型')
    if (form.maintenancePerson.trim().length > 50) return showToast('保养人最多50个字符')
    submitting.value = true
    showEquipmentPicker.value = false
    showTypePicker.value = false
    const id = selectedEquipment.value.id
    const payload = {
      ...form,
      maintenancePerson: form.maintenancePerson.trim(),
      description: form.description.trim(),
      partsReplaced: form.partsReplaced.trim(),
      remarks: form.remarks.trim(),
      nextMaintenanceDate: form.nextMaintenanceDate || null,
      status: 'pending',
      cost
    }
    try {
      await formRef.value?.validate()
      if (!active) return
      if (!authStore.hasPermission('production:equipment:update')) return showToast('没有设备编辑权限')
      await equipmentApi.addMaintenance(id, payload)
      submitted.value = true
      if (!active) return
      showToast({ type: 'success', message: '保养计划已保存' })
      await router.back()
    } catch (error) {
      if (active) showToast(submitted.value ? '保养计划已保存，请返回查看记录' : (error?.response?.data?.message || error?.message || (Array.isArray(error) && error[0]?.message) || '保存失败，请重试'))
    } finally {
      submitting.value = false
    }
  }

  onMounted(fetchEquipments)
  onBeforeUnmount(() => { active = false; equipmentRequest += 1 })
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

  .picker-panel {
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  .picker-list {
    flex: 1;
    overflow-y: auto;
  }
</style>
