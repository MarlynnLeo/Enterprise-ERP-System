<template>
  <div class="page-container">
    <NavBar title="请假申请" left-arrow @click-left="router.back()" />
    <div class="page-body">
      <CellGroup inset title="请假信息">
        <Cell title="请假类型" is-link :value="form.type || '请选择'" @click="!submitting && !completed && (showTypePicker = true)" />
        <Cell title="开始日期" is-link :value="form.startDate || '请选择'" @click="!submitting && !completed && (showStartPicker = true)" />
        <Cell title="结束日期" is-link :value="form.endDate || '请选择'" @click="!submitting && !completed && (showEndPicker = true)" />
        <Field :disabled="submitting || completed" v-model="form.duration" label="请假天数" type="number" placeholder="请输入天数" />
        <Field :disabled="submitting || completed" v-model="form.reason" type="textarea" rows="3" label="请假事由" placeholder="请输入请假原因" autosize />
      </CellGroup>
      <div class="submit-area">
        <Button type="primary" block round :loading="submitting" :disabled="completed" @click="handleSubmit">提交申请</Button>
      </div>
    </div>

    <Popup v-model:show="showTypePicker" round position="bottom">
      <Picker :columns="leaveTypes" @confirm="onTypeConfirm" @cancel="showTypePicker = false" />
    </Popup>
    <Popup v-model:show="showStartPicker" round position="bottom">
      <DatePicker v-model="startDate" title="选择开始日期" @confirm="onStartConfirm" @cancel="showStartPicker = false" />
    </Popup>
    <Popup v-model:show="showEndPicker" round position="bottom">
      <DatePicker v-model="endDate" title="选择结束日期" @confirm="onEndConfirm" @cancel="showEndPicker = false" />
    </Popup>
  </div>
</template>

<script setup>
  import { ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { NavBar, CellGroup, Cell, Field, Button, Popup, Picker, DatePicker, showToast } from 'vant'
  import { hrApi } from '@/api'
  import { useHrSubmission } from './useHrSubmission'

  const router = useRouter()
  const showTypePicker = ref(false)
  const showStartPicker = ref(false)
  const showEndPicker = ref(false)
  const startDate = ref([])
  const endDate = ref([])
  const form = ref({ type: '', startDate: '', endDate: '', duration: '', reason: '' })
  const { submitting, completed, submit } = useHrSubmission(form)

  const leaveTypes = ['事假', '病假', '年假', '婚假', '产假', '丧假', '调休']
    .map((type) => ({ text: type, value: type }))

  const onTypeConfirm = ({ selectedOptions, selectedValues }) => {
    form.value.type = selectedOptions?.[0]?.value || selectedValues?.[0] || ''
    showTypePicker.value = false
  }
  const onStartConfirm = ({ selectedValues }) => {
    form.value.startDate = selectedValues.join('-')
    showStartPicker.value = false
  }
  const onEndConfirm = ({ selectedValues }) => {
    form.value.endDate = selectedValues.join('-')
    showEndPicker.value = false
  }

  const handleSubmit = async () => {
    if (submitting.value || completed.value) return
    if (!form.value.type) return showToast('请选择请假类型')
    if (!form.value.startDate) return showToast('请选择开始日期')
    if (!form.value.endDate) return showToast('请选择结束日期')
    if (form.value.endDate < form.value.startDate) return showToast('结束日期不能早于开始日期')
    const duration = Number(form.value.duration)
    if (!Number.isFinite(duration) || duration <= 0) return showToast('请填写有效的请假天数')
    if (!form.value.reason.trim()) return showToast('请填写请假事由')

    await submit(snapshot => hrApi.createLeaveRequest({ ...snapshot, duration, reason: snapshot.reason.trim() }), '请假申请已提交')
  }
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 0 12px var(--app-bottom-space); }
  .submit-area { padding: 20px 16px; }
</style>
