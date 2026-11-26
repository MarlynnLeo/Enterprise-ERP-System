<template>
  <AppDialog
    :model-value="modelValue"
    :title="title"
    mode="form"
    width="660px"
    :loading="equipmentLoading"
    :close-on-click-modal="false"
    :close-on-press-escape="!submitting"
    :show-close="!submitting"
    @update:model-value="close"
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-width="110px" :disabled="submitting">
      <el-form-item label="设备" prop="equipmentId">
        <el-select
          v-model="form.equipmentId"
          filterable
          remote
          :remote-method="debouncedLoadEquipments"
          :loading="equipmentLoading"
          placeholder="输入设备编号或名称搜索"
          class="w-full"
        >
          <el-option v-for="equipment in equipments" :key="equipment.id" :value="equipment.id" :label="`${equipment.code} · ${equipment.name}`" />
        </el-select>
      </el-form-item>
      <el-form-item :label="dateLabel" prop="date">
        <el-date-picker v-model="form.date" :type="kind === 'failure' ? 'datetime' : 'date'" :value-format="kind === 'failure' ? 'YYYY-MM-DD HH:mm:ss' : 'YYYY-MM-DD'" :clearable="false" />
      </el-form-item>
      <el-form-item :label="typeLabel" prop="type">
        <el-select v-if="kind === 'maintenance'" v-model="form.type" class="w-full">
          <el-option label="日常保养" value="routine" />
          <el-option label="预防性维护" value="preventive" />
          <el-option label="纠正性维护" value="corrective" />
        </el-select>
        <el-input v-else v-model="form.type" maxlength="50" />
      </el-form-item>
      <el-form-item :label="personLabel" prop="person"><el-input v-model="form.person" maxlength="50" /></el-form-item>
      <el-form-item :label="descriptionLabel" prop="description"><el-input v-model="form.description" type="textarea" :rows="3" /></el-form-item>
      <template v-if="kind === 'inspection'">
        <el-form-item label="点检结果">
          <el-select v-model="form.result">
            <el-option label="合格" value="pass" />
            <el-option label="有条件合格" value="conditional_pass" />
            <el-option label="不合格" value="fail" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="form.result !== 'pass'" label="异常情况" prop="abnormalItems">
          <el-input v-model="form.abnormalItems" type="textarea" :rows="2" />
        </el-form-item>
        <el-form-item label="处理措施"><el-input v-model="form.actionTaken" type="textarea" :rows="2" /></el-form-item>
      </template>
      <el-form-item v-if="kind !== 'failure'" :label="kind === 'maintenance' ? '下次保养日期' : '下次点检日期'">
        <el-date-picker v-model="form.nextDate" type="date" value-format="YYYY-MM-DD" />
      </el-form-item>
      <el-form-item label="备注"><el-input v-model="form.remarks" type="textarea" :rows="2" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="submitting" @click="close(false)">取消</el-button>
      <el-button type="primary" :loading="submitting" :disabled="!canCreate" @click="submit">保存登记</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus/es/components/message/index'
import { equipmentApi } from '@/api'
import { useAuthStore } from '@/stores/auth'

