<template>
  <div class="page-container">
    <NavBar title="加班申请" left-arrow @click-left="router.back()" />
    <div class="page-body">
      <CellGroup inset title="加班信息">
        <Cell title="加班日期" is-link :value="form.date || '请选择'" @click="!submitting && !completed && (showDatePicker = true)" />
        <Field :disabled="submitting || completed" v-model="form.startTime" label="开始时间" placeholder="如 18:00" />
        <Field :disabled="submitting || completed" v-model="form.endTime" label="结束时间" placeholder="如 21:00" />
        <Field :disabled="submitting || completed" v-model="form.hours" label="加班时长(h)" type="number" placeholder="请输入小时数" />
        <Cell title="加班类型" is-link :value="form.type || '请选择'" @click="!submitting && !completed && (showTypePicker = true)" />
        <Field :disabled="submitting || completed" v-model="form.reason" type="textarea" rows="3" label="加班原因" placeholder="请输入加班原因" autosize />
      </CellGroup>
      <div class="submit-area">
        <Button type="primary" block round :loading="submitting" :disabled="completed" @click="handleSubmit">提交申请</Button>
      </div>
    </div>

    <Popup v-model:show="showDatePicker" round position="bottom">
      <DatePicker v-model="dateVal" title="选择加班日期" @confirm="onDateConfirm" @cancel="showDatePicker = false" />
    </Popup>
    <Popup v-model:show="showTypePicker" round position="bottom">
      <Picker :columns="overtimeTypes" @confirm="onTypeConfirm" @cancel="showTypePicker = false" />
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
  const showDatePicker = ref(false)
  const showTypePicker = ref(false)
  const dateVal = ref([])
  const form = ref({ date: '', startTime: '', endTime: '', hours: '', type: '', reason: '' })
  const { submitting, completed, submit } = useHrSubmission(form)

  const overtimeTypes = ['工作日加班', '周末加班', '节假日加班']
    .map((type) => ({ text: type, value: type }))

  const onDateConfirm = ({ selectedValues }) => {
    form.value.date = selectedValues.join('-')
    showDatePicker.value = false
  }
  const onTypeConfirm = ({ selectedOptions, selectedValues }) => {
    form.value.type = selectedOptions?.[0]?.value || selectedValues?.[0] || ''
    showTypePicker.value = false
  }

  const handleSubmit = async () => {
    if (submitting.value || completed.value) return
    if (!form.value.date) return showToast('请选择加班日期')
    const hours = Number(form.value.hours)
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24) return showToast('请填写0至24小时内的有效加班时长')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.value.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.value.endTime) || form.value.startTime >= form.value.endTime) return showToast('请填写同日有效的起止时间')
    if (!form.value.type) return showToast('请选择加班类型')
    if (!form.value.reason.trim()) return showToast('请填写加班原因')

    await submit(snapshot => hrApi.createOvertimeRequest({ ...snapshot, hours, reason: snapshot.reason.trim() }), '加班申请已提交')
  }
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 0 12px var(--app-bottom-space); }
  .submit-area { padding: 20px 16px; }
</style>
