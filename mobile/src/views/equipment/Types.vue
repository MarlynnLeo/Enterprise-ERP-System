<!--
/**
 * Types.vue
 * @description 设备类别管理
 */
-->
<template>
  <UniversalListPage :key="listKey" :config="pageConfig" :api-function="loadTypes" />

  <Popup v-model:show="showCreatePopup" round position="bottom" :close-on-click-overlay="!submitting" :style="{ height: '70%' }">
    <div class="type-editor">
      <div class="editor-title">新增设备类别</div>
      <Form ref="formRef" :disabled="submitting">
        <CellGroup inset>
          <Field
            v-model="form.code"
            name="code"
            label="类别编码"
            placeholder="如 CNC"
            :rules="[{ required: true, message: '请输入类别编码' }]"
          />
          <Field
            v-model="form.name"
            name="name"
            label="类别名称"
            placeholder="请输入类别名称"
            :rules="[{ required: true, message: '请输入类别名称' }]"
          />
          <Field v-model="form.manufacturer" name="manufacturer" label="默认厂商" placeholder="选填" />
          <Field
            v-model="form.description"
            name="description"
            label="说明"
            type="textarea"
            rows="3"
            autosize
            placeholder="请输入类别说明"
          />
        </CellGroup>
      </Form>
      <div class="submit-area">
        <Button block round type="primary" :loading="submitting" @click="handleCreate">保存类别</Button>
      </div>
    </div>
  </Popup>
</template>

<script setup>
  import { computed, reactive, ref, watch, onBeforeUnmount } from 'vue'
  import { Button, CellGroup, Field, Form, Popup, showToast } from 'vant'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { equipmentApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const authStore = useAuthStore()
  const listKey = ref(0)
  const formRef = ref()
  const submitting = ref(false)
  const showCreatePopup = ref(false)
  let active = true
  let editorVersion = 0
  onBeforeUnmount(() => { active = false; editorVersion++ })
  watch(showCreatePopup, show => { if (!show) editorVersion++ }, { flush: 'sync' })

  const form = reactive({
    code: '',
    name: '',
    manufacturer: '',
    description: ''
  })

  const resetForm = () => {
    form.code = ''
    form.name = ''
    form.manufacturer = ''
    form.description = ''
  }

  const openCreatePopup = () => {
    if (submitting.value || !authStore.hasPermission('production:equipment:create')) return
    editorVersion++
    resetForm()
    showCreatePopup.value = true
  }

  const pageConfig = computed(() => ({
    title: '设备类别',
    showDataYear: false,
    searchPlaceholder: '搜索类别名称或编码',

    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '启用', value: 'active' }
    ],

    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'cluster-o',
      status: {
        field: 'status',
        map: {
          active: { text: '启用', class: 'status-success' },
          inactive: { text: '停用', class: 'status-warning' }
        }
      },

      details: [
        { label: '设备数量', field: 'count', suffix: '台' },
        { label: '默认厂商', field: 'manufacturer' }
      ]
    },

    headerActions: [
      { icon: 'plus', label: '新增类别', action: 'create', permission: 'production:equipment:create', handler: openCreatePopup }
    ]
  }))

  const loadTypes = async (params = {}) => {
    return await equipmentApi.getTypes(params)
  }

  const handleCreate = async () => {
    if (!active || !showCreatePopup.value || submitting.value || !authStore.hasPermission('production:equipment:create')) return
    submitting.value = true
    const editor = editorVersion
    const generation = authStore.getSessionGeneration?.()
    const isCurrent = () => active && showCreatePopup.value && editor === editorVersion && generation === authStore.getSessionGeneration?.()
    const payload = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()]))
    try {
      await formRef.value?.validate()
      if (!isCurrent() || !authStore.hasPermission('production:equipment:create')) return
      if (!payload.code || !payload.name) return showToast('请填写类别编码和名称')
      await equipmentApi.createType(payload)
      if (!isCurrent()) return
      showToast({ type: 'success', message: '设备类别已创建' })
      showCreatePopup.value = false
      listKey.value += 1
    } catch (error) {
      if (isCurrent()) showToast(getApiErrorMessage(error, '保存设备类别失败，请重试'))
    } finally {
      submitting.value = false
    }
  }
</script>

<style lang="scss" scoped>
  .type-editor {
    min-height: 100%;
    background: var(--bg-primary);
    padding: 12px 0 var(--app-bottom-space);
  }

  .editor-title {
    padding: 8px 16px 12px;
    font-size: 17px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .submit-area {
    padding: 20px 16px;
  }
</style>