const props = defineProps({ modelValue: Boolean, kind: { type: String, required: true } })
const emit = defineEmits(['update:modelValue', 'saved'])
const authStore = useAuthStore()
const formRef = ref()
const submitting = ref(false)
const equipmentLoading = ref(false)
const equipments = ref([])
let equipmentRequest = 0
const form = reactive({ equipmentId: null, date: '', type: '', person: '', description: '', result: 'pass', abnormalItems: '', actionTaken: '', nextDate: '', remarks: '' })
const canCreate = computed(() => authStore.hasPermission('production:equipment:update'))
const title = computed(() => ({ maintenance: '登记保养计划', failure: '登记设备故障', inspection: '登记设备点检' }[props.kind]))
const dateLabel = computed(() => ({ maintenance: '保养日期', failure: '故障时间', inspection: '点检日期' }[props.kind]))
const typeLabel = computed(() => ({ maintenance: '保养类型', failure: '故障类型', inspection: '点检类型' }[props.kind]))
const personLabel = computed(() => props.kind === 'failure' ? '报告人' : props.kind === 'inspection' ? '点检人' : '计划执行人')
const descriptionLabel = computed(() => ({ maintenance: '保养内容', failure: '故障描述', inspection: '点检内容' }[props.kind]))
const requiredText = (message) => [{ required: true, whitespace: true, message, trigger: 'blur' }]
const rules = computed(() => ({
  equipmentId: [{ required: true, message: '请选择设备', trigger: 'change' }],
  date: [{ required: true, message: `请选择${dateLabel.value}`, trigger: 'change' }],
  type: requiredText(`请填写${typeLabel.value}`),
  person: requiredText(`请填写${personLabel.value}`),
  description: requiredText(`请填写${descriptionLabel.value}`),
  abnormalItems: props.kind === 'inspection' && form.result !== 'pass' ? requiredText('请填写异常情况') : [],
}))
const loadEquipments = async (search = '') => {
  const request = ++equipmentRequest
  equipmentLoading.value = true
  try {
    const response = await equipmentApi.getEquipmentList({ page: 1, pageSize: 100, search: search || undefined })
    if (request !== equipmentRequest || !props.modelValue) return
    const data = response?.data || response || {}
    equipments.value = data.list || data.rows || (Array.isArray(data) ? data : [])
  } catch (error) {
    if (request === equipmentRequest && props.modelValue) ElMessage.error(error?.message || '加载设备失败')
  } finally {
    if (request === equipmentRequest) equipmentLoading.value = false
  }
}
const debouncedLoadEquipments = createDebouncedRemoteSearch(loadEquipments)
watch(() => props.modelValue, (visible) => {
  if (!visible) { equipmentRequest += 1; equipmentLoading.value = false; return }
  Object.assign(form, { equipmentId: null, date: dayjs().format(props.kind === 'failure' ? 'YYYY-MM-DD HH:mm:ss' : 'YYYY-MM-DD'), type: props.kind === 'maintenance' ? 'routine' : props.kind === 'inspection' ? '日常点检' : '', person: authStore.user?.realName || authStore.user?.username || '', description: '', result: 'pass', abnormalItems: '', actionTaken: '', nextDate: '', remarks: '' })
  formRef.value?.clearValidate()
  loadEquipments()
}, { immediate: true })
const close = (value) => { if (!submitting.value) emit('update:modelValue', value) }
const submit = async () => {
  if (submitting.value || !canCreate.value) return
  submitting.value = true
  try {
    if ((await formRef.value?.validate()) === false) return
    if (!form.equipmentId || !form.date || !form.type.trim() || !form.person.trim() || !form.description.trim()) {
      ElMessage.error('请填写完整的登记信息')
      return
    }
    if (props.kind === 'failure' && dayjs(form.date).valueOf() > Date.now() + 60000) { ElMessage.error('故障时间不能晚于当前时间'); return }
    if (props.kind === 'inspection' && form.date > dayjs().format('YYYY-MM-DD')) { ElMessage.error('点检日期不能晚于今天'); return }
    if (form.nextDate && form.nextDate < form.date) { ElMessage.error('下次日期不能早于本次日期'); return }
    let payload
    let method
    if (props.kind === 'maintenance') {
      method = 'createMaintenance'
      payload = { maintenanceType: form.type, maintenanceDate: form.date, maintenancePerson: form.person.trim(), description: form.description.trim(), status: 'pending', nextMaintenanceDate: form.nextDate || null, remarks: form.remarks, cost: 0, partsReplaced: null }
    } else if (props.kind === 'failure') {
      method = 'createFailure'
      payload = { failureDate: form.date, failureType: form.type.trim(), description: form.description.trim(), reportedBy: form.person.trim(), repairStatus: 'reported', remarks: form.remarks }
    } else {
      if (form.result !== 'pass' && !form.abnormalItems.trim()) { ElMessage.error('请填写异常情况'); return }
      method = 'createInspection'
      payload = { inspectionDate: form.date, inspectionType: form.type.trim(), inspector: form.person.trim(), inspectionItems: form.description.trim(), result: form.result, abnormalItems: form.result === 'pass' ? null : form.abnormalItems.trim(), actionTaken: form.actionTaken.trim(), nextInspectionDate: form.nextDate || null, remarks: form.remarks }
    }
    await equipmentApi[method](form.equipmentId, payload)
    ElMessage.success('登记成功')
    emit('saved')
    emit('update:modelValue', false)
  } catch (error) {
    if (error?.message || error?.response) ElMessage.error(error.response?.data?.message || error.message || '登记失败，请重试')
  } finally {
    submitting.value = false
  }
}
</script>
