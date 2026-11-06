<template>
  <div class="create-page">
    <NavBar title="新增部门" left-arrow @click-left="router.back()" />

    <div class="content">
      <Form ref="formRef">
        <CellGroup inset title="部门信息">
          <Field :disabled="submitting || completed" v-model="form.code" name="code" label="部门编码" placeholder="请输入部门编码" :rules="[{ required: true, message: '请输入部门编码' }]" />
          <Field :disabled="submitting || completed" v-model="form.name" name="name" label="部门名称" placeholder="请输入部门名称" :rules="[{ required: true, message: '请输入部门名称' }]" />
          <Cell title="上级部门" is-link :value="parentName" @click="!submitting && !completed && (showParentPicker = true)" />
          <Field :disabled="submitting || completed" v-model="form.phone" name="phone" label="联系电话" placeholder="请输入联系电话" />
          <Field :disabled="submitting || completed" v-model="form.remark" name="remark" label="备注" type="textarea" rows="3" autosize />
        </CellGroup>
      </Form>

      <div class="submit-area">
        <Button type="primary" block round :loading="submitting" :disabled="completed" @click="handleSubmit">保存部门</Button>
      </div>
    </div>

    <Popup v-model:show="showParentPicker" round position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <Cell title="无上级部门" clickable @click="pickParent(null)" />
        <div class="picker-list">
          <Cell v-if="departmentLoading" title="正在加载部门..." />
          <Cell v-else-if="departmentError" title="部门读取失败，点击重试" clickable @click="fetchDepartments" />
          <Cell v-for="item in departments" :key="item.id" :title="item.name" :label="item.code" clickable @click="pickParent(item)" />
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { computed, onMounted, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Field, Form, NavBar, Popup } from 'vant'
  import { systemApi } from '@/api'
  import { extractApiList } from '@/utils/apiHelper'
  import { flattenTree } from '@/utils/treeData'
  import { usePageRequestScope } from '@/composables/usePageRequestScope'
  import { useHrSubmission } from './useHrSubmission'

  const router = useRouter()
  const formRef = ref()
  const showParentPicker = ref(false)
  const departments = ref([])
  const departmentLoading = ref(false)
  const departmentError = ref(false)
  const scope = usePageRequestScope()

  const form = reactive({
    code: '',
    name: '',
    parentId: null,
    phone: '',
    remark: '',
    status: 1
  })
  const { submitting, completed, submit } = useHrSubmission(form)

  const parentName = computed(() => {
    const current = departments.value.find((item) => String(item.id) === String(form.parentId))
    return current?.name || '无上级部门'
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

  const pickParent = (item) => {
    if (submitting.value || completed.value) return
    form.parentId = item?.id || null
    showParentPicker.value = false
  }

  const handleSubmit = async () => {
    if (submitting.value || completed.value) return
    await submit(async (snapshot, isCurrent) => {
      await formRef.value?.validate()
      if (!isCurrent()) return
      if (!snapshot.code.trim() || !snapshot.name.trim()) throw new Error('请填写部门编码和名称')
      return systemApi.createDepartment({
        ...snapshot,
        code: snapshot.code.trim(),
        name: snapshot.name.trim()
      })
    }, '部门已创建')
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
