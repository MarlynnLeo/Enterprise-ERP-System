<template>
  <div class="create-page">
    <NavBar title="新员工入职" left-arrow @click-left="router.back()">
      <template #right>
        <Button type="primary" size="small" :loading="submitting" :disabled="completed" @click="handleSubmit">保存</Button>
      </template>
    </NavBar>

    <div class="content">
      <Form ref="formRef">
        <CellGroup inset title="员工信息">
          <Field :disabled="submitting || completed" v-model="form.employeeNo" name="employeeNo" label="工号" placeholder="请输入员工工号" :rules="[{ required: true, message: '请输入员工工号' }]" />
          <Field :disabled="submitting || completed" v-model="form.name" name="name" label="姓名" placeholder="请输入员工姓名" :rules="[{ required: true, message: '请输入员工姓名' }]" />
          <Cell title="部门" is-link :value="departmentName" @click="!submitting && !completed && (showDepartmentPicker = true)" />
          <Field :disabled="submitting || completed" v-model="form.idCard" name="idCard" label="身份证号" placeholder="请输入身份证号" />
          <Field :disabled="submitting || completed" v-model="form.joinDate" name="joinDate" label="入职日期" type="date" />
        </CellGroup>

        <CellGroup inset title="薪资信息">
          <Field :disabled="submitting || completed" v-model="form.baseSalary" name="baseSalary" label="基本工资" type="number" placeholder="0.00" />
          <Field :disabled="submitting || completed" v-model="form.splitBaseSalary" name="splitBaseSalary" label="拆分基数" type="number" placeholder="0.00" />
          <Cell title="社保公积金" is-link :value="form.insuranceType" @click="!submitting && !completed && (showInsurancePicker = true)" />
        </CellGroup>
      </Form>

      <div class="submit-area">
        <Button type="primary" block round :loading="submitting" :disabled="completed" @click="handleSubmit">保存员工</Button>
      </div>
    </div>

    <Popup v-model:show="showDepartmentPicker" round position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <Search v-model="departmentKeyword" placeholder="搜索部门" />
        <div class="picker-list">
          <Cell v-if="departmentLoading" title="正在加载部门..." />
          <Cell v-else-if="departmentError" title="部门读取失败，点击重试" clickable @click="fetchDepartments" />
          <Cell title="不选择部门" clickable @click="pickDepartment(null)" />
          <Cell v-for="item in filteredDepartments" :key="item.id" :title="item.name" :label="item.code" clickable @click="pickDepartment(item)" />
        </div>
      </div>
    </Popup>

    <Popup v-model:show="showInsurancePicker" round position="bottom">
      <Picker :columns="insuranceOptions" @confirm="onInsuranceConfirm" @cancel="showInsurancePicker = false" />
    </Popup>
  </div>
</template>

<script setup>
import { getBusinessDate } from '@/utils/format'

  import { computed, onMounted, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Field, Form, NavBar, Picker, Popup, Search } from 'vant'
  import { hrApi, systemApi } from '@/api'
  import { extractApiList } from '@/utils/apiHelper'
  import { flattenTree } from '@/utils/treeData'
  import { usePageRequestScope } from '@/composables/usePageRequestScope'
  import { useHrSubmission } from './useHrSubmission'

  const router = useRouter()
  const formRef = ref()
  const showDepartmentPicker = ref(false)
  const showInsurancePicker = ref(false)
  const departmentKeyword = ref('')
  const departments = ref([])
  const departmentLoading = ref(false)
  const departmentError = ref(false)
  const scope = usePageRequestScope()

  const form = reactive({
    employeeNo: '',
    name: '',
    departmentId: '',
    idCard: '',
    joinDate: getBusinessDate(),
    baseSalary: '',
    splitBaseSalary: '',
    insuranceType: '有社有公'
  })
  const { submitting, completed, submit } = useHrSubmission(form)

  const insuranceOptions = [
    { text: '有社保有公积金', value: '有社有公' },
    { text: '有社保无公积金', value: '有社无公' },
    { text: '无社保无公积金', value: '无社无公' }
  ]

  const departmentName = computed(() => {
    const current = departments.value.find((item) => String(item.id) === String(form.departmentId))
    return current?.name || '请选择'
  })

  const filteredDepartments = computed(() => {
    const keyword = departmentKeyword.value.trim().toLowerCase()
    if (!keyword) return departments.value
    return departments.value.filter((item) =>
      [item.name, item.code].some((value) => String(value || '').toLowerCase().includes(keyword))
    )
  })

  const fetchDepartments = async () => {
    const isCurrent = scope.start('departments')
    if (!isCurrent()) return
    departmentLoading.value = true
    departmentError.value = false
    try {
      const response = await systemApi.getDepartments()
      if (isCurrent()) departments.value = flattenTree(extractApiList(response))
    } catch { if (isCurrent()) departmentError.value = true }
    finally { if (isCurrent()) departmentLoading.value = false }
  }

  const pickDepartment = (item) => {
    if (submitting.value || completed.value) return
    form.departmentId = item?.id || ''
    showDepartmentPicker.value = false
  }

  const onInsuranceConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value) return
    form.insuranceType = selectedOptions[0]?.value || insuranceOptions[0].value
    showInsurancePicker.value = false
  }

  const handleSubmit = async () => {
    if (submitting.value || completed.value) return
    await submit(async (snapshot, isCurrent) => {
      await formRef.value?.validate()
      if (!isCurrent()) return
      if (!snapshot.employeeNo.trim() || !snapshot.name.trim()) throw new Error('请填写工号和姓名')
      const baseSalary = Number(snapshot.baseSalary || 0)
      const splitBaseSalary = Number(snapshot.splitBaseSalary || 0)
      if (![baseSalary, splitBaseSalary].every(value => Number.isFinite(value) && value >= 0)) throw new Error('薪资基数必须为有效的非负数')
      return hrApi.createEmployee({ ...snapshot, employeeNo: snapshot.employeeNo.trim(), name: snapshot.name.trim(),
        departmentId: snapshot.departmentId || null, idCard: snapshot.idCard || null, joinDate: snapshot.joinDate || null, baseSalary, splitBaseSalary })
    }, '员工已创建')
  }

  onMounted(fetchDepartments)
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
