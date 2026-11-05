<!--
/**
 * CreateInbound.vue
 * @description 新建入库单页面 - 支持物料搜索选择和仓库动态加载
 * @date 2026-04-14
 * @version 2.0.0
 */
-->
<template>
  <div class="create-page">
    <NavBar title="新建入库单" left-arrow @click-left="$router.go(-1)" />

    <Form :disabled="formLocked" @submit="onSubmit">
      <CellGroup inset title="基本信息">
        <Field
          v-model="form.inboundTypeLabel"
          is-link
          readonly
          label="入库类型"
          placeholder="请选择"
          @click="showTypePicker = true"
          :rules="[{ required: true, message: '请选择入库类型' }]"
        />
        <Popup v-model:show="showTypePicker" round position="bottom">
          <Picker
            :columns="typeOptions"
            @cancel="showTypePicker = false"
            @confirm="onTypeConfirm"
          />
        </Popup>

        <Field
          v-model="form.locationName"
          is-link
          readonly
          label="目标仓库"
          placeholder="请选择仓库"
          @click="showWarehousePicker = true"
          :rules="[{ required: true, message: '请选择仓库' }]"
        />
        <Popup v-model:show="showWarehousePicker" round position="bottom">
          <Picker
            :columns="warehouseOptions"
            :loading="warehouseLoading"
            @cancel="showWarehousePicker = false"
            @confirm="selectWarehouse"
          />
        </Popup>

        <Field v-model="form.referenceNo" label="来源单号" placeholder="选填" />

        <Field
          v-model="form.remarks"
          type="textarea"
          rows="2"
          autosize
          label="备注说明"
          placeholder="选填补充说明"
        />
      </CellGroup>

      <CellGroup inset title="入库物料">
        <div v-for="(item, index) in form.items" :key="index" class="material-item">
          <div class="item-header">
            <span>物料明细 {{ index + 1 }}</span>
            <Icon
              name="delete-o"
              color="var(--color-danger)"
              size="18"
              @click="removeItem(index)"
              v-if="form.items.length > 1"
            />
          </div>
          <Field
            v-model="item.materialName"
            is-link
            readonly
            label="选择物料"
            placeholder="点击搜索物料"
            @click="openMaterialPicker(index)"
            :rules="[{ required: true, message: '请选择物料' }]"
          />
          <Field
            v-model="item.quantity"
            label="入库数量"
            placeholder="必填"
            type="number"
            :rules="[{ required: true, message: '请输入数量' }]"
          />
        </div>
        <div class="add-btn-wrapper">
          <Button plain type="default" size="small" icon="plus" @click="addItem"
            >添加物料明细</Button
          >
        </div>
      </CellGroup>

      <div class="submit-wrapper">
        <Button
          round
          block
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="formLocked"
        >
          提交入库单
        </Button>
      </div>
    </Form>

    <div v-if="submissionNotice" class="submit-wrapper">
      <NoticeBar wrapable :text="submissionNotice" />
      <Button
        v-if="submissionUncertain"
        block
        type="primary"
        :disabled="submitDisabled"
        @click="retrySubmission"
      >
        核对并继续原提交
      </Button>
      <Button v-if="recoveryError" block @click="restoreRecovery">重新读取恢复信息</Button>
      <Button block @click="router.replace('/inventory/inbound')">查看入库单列表</Button>
    </div>

    <!-- 物料搜索弹窗 -->
    <Popup v-model:show="showMaterialPicker" round position="bottom" :style="{ height: '60%' }">
      <div class="material-search-popup">
        <div class="popup-header">
          <span class="popup-title">选择物料</span>
          <Icon name="cross" size="20" @click="showMaterialPicker = false" />
        </div>
        <Search
          v-model="materialKeyword"
          placeholder="输入物料名称或编码搜索"
          @search="searchMaterials"
          @update:model-value="onMaterialKeywordChange"
        />
        <div class="material-list" v-if="materialList.length > 0">
          <Cell
            v-for="mat in materialList"
            :key="mat.id"
            :title="mat.name || mat.materialName"
            :label="`编码: ${mat.code || mat.materialCode || '--'} | 规格: ${mat.specs || mat.specification || '--'}`"
            is-link
            @click="onMaterialSelect(mat)"
          />
        </div>
        <Empty v-else-if="!materialLoading" description="输入关键字搜索物料" image="search" />
        <Loading v-if="materialLoading" class="loading-center" />
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Form,
    Field,
    CellGroup,
    Button,
    Popup,
    Picker,
    Icon,
    Search,
    Cell,
    Empty,
    Loading,
    NoticeBar,
    showToast
  } from 'vant'
  import { inventoryApi } from '@/api'
  import { useInventoryCreateForm } from '@/composables/useInventoryCreateForm'
  import { getBusinessDate } from '@/utils/format'

  const router = useRouter()
  const showTypePicker = ref(false)
  const typeOptions = [
    { text: '生产入库', value: 'production' },
    { text: '退货入库', value: 'return' },
    { text: '其他入库', value: 'other' }
  ]

  const form = reactive({
    inboundTypeLabel: '其他入库',
    inboundType: 'other',
    locationId: null,
    locationName: '',
    referenceNo: '',
    remarks: '',
    items: [{ materialId: '', materialName: '', quantity: '', unitId: null }]
  })
  const {
    submitting,
    formLocked,
    submitDisabled,
    submissionUncertain,
    submissionNotice,
    recoveryError,
    submit,
    retrySubmission,
    restoreRecovery,
    showWarehousePicker,
    warehouseOptions,
    warehouseLoading,
    selectWarehouse,
    showMaterialPicker,
    materialKeyword,
    materialList,
    materialLoading,
    openMaterialPicker,
    onMaterialKeywordChange,
    searchMaterials,
    onMaterialSelect
  } = useInventoryCreateForm({
    form,
    documentType: 'inbound',
    createDocument: inventoryApi.createInbound,
    successMessage: '新建入库单成功',
    onCreated: () => router.back(),
    onClosePickers: () => {
      showTypePicker.value = false
    }
  })

  const onTypeConfirm = ({ selectedOptions }) => {
    if (formLocked.value || !selectedOptions?.[0]) return
    form.inboundTypeLabel = selectedOptions[0].text
    form.inboundType = selectedOptions[0].value
    showTypePicker.value = false
  }

  const addItem = () => {
    if (formLocked.value) return
    form.items.push({ materialId: '', materialName: '', quantity: '', unitId: null })
  }
  const removeItem = (index) => {
    if (!formLocked.value) form.items.splice(index, 1)
  }

  const onSubmit = async () => {
    if (formLocked.value) return
    if (form.items.some((item) => !item.materialId || !item.quantity)) {
      showToast('物料明细填写不完整')
      return
    }
    if (!form.locationId) {
      showToast('请选择仓库')
      return
    }

    await submit({
      inboundType: form.inboundType,
      locationId: form.locationId,
      referenceNo: form.referenceNo || null,
      remarks: form.remarks,
      status: 'draft',
      inboundDate: getBusinessDate(),
      items: form.items.map((item) => ({
        materialId: Number(item.materialId),
        quantity: Number(item.quantity),
        unitId: item.unitId || null,
        locationId: form.locationId
      }))
    })
  }
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background-color: var(--van-background-2);
    padding-bottom: var(--app-bottom-space);
  }
  .material-item {
    background: var(--van-background);
    margin-bottom: 8px;
    border-bottom: 1px dashed var(--van-border-color);
    padding-bottom: 8px;
  }
  .item-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 16px;
    font-size: 0.875rem;
    color: var(--van-text-color-2);
    background: var(--van-background-2);
  }
  .add-btn-wrapper {
    padding: 10px 16px;
  }
  .submit-wrapper {
    margin: 24px 16px;
  }
  .material-search-popup {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .popup-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 14px 16px;
    font-size: 1rem;
    font-weight: 600;
    border-bottom: 1px solid var(--van-border-color);
  }
  .popup-title {
    font-weight: 600;
  }
  .material-list {
    flex: 1;
    overflow-y: auto;
  }
  .loading-center {
    display: flex;
    justify-content: center;
    padding: 24px;
  }
</style>
