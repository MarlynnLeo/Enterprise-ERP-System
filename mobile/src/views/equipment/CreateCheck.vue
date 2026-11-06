<template>
  <div class="page-container">
    <NavBar title="新建点检" :left-arrow="!submitting" @click-left="leave" />
    <div class="page-body">
      <CellGroup inset title="选择设备">
        <Cell title="设备" is-link :value="selectedEquipment?.name || '请选择'" :disabled="submitting || submitted" @click="openPicker" />
      </CellGroup>
      <CellGroup inset title="点检内容">
        <Field v-model="form.inspectionDate" label="检查日期" type="date" :disabled="submitting || submitted" required />
        <Field v-model="form.inspector" label="检查人" placeholder="请输入检查人" :disabled="submitting || submitted" maxlength="50" required />
        <Field v-model="form.nextInspectionDate" label="下次检查" type="date" :disabled="submitting || submitted" />
        <Field v-model="form.description" label="检查内容" type="textarea" rows="3" placeholder="描述点检情况..." :disabled="submitting || submitted" autosize />
        <Cell title="点检结果">
          <template #value>
            <RadioGroup v-model="form.result" direction="horizontal" :disabled="submitting || submitted">
              <Radio name="pass">合格</Radio>
              <Radio name="fail">不合格</Radio>
            </RadioGroup>
          </template>
        </Cell>
        <Field v-if="form.result === 'fail'" v-model="form.abnormalItems" label="异常情况" type="textarea" rows="2" placeholder="请描述异常情况..." :disabled="submitting || submitted" required autosize />
      </CellGroup>
      <div class="submit-area">
        <Button v-if="!submitted" v-permission="'production:equipment:update'" type="primary" block round :loading="submitting" @click="handleSubmit">提交点检</Button>
        <Button v-else type="primary" block round @click="leave">点检已提交，返回</Button>
      </div>
    </div>

    <!-- 设备选择 -->
    <Popup v-model:show="showPicker" round position="bottom" :style="{ height: '50%' }">
      <div style="padding:12px">
        <Search v-model="eqKeyword" placeholder="搜索设备" :disabled="submitting || submitted" @search="fetchEquipments" />
        <div v-if="equipmentError" role="alert">{{ equipmentError }}<Button size="small" :loading="equipmentLoading" @click="fetchEquipments">重新加载设备</Button></div>
        <div v-for="eq in equipments" :key="eq.id" class="eq-item" @click="pickEquipment(eq)">
          <span>{{ eq.name }}</span>
          <span class="eq-code">{{ eq.code }}</span>
        </div>
        <Empty v-if="!equipmentLoading && !equipmentError && equipments.length === 0" description="无设备" :image-size="60" />
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { ref, onMounted, onBeforeUnmount } from 'vue'
  import { NavBar, CellGroup, Cell, Field, Button, RadioGroup, Radio, Popup, Search, Empty, showToast } from 'vant'
  import { useRouter } from 'vue-router'
  import { equipmentApi } from '@/api'
  import { collectApiPages } from '@/utils/apiHelper'
  import { useAuthStore } from '@/stores/auth'
  import dayjs from 'dayjs'

  const router = useRouter()
  const authStore = useAuthStore()
  const showPicker = ref(false)
  const submitting = ref(false)
  const submitted = ref(false)
  const equipmentLoading = ref(false)
  const equipmentError = ref('')
  let equipmentRequest = 0
  let active = true
  const eqKeyword = ref('')
  const equipments = ref([])
  const selectedEquipment = ref(null)
  const form = ref({ inspectionDate: dayjs().format('YYYY-MM-DD'), inspector: authStore.user?.realName || authStore.user?.username || '', nextInspectionDate: '', description: '', result: 'pass', abnormalItems: '' })
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).isValid() && dayjs(value).format('YYYY-MM-DD') === value
  const leave = () => { if (!submitting.value) router.go(-1) }
  const openPicker = () => { if (!submitting.value && !submitted.value) showPicker.value = true }

  const fetchEquipments = async () => {
    if (!active || submitting.value || submitted.value) return
    const request = ++equipmentRequest
    equipmentLoading.value = true
    equipmentError.value = ''
    try {
      const rows = await collectApiPages(params => equipmentApi.getList(params), { keyword: eqKeyword.value, pageSize: 50 }, () => active && request === equipmentRequest)
      if (!active || request !== equipmentRequest) return
      equipments.value = rows
    } catch {
      if (!active || request !== equipmentRequest) return
      equipments.value = []
      equipmentError.value = '设备加载失败，请重新加载'
    } finally { if (request === equipmentRequest) equipmentLoading.value = false }
  }

  const pickEquipment = (eq) => {
    if (submitting.value || submitted.value) return
    selectedEquipment.value = eq; showPicker.value = false
  }

  const handleSubmit = async () => {
    if (!active || submitting.value || submitted.value || !authStore.hasPermission('production:equipment:update')) return
    if (!selectedEquipment.value) return showToast('请选择设备')
    if (form.value.result === 'fail' && !form.value.abnormalItems.trim()) return showToast('请描述异常情况')
    if (!['pass', 'fail'].includes(form.value.result)) return showToast('请选择有效的检查结果')
    if (!validDate(form.value.inspectionDate) || form.value.inspectionDate > dayjs().format('YYYY-MM-DD')) return showToast('检查日期必须有效且不能晚于今天')
    if (!form.value.inspector.trim() || form.value.inspector.trim().length > 50) return showToast('请填写检查人，最多50个字符')
    if (form.value.nextInspectionDate && (!validDate(form.value.nextInspectionDate) || form.value.nextInspectionDate < form.value.inspectionDate)) return showToast('下次检查日期必须有效且不能早于检查日期')
    submitting.value = true
    showPicker.value = false
    const id = selectedEquipment.value.id
    const payload = {
      inspectionDate: form.value.inspectionDate,
      inspector: form.value.inspector.trim(),
      nextInspectionDate: form.value.nextInspectionDate || null,
      inspectionType: 'daily', inspectionItems: form.value.description.trim(),
      result: form.value.result, abnormalItems: form.value.result === 'fail' ? form.value.abnormalItems.trim() : ''
    }
    try {
      await equipmentApi.addInspection(id, payload)
      submitted.value = true
      if (!active) return
      showToast('点检提交成功')
      router.go(-1)
    } catch (error) {
      if (active) showToast(submitted.value ? '点检已提交，请返回查看记录' : (error?.response?.data?.message || error?.message || '提交失败，请重试'))
    } finally { submitting.value = false }
  }

  onMounted(fetchEquipments)
  onBeforeUnmount(() => { active = false; equipmentRequest += 1 })
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 0 12px var(--app-bottom-space); }
  .submit-area { padding: 20px 16px; }
  .eq-item {
    display: flex; justify-content: space-between; padding: 10px 4px;
    border-bottom: 1px solid var(--van-border-color); font-size: 0.875rem;
  }
  .eq-code { color: var(--text-secondary); font-size: 0.75rem; }
</style>
