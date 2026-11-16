<template>
  <div class="create-page">
    <NavBar title="新建首件检验" left-arrow @click-left="$router.go(-1)" />

    <div class="content-container">
      <Form @submit="onSubmit">
        <CellGroup inset title="生产任务信息">
          <Field
            v-model="form.referenceNo"
            name="referenceNo"
            label="关联工单号"
            placeholder="请选择生产中的任务"
            readonly
            is-link
            :rules="[{ required: true, message: '请选择生产任务' }]"
            @click="openSources"
          />
          <Field
            v-model="form.productName"
            name="productName"
            readonly
            label="产品名称"
            placeholder="选择任务后自动填充"
            :rules="[{ required: true, message: '请选择有效生产任务' }]"
          />
          <Field
            v-model="form.productCode"
            name="productCode"
            readonly
            label="产品编码"
            placeholder="选择任务后自动填充"
          />
          <Field
            v-model="form.productSpecs"
            name="productSpecs"
            readonly
            label="产品型号"
            placeholder="选择任务后自动填充"
          />
          <Field
            v-model="form.batchNo"
            name="batchNo"
            label="批次号"
            placeholder="留空由系统按工单生成"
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

        <CellGroup inset title="数量信息">
          <Field
            v-model="form.quantity"
            name="quantity"
            label="生产数量"
            type="number"
            placeholder="请输入生产数量"
            :rules="[{ required: true, message: '请输入生产数量' }]"
          />
          <Field
            v-model="form.firstArticleQty"
            name="firstArticleQty"
            label="首检抽样数"
            type="number"
            placeholder="留空按首检规则计算"
          />
          <Field v-model="form.unit" name="unit" label="单位" placeholder="件" />
        </CellGroup>

        <CellGroup inset title="检验信息">
          <Field
            v-model="form.plannedDate"
            name="plannedDate"
            label="计划检验日期"
            placeholder="请选择检验日期"
            readonly
            is-link
            :rules="[{ required: true, message: '请选择检验日期' }]"
            @click="openDatePicker"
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

        <div class="submit-section" v-permission="['quality:first-article:create', 'quality:inspections:create']">
          <Button
            v-if="!submitCompleted"
            round
            block
            type="primary"
            native-type="submit"
            :loading="submitting"
          >
            提交首检单
          </Button>
          <template v-else>
            <p class="submit-result" role="status">首件检验单已创建</p>
            <Button round block type="primary" @click="returnToList">返回首检列表</Button>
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
    inspectionType: 'first_article',
    listPath: '/quality/first-article',
    fetchSources: (params) =>
      qualityApi.getProductionSources({ ...params, inspectionType: 'first_article' }),
    createInspection: (data) => qualityApi.createFirstArticleInspection(data),
    successMessage: '首件检验单创建成功',
    errorContext: '创建首件检验失败',
    initialFields: { firstArticleQty: '' },
    buildExtraPayload: (currentForm) => ({
      taskId: currentForm.referenceId,
      productionQuantity: Number(currentForm.quantity),
      firstArticleQty: currentForm.firstArticleQty ? Number(currentForm.firstArticleQty) : undefined
    })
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
