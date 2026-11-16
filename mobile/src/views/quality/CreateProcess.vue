<!--
/**
 * CreateProcess.vue
 * @description 新建过程检验页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <div class="create-page">
    <NavBar title="新建过程检验" left-arrow @click-left="$router.go(-1)" />

    <div class="content-container">
      <Form @submit="onSubmit">
        <!-- 基本信息 -->
        <CellGroup inset title="基本信息">
          <Field
            v-model="form.batchNo"
            name="batchNo"
            label="批次号"
            placeholder="请输入批次号"
            :rules="[{ required: true, message: '请输入批次号' }]"
          />
          <Field
            v-model="form.productName"
            name="productName"
            readonly
            label="产品名称"
            placeholder="请输入产品名称"
            :rules="[{ required: true, message: '请输入产品名称' }]"
          />
          <Field
            v-model="form.productCode"
            name="productCode"
            readonly
            label="产品编码"
            placeholder="请输入产品编码"
          />
          <Field
            v-model="form.productSpecs"
            name="productSpecs"
            readonly
            label="产品型号"
            placeholder="选择任务后自动填充"
          />
          <Field
            v-model="form.referenceNo"
            name="referenceNo"
            label="关联工单号"
            placeholder="请选择生产任务"
            readonly
            is-link
            @click="openSources"
            :rules="[{ required: true, message: '请选择生产任务' }]"
          />
        </CellGroup>

        <CellGroup inset title="检验依据">
          <Field
            v-model="templateName"
            label="检验模板"
            readonly
            is-link
            placeholder="请选择适用模板"
            @click="openTemplates"
          />
        </CellGroup>

        <!-- 工序信息 -->
        <CellGroup inset title="工序信息">
          <Field
            v-model="form.processName"
            name="processName"
            label="工序名称"
            placeholder="请输入工序名称"
          />
          <Field
            v-model="form.quantity"
            name="quantity"
            label="检验数量"
            type="number"
            placeholder="请输入检验数量"
            :rules="[{ required: true, message: '请输入检验数量' }]"
          />
          <Field v-model="form.unit" name="unit" label="单位" placeholder="件/kg/m" />
        </CellGroup>

        <!-- 检验信息 -->
        <CellGroup inset title="检验信息">
          <Field
            v-model="form.plannedDate"
            name="plannedDate"
            label="计划检验日期"
            placeholder="请选择检验日期"
            readonly
            is-link
            @click="openDatePicker"
            :rules="[{ required: true, message: '请选择检验日期' }]"
          />
          <Field
            v-model="form.note"
            name="note"
            label="备注"
            type="textarea"
            placeholder="请输入备注信息"
            rows="3"
            autosize
          />
        </CellGroup>

        <div class="submit-section" v-permission="'quality:process:create'">
          <Button
            v-if="!submitCompleted"
            round
            block
            type="primary"
            native-type="submit"
            :loading="submitting"
          >
            提交检验单
          </Button>
          <template v-else>
            <p class="submit-result" role="status">检验单已创建</p>
            <Button round block type="primary" @click="returnToList">返回检验列表</Button>
          </template>
        </div>
      </Form>
    </div>

    <Popup :show="showSourcePicker" position="bottom" round @update:show="onSourcePickerChange">
      <Picker
        title="选择生产任务"
        :columns="sourceOptions"
        @confirm="selectSource"
        @cancel="closeSources"
      />
    </Popup>
    <Popup :show="showTemplatePicker" position="bottom" round @update:show="onTemplatePickerChange">
      <Picker
        title="选择检验模板"
        :columns="templateOptions"
        @confirm="selectTemplate"
        @cancel="closeTemplates"
      />
    </Popup>
    <!-- 日期选择器 -->
    <Popup v-model:show="showDatePicker" position="bottom" round>
      <DatePicker
        v-model="currentDate"
        title="选择检验日期"
        @confirm="onDateConfirm"
        @cancel="showDatePicker = false"
      />
    </Popup>
  </div>
</template>

<script setup>
  import { NavBar, Form, Field, CellGroup, Button, Popup, DatePicker, Picker } from 'vant'
  import { qualityApi } from '@/api'
  import { useQualityInspectionCreate } from '@/composables/useQualityInspectionCreate'

  const {
    form,
    sourceOptions,
    templateOptions,
    templateName,
    showSourcePicker,
    showTemplatePicker,
    showDatePicker,
    submitting,
    submitCompleted,
    currentDate,
    openSources,
    openTemplates,
    selectSource,
    selectTemplate,
    closeSources,
    closeTemplates,
    onSourcePickerChange,
    onTemplatePickerChange,
    openDatePicker,
    onDateConfirm,
    returnToList,
    onSubmit
  } = useQualityInspectionCreate({
    inspectionType: 'process',
    fetchSources: (params) =>
      qualityApi.getProductionSources({ ...params, inspectionType: 'process' }),
    createInspection: (data) => qualityApi.createProcessInspection(data),
    successMessage: '过程检验单创建成功',
    errorContext: '创建过程检验失败',
    initialFields: { processName: '' },
    buildExtraPayload: (form) => ({ processName: form.processName || undefined })
  })
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background-color: var(--van-background-2);
  }

  .content-container {
    padding: 12px;
  }

  .submit-result {
    margin: 0 0 12px;
    text-align: center;
  }

  .submit-section {
    padding: 24px 16px;
  }
</style>
