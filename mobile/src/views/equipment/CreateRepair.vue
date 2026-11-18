<template>
  <div class="page-container">
    <NavBar title="新建报修" :left-arrow="!submitting" @click-left="leave" />
    <div class="page-body">
      <CellGroup inset title="选择设备">
        <Cell title="设备" is-link :value="selectedEquipment?.name || '请选择'" :disabled="locked" @click="openPicker" />
      </CellGroup>
      <CellGroup inset title="故障信息">
        <Field :model-value="reporterName" label="报修人" readonly />
        <Field v-model="form.failureType" label="故障类型" placeholder="如：电气/机械/液压" :disabled="locked" maxlength="50" />
        <Field v-model="form.description" type="textarea" rows="3" label="故障描述" placeholder="请详细描述故障现象..." :disabled="locked" autosize />
      </CellGroup>
      <div class="submit-area">
        <Button v-if="!submitted" v-permission="'production:equipment:update'" type="danger" block round :loading="submitting" @click="handleSubmit">提交报修</Button>
        <Button v-else type="primary" block round @click="leave">报修已提交，返回</Button>
      </div>
    </div>

    <Popup v-model:show="showPicker" round position="bottom" :style="{ height: '50%' }">
      <div style="padding:12px">
        <Search v-model="eqKeyword" placeholder="搜索设备" :disabled="locked" @search="fetchEquipments" />
        <div v-if="equipmentError" role="alert">{{ equipmentError }}<Button size="small" :loading="equipmentLoading" :disabled="locked" @click="fetchEquipments">重新加载设备</Button></div>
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
  import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
  import { NavBar, CellGroup, Cell, Field, Button, Popup, Search, Empty, showToast } from 'vant'
  import { useRouter } from 'vue-router'
  import dayjs from 'dayjs'
  import { equipmentApi } from '@/api'
  import { collectApiPages } from '@/utils/apiHelper'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()
  const authStore = useAuthStore()
  const showPicker = ref(false)
  const submitting = ref(false)
  const submitted = ref(false)
  const locked = computed(() => submitting.value || submitted.value)
  const equipmentLoading = ref(false)
  const equipmentError = ref('')
  let equipmentRequest = 0
  let active = true
  const eqKeyword = ref('')
  const equipments = ref([])
  const selectedEquipment = ref(null)
  const form = ref({ failureType: '', description: '' })
  const reporterName = computed(() => String(authStore.user?.realName ?? '').trim() || String(authStore.user?.username ?? '').trim())

  const leave = async () => {
    if (submitting.value) return
    try { await router.go(-1) } catch { if (active) showToast(submitted.value ? '报修已提交，请返回查看记录' : '返回失败，请重试') }
  }
  const openPicker = () => { if (!locked.value) showPicker.value = true }

  const fetchEquipments = async () => {
    if (locked.value) return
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
    } finally { if (active && request === equipmentRequest) equipmentLoading.value = false }
  }

  const pickEquipment = (eq) => {
    if (locked.value) return
    selectedEquipment.value = eq
    showPicker.value = false
  }

  const handleSubmit = async () => {
    if (!active || locked.value) return
    if (!authStore.hasPermission('production:equipment:update')) return showToast('没有设备编辑权限')
    if (!selectedEquipment.value) return showToast('请选择设备')
    if (!form.value.description.trim()) return showToast('请填写故障描述')
    if (!reporterName.value) return showToast('无法获取报修人，请重新登录后重试')
    submitting.value = true
    showPicker.value = false
    const id = selectedEquipment.value.id
    const payload = {
      failureType: form.value.failureType.trim(),
      failureDate: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      description: form.value.description.trim(),
      reportedBy: reporterName.value,
      repairStatus: 'reported'
    }
    try {
      await equipmentApi.addFailure(id, payload)
      submitted.value = true
      if (!active) return
      showToast('报修提交成功')
      await router.go(-1)
    } catch (error) {
      if (active) showToast(submitted.value ? '报修已提交，请返回查看记录' : (error?.response?.data?.message || error?.message || '提交失败，请重试'))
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
