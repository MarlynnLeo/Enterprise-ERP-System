<!--
/**
 * CreateMaterial.vue - 新建物料
 * @description 移动端新建物料表单（与网页端字段完全对齐）
 * @date 2026-04-20
 * @version 2.0.0
 */
-->
<template>
  <div class="create-page">
    <NavBar :title="isEdit ? '编辑物料' : '新建物料'" left-arrow @click-left="router.back()">
      <template #right>
        <Button type="primary" size="small" @click="submitForm" :loading="submitting" :disabled="completed || imagesBusy || !loadReady || optionsLoading || codeLoading">保存</Button>
      </template>
    </NavBar>

    <div class="content-container">
      <div v-if="loadError" class="form-section"><p>加载物料失败，请重试后再保存。</p><Button @click="loadMaterialForEdit">重新加载物料</Button></div>
      <div v-if="optionsError" class="form-section"><p>{{ optionsError }}</p><Button :loading="optionsLoading" @click="loadOptions">重新加载选项</Button></div>
      <Form @submit="submitForm" ref="formRef" :disabled="submitting || !loadReady || codeLoading">
        <!-- 基本信息 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">📋</span>基本信息
          </div>
          <Field
            v-model="selectedProductCategoryName"
            name="productCategoryId"
            label="物料大类"
            placeholder="请选择物料大类"
            readonly
            is-link
            @click="showProductCategoryPicker = true"
            :rules="[{ required: true, message: '请选择物料大类' }]"
          />
          <Field
            v-model="form.code"
            name="code"
            label="物料编码"
            placeholder="选择大类后自动生成"
            readonly
            right-icon="replay"
            @click-right-icon="regenerateCode"
            :rules="[{ required: true, message: '请生成物料编码' }]"
          />
          <Field
            v-model="form.name"
            name="name"
            label="物料名称"
            placeholder="请输入物料名称"
            :rules="[{ required: true, message: '请输入物料名称' }]"
          />
          <Field
            v-model="selectedCategoryName"
            name="materialType"
            label="物料类型"
            placeholder="请选择物料类型"
            readonly
            is-link
            @click="showCategoryPicker = true"
            :rules="[{ required: true, message: '请选择物料类型' }]"
          />
          <Field
            v-model="form.specs"
            name="specs"
            label="规格型号"
            placeholder="请输入规格型号"
          />
          <Field
            v-model="selectedUnitName"
            name="unitId"
            label="计量单位"
            placeholder="请选择单位"
            readonly
            is-link
            @click="showUnitPicker = true"
            :rules="[{ required: true, message: '请选择计量单位' }]"
          />
        </div>

        <!-- 来源与检验 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">🔍</span>来源与检验
          </div>
          <Field
            v-model="selectedInspectionMethodName"
            name="inspectionMethodId"
            label="检验方式"
            placeholder="请选择检验方式"
            readonly
            is-link
            @click="showInspectionMethodPicker = true"
          />
          <Field
            v-model="selectedMaterialSourceName"
            name="materialSourceId"
            label="物料来源"
            placeholder="请选择物料来源"
            readonly
            is-link
            @click="showMaterialSourcePicker = true"
          />
          <Field
            v-model="selectedSupplierName"
            name="supplierId"
            label="供应商"
            placeholder="请选择供应商"
            readonly
            is-link
            @click="showSupplierPicker = true"
          />
          <Field
            v-model="selectedProductionGroupName"
            name="productionGroupId"
            label="生产组"
            placeholder="请选择生产组"
            readonly
            is-link
            @click="showProductionGroupPicker = true"
          />
        </div>

        <!-- 物料特征 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">🏷️</span>物料特征
          </div>
          <Field
            v-model="form.drawingNo"
            name="drawingNo"
            label="图号"
            placeholder="请输入图号"
          />
          <Field
            v-model="form.colorCode"
            name="colorCode"
            label="色号"
            placeholder="请输入色号"
          />
        </div>

        <!-- 存储信息 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">🏭</span>存储信息
          </div>
          <Field
            v-model="selectedLocationName"
            name="locationId"
            label="仓库"
            placeholder="请选择仓库"
            readonly
            is-link
            @click="showLocationPicker = true"
          />
          <Field
            v-model="selectedManagerName"
            name="managerId"
            label="物料负责人"
            placeholder="请选择负责人"
            readonly
            is-link
            @click="showManagerPicker = true"
          />
          <Field
            v-model="form.locationDetail"
            name="locationDetail"
            label="物料位置"
            placeholder="如：零部件库-3排-4列"
          />
        </div>

        <!-- 价格信息 -->
        <div v-if="canViewPrices" class="form-section">
          <div class="section-title">
            <span class="section-icon">💰</span>价格信息
          </div>
          <Field
            v-model="form.price"
            name="price"
            label="销售价格"
            placeholder="0.00"
            type="number"
            :disabled="!canMaintainPrices"
          />
          <Field
            v-model="form.costPrice"
            name="costPrice"
            label="采购成本"
            placeholder="采购入库时自动更新"
            type="number"
            disabled
          />
          <Field
            v-model="selectedTaxRateName"
            name="taxRate"
            label="税率"
            placeholder="请选择税率"
            readonly
            :is-link="canMaintainPrices"
            :disabled="!canMaintainPrices"
            @click="canMaintainPrices && (showTaxRatePicker = true)"
          />
        </div>

        <!-- 库存参数 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">📦</span>库存参数
          </div>
          <Field
            v-model="form.safetyStock"
            name="safetyStock"
            label="安全库存"
            placeholder="请输入安全库存"
            type="number"
          />
          <Field
            v-model="form.minStock"
            name="minStock"
            label="最小库存"
            placeholder="请输入最小库存"
            type="number"
          />
          <Field
            v-model="form.maxStock"
            name="maxStock"
            label="最大库存"
            placeholder="请输入最大库存"
            type="number"
          />
        </div>

        <!-- 备注 -->
        <div class="form-section">
          <div class="section-title">
            <span class="section-icon">📝</span>备注信息
          </div>
          <Field
            v-model="form.remark"
            name="remark"
            label="备注"
            placeholder="请输入备注（可选）"
            type="textarea"
            rows="3"
          />
        </div>

        <div class="form-section">
          <div class="section-title">图片附件</div>
          <MaterialImages ref="materialImages" :material-id="editId" :editable="canUploadImages" :disabled="submitting" @busy-change="imagesBusy = $event" />
        </div>

        <!-- 底部安全间距 -->
        <div style="height: 20px;"></div>
      </Form>
    </div>

    <!-- 物料大类选择器（搜索模式） -->
    <Popup v-model:show="showProductCategoryPicker" position="bottom" round :style="{ height: '70vh' }">
      <div class="search-picker-container">
        <div class="search-picker-header">
          <span class="search-picker-cancel" @click="showProductCategoryPicker = false">取消</span>
          <span class="search-picker-title">选择物料大类</span>
          <span class="search-picker-spacer"></span>
        </div>
        <div class="search-picker-search">
          <Field v-model="productCategoryKeyword" placeholder="输入编码或名称搜索" clearable left-icon="search" />
        </div>
        <div class="search-picker-list">
          <div
            v-for="item in filteredProductCategories"
            :key="item.value"
            class="search-picker-item"
            :class="{ active: form.productCategoryId === item.value }"
            @click="onProductCategorySelect(item)"
          >
            <span class="search-picker-item-text">{{ item.text }}</span>
            <van-icon v-if="form.productCategoryId === item.value" name="success" class="search-picker-item-check" />
          </div>
          <div v-if="filteredProductCategories.length === 0" class="search-picker-empty">
            无匹配项
          </div>
        </div>
      </div>
    </Popup>

    <!-- 物料类型选择器 -->
    <Popup v-model:show="showCategoryPicker" position="bottom" round>
      <Picker :columns="categoryColumns" @confirm="onCategoryConfirm" @cancel="showCategoryPicker = false" title="选择物料类型" />
    </Popup>

    <!-- 单位选择器 -->
    <Popup v-model:show="showUnitPicker" position="bottom" round>
      <Picker :columns="unitColumns" @confirm="onUnitConfirm" @cancel="showUnitPicker = false" title="选择单位" />
    </Popup>

    <!-- 检验方式选择器 -->
    <Popup v-model:show="showInspectionMethodPicker" position="bottom" round>
      <Picker :columns="inspectionMethodColumns" @confirm="onInspectionMethodConfirm" @cancel="showInspectionMethodPicker = false" title="选择检验方式" />
    </Popup>

    <!-- 物料来源选择器 -->
    <Popup v-model:show="showMaterialSourcePicker" position="bottom" round>
      <Picker :columns="materialSourceColumns" @confirm="onMaterialSourceConfirm" @cancel="showMaterialSourcePicker = false" title="选择物料来源" />
    </Popup>

    <!-- 供应商选择器 -->
    <Popup v-model:show="showSupplierPicker" position="bottom" round>
      <div class="supplier-search-header">
        <Field v-model="supplierSearchKeyword" placeholder="搜索供应商名称或编码" @update:model-value="searchSuppliers" clearable />
      </div>
      <Picker :columns="supplierColumns" @confirm="onSupplierConfirm" @cancel="showSupplierPicker = false" title="选择供应商" />
    </Popup>

    <!-- 生产组选择器 -->
    <Popup v-model:show="showProductionGroupPicker" position="bottom" round>
      <Picker :columns="productionGroupColumns" @confirm="onProductionGroupConfirm" @cancel="showProductionGroupPicker = false" title="选择生产组" />
    </Popup>

    <!-- 仓库选择器 -->
    <Popup v-model:show="showLocationPicker" position="bottom" round>
      <Picker :columns="locationColumns" @confirm="onLocationConfirm" @cancel="showLocationPicker = false" title="选择仓库" />
    </Popup>

    <!-- 物料负责人选择器 -->
    <Popup v-model:show="showManagerPicker" position="bottom" round>
      <Picker :columns="managerColumns" @confirm="onManagerConfirm" @cancel="showManagerPicker = false" title="选择负责人" />
    </Popup>

    <!-- 税率选择器 -->
    <Popup v-model:show="showTaxRatePicker" position="bottom" round>
      <Picker :columns="taxRateColumns" @confirm="onTaxRateConfirm" @cancel="showTaxRatePicker = false" title="选择税率" />
    </Popup>
  </div>
</template>

<script setup>
  import { ref, reactive, computed, onMounted, watch, onBeforeUnmount } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import { NavBar, Button, Form, Field, Popup, Picker, showToast, showLoadingToast, showConfirmDialog } from 'vant'
  import { baseDataApi } from '@/api'
  import { extractApiData, extractApiList, extractApiTotal } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import MaterialImages from '@/components/MaterialImages.vue'
  import { useAuthStore } from '@/stores/auth'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
  import { flattenTree as flattenRecords } from '@/utils/treeData'
  import {
    canMaintainMaterialPrices,
    canViewMaterialPrices,
    isMaskedPriceValue
  } from '@/utils/priceVisibility'

  const router = useRouter()
  const route = useRoute()
  const savedMaterialId = ref(null)
  const isEdit = computed(() => !!(route.params.id || savedMaterialId.value))
  const editId = computed(() => route.params.id || savedMaterialId.value)
  const authStore = useAuthStore()
  const canUploadImages = computed(() => authStore.hasPermission('basedata:materials:update'))
  const canViewPrices = computed(() => canViewMaterialPrices(authStore))
  const canMaintainPrices = computed(() => canMaintainMaterialPrices(authStore))
  const formatTaxRateLabel = (rate) => {
    if (rate === undefined || rate === null || rate === '' || isMaskedPriceValue(rate)) return ''
    const numeric = Number(rate)
    if (!Number.isFinite(numeric)) return ''
    return `${Math.round(numeric * 100)}%`
  }
  const materialImages = ref(null)
  const imagesBusy = ref(false)
  const formRef = ref()
  const submitting = ref(false)
  const completed = ref(false)
  const loadReady = ref(!route.params.id)
  const loadError = ref(false)
  const optionsLoading = ref(false)
  const optionsError = ref('')
  const codeLoading = ref(false)
  let disposed = false
  let loadRequest = 0
  let optionRequest = 0
  let codeRequest = 0
  let supplierRequest = 0
  onBeforeUnmount(() => { disposed = true; loadRequest++; optionRequest++; codeRequest++; supplierRequest++ })

  // 表单数据 - HTTP camel SSOT
  const form = reactive({
    code: '',
    name: '',
    productCategoryId: null,
    categoryId: null,
    inspectionMethodId: null,
    materialSourceId: null,
    unitId: null,
    locationId: null,
    locationDetail: '',
    managerId: null,
    supplierId: null,
    productionGroupId: null,
    materialType: '',
    specs: '',
    drawingNo: '',
    colorCode: '',
    price: '',
    costPrice: '',
    safetyStock: '',
    minStock: '',
    maxStock: '',
    taxRate: 0.13,
    remark: ''
  })
  const blankForm = { ...form }
  const { markSaved } = useUnsavedChanges(() => ({ ...form, pendingImages: Boolean(materialImages.value?.hasPending()) }),
    { busy: computed(() => submitting.value || imagesBusy.value || codeLoading.value) })

  // === 选择器显示状态 ===
  const showProductCategoryPicker = ref(false)
  const showCategoryPicker = ref(false)
  const showUnitPicker = ref(false)
  const showInspectionMethodPicker = ref(false)
  const showMaterialSourcePicker = ref(false)
  const showSupplierPicker = ref(false)
  const showProductionGroupPicker = ref(false)
  const showLocationPicker = ref(false)
  const showManagerPicker = ref(false)
  const showTaxRatePicker = ref(false)

  // === 选中项显示文本 ===
  const selectedProductCategoryName = ref('')
  const selectedCategoryName = ref('')
  const selectedUnitName = ref('')
  const selectedInspectionMethodName = ref('')
  const selectedMaterialSourceName = ref('')
  const selectedSupplierName = ref('')
  const selectedProductionGroupName = ref('')
  const selectedLocationName = ref('')
  const selectedManagerName = ref('')
  const selectedTaxRateName = ref('13%')

  // === 原始数据源 ===
  const productCategories = ref([])
  const categories = ref([])
  const units = ref([])
  const inspectionMethods = ref([])
  const materialSources = ref([])
  const suppliers = ref([])
  const productionGroups = ref([])
  const locations = ref([])
  const managers = ref([])

  // 供应商搜索关键字
  const supplierSearchKeyword = ref('')
  // 物料大类搜索关键字
  const productCategoryKeyword = ref('')

  // === Picker 列数据 ===
  // 将产品大类树形数据展平为一维数组（显示层级缩进）
  const flattenTree = (tree, level = 0) => {
    const result = []
    for (const item of tree) {
      const prefix = level > 0 ? '　'.repeat(level) + '└ ' : ''
      const displayName = item.code ? `${item.code} - ${item.name}` : item.name
      result.push({ text: prefix + displayName, value: item.id })
      if (item.children && item.children.length > 0) {
        result.push(...flattenTree(item.children, level + 1))
      }
    }
    return result
  }

  const productCategoryColumns = computed(() => {
    if (productCategories.value.length === 0) return []
    return flattenTree(productCategories.value)
  })

  // 物料大类搜索过滤
  const filteredProductCategories = computed(() => {
    const keyword = productCategoryKeyword.value?.trim().toLowerCase()
    if (!keyword) return productCategoryColumns.value
    return productCategoryColumns.value.filter(item =>
      item.text.toLowerCase().includes(keyword)
    )
  })

  const MATERIAL_TYPE_OPTIONS = [
    { text: '产成品', value: 'finished_goods' },
    { text: '半成品', value: 'semi_finished' },
    { text: '原材料', value: 'raw_material' },
    { text: '包装物', value: 'packaging' },
    { text: '零部件', value: 'component' }
  ]
  const categoryColumns = computed(() => MATERIAL_TYPE_OPTIONS)
  const unitColumns = computed(() => units.value.map(u => ({ text: u.name, value: u.id })))
  const inspectionMethodColumns = computed(() => inspectionMethods.value.map(m => ({ text: m.name, value: m.id })))
  const materialSourceColumns = computed(() => materialSources.value.map(s => ({ text: s.name, value: s.id })))
  const supplierColumns = computed(() => suppliers.value.map(s => ({ text: `${s.name}${s.code ? ' (' + s.code + ')' : ''}`, value: s.id })))
  const productionGroupColumns = computed(() => productionGroups.value.map(g => ({ text: g.name, value: g.id })))
  const locationColumns = computed(() => locations.value.map(l => ({ text: l.name, value: l.id })))
  const managerColumns = computed(() => managers.value.map(m => ({ text: m.realName || m.nickname || m.username, value: m.id })))

  const taxRateColumns = [
    { text: '0%', value: 0 },
    { text: '1%', value: 0.01 },
    { text: '3%', value: 0.03 },
    { text: '6%', value: 0.06 },
    { text: '9%', value: 0.09 },
    { text: '13%', value: 0.13 }
  ]

  // === 确认回调 ===
  // 物料大类 - 搜索列表点击选中
  const applyPreviousMaterial = (data) => {
    const keptCode = form.code
    const keptCategoryId = form.categoryId
    const keptProductCategoryId = form.productCategoryId
    const copyFields = [
      'name', 'materialType', 'specs', 'drawingNo', 'colorCode',
      'unitId', 'inspectionMethodId', 'materialSourceId', 'locationId', 'locationDetail',
      'managerId', 'supplierId', 'productionGroupId',
      'price', 'costPrice', 'safetyStock', 'minStock', 'maxStock', 'taxRate', 'remark'
    ]
    copyFields.forEach((key) => {
      if (data[key] !== undefined && data[key] !== null && !isMaskedPriceValue(data[key])) {
        form[key] = data[key]
      }
    })
    form.code = keptCode
    form.categoryId = keptCategoryId || data.categoryId || keptProductCategoryId
    form.productCategoryId = keptProductCategoryId
    selectedCategoryName.value = MATERIAL_TYPE_OPTIONS.find((item) => item.value === form.materialType)?.text || selectedCategoryName.value
    selectedUnitName.value = data.unitName || selectedUnitName.value
    selectedInspectionMethodName.value = data.inspectionMethodName || selectedInspectionMethodName.value
    selectedMaterialSourceName.value = data.materialSourceName || selectedMaterialSourceName.value
    selectedSupplierName.value = data.supplierName || selectedSupplierName.value
    selectedProductionGroupName.value = data.productionGroupName || selectedProductionGroupName.value
    selectedLocationName.value = data.locationName || selectedLocationName.value
    selectedManagerName.value = data.managerName || selectedManagerName.value
    const copiedTaxLabel = formatTaxRateLabel(data.taxRate)
    if (copiedTaxLabel) selectedTaxRateName.value = copiedTaxLabel
  }

  const promptCopyPreviousMaterial = async (categoryId) => {
    const request = codeRequest
    try {
      const res = await baseDataApi.getLatestMaterialByCategory({ categoryId })
      if (disposed || request !== codeRequest || submitting.value || String(form.productCategoryId) !== String(categoryId)) return
      const previous = extractApiData(res, null)
      if (!previous?.id) return
      const label = [previous.code, previous.name].filter(Boolean).join(' ')
      await showConfirmDialog({
        title: '复制上一物料',
        message: `该大类下上一个物料是「${label}」。是否复制它的信息？`,
        confirmButtonText: '是',
        cancelButtonText: '否'
      })
      if (disposed || request !== codeRequest || submitting.value || String(form.productCategoryId) !== String(categoryId)) return
      applyPreviousMaterial(previous)
      showToast(`已复制 ${label}`)
    } catch {
      // 用户取消或查询失败时保持空白表单
    }
  }

  const onProductCategorySelect = async (item) => {
    if (submitting.value || codeLoading.value || !loadReady.value) return
    form.productCategoryId = item.value
    form.categoryId = item.value
    selectedProductCategoryName.value = item.text.replace(/^[　└ ]+/, '')
    productCategoryKeyword.value = ''
    showProductCategoryPicker.value = false
    await autoGenerateCode(item.value)
    if (!isEdit.value) {
      await promptCopyPreviousMaterial(item.value)
    }
  }

  const onCategoryConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.materialType = opt.value; selectedCategoryName.value = opt.text }
    showCategoryPicker.value = false
  }

  const onUnitConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.unitId = opt.value; selectedUnitName.value = opt.text }
    showUnitPicker.value = false
  }

  const onInspectionMethodConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.inspectionMethodId = opt.value; selectedInspectionMethodName.value = opt.text }
    showInspectionMethodPicker.value = false
  }

  const onMaterialSourceConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.materialSourceId = opt.value; selectedMaterialSourceName.value = opt.text }
    showMaterialSourcePicker.value = false
  }

  const onSupplierConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.supplierId = opt.value; selectedSupplierName.value = opt.text }
    showSupplierPicker.value = false
  }

  const onProductionGroupConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.productionGroupId = opt.value; selectedProductionGroupName.value = opt.text }
    showProductionGroupPicker.value = false
  }

  const onLocationConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.locationId = opt.value; selectedLocationName.value = opt.text }
    showLocationPicker.value = false
  }

  const onManagerConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.managerId = opt.value; selectedManagerName.value = opt.text }
    showManagerPicker.value = false
  }

  const onTaxRateConfirm = ({ selectedOptions }) => {
    if (submitting.value || completed.value || !loadReady.value) return
    const opt = selectedOptions[0]
    if (opt) { form.taxRate = opt.value; selectedTaxRateName.value = opt.text }
    showTaxRatePicker.value = false
  }

  // === 物料编码自动生成 ===
  // 在产品大类树中递归查找节点
  const findCategoryNode = (targetId, nodes) => {
    for (const node of nodes) {
      if (node.id === targetId) return node
      if (node.children && node.children.length > 0) {
        const found = findCategoryNode(targetId, node.children)
        if (found) return found
      }
    }
    return null
  }

  const autoGenerateCode = async (categoryId) => {
    const request = ++codeRequest
    codeLoading.value = true
    try {
      const node = findCategoryNode(categoryId, productCategories.value)
      if (!node || !node.code) {
        showToast('选中的大类无编码信息')
        return
      }
      // 调用后端获取下一个物料序号
      const res = await baseDataApi.getNextMaterialCode({ prefix: node.code })
      if (disposed || request !== codeRequest || String(form.productCategoryId) !== String(categoryId)) return
      const data = extractApiData(res)
      if (!Number.isSafeInteger(Number(data?.nextSequence)) || Number(data.nextSequence) <= 0) throw new Error('物料编码返回无效')
      form.code = node.code + String(data.nextSequence).padStart(3, '0')
    } catch (e) {
      if (disposed || request !== codeRequest) return
      console.error('自动生成编码失败:', e)
      form.code = ''
      showToast('自动生成编码失败，请稍后重试')
    } finally { if (request === codeRequest) codeLoading.value = false }
  }

  const regenerateCode = () => {
    if (submitting.value || codeLoading.value || !loadReady.value) return
    if (!form.productCategoryId) {
      showToast('请先选择物料大类')
      return
    }
    autoGenerateCode(form.productCategoryId)
  }

  // === 供应商远程搜索 ===
  const searchSuppliers = async (keyword) => {
    if (submitting.value || disposed) return
    const request = ++supplierRequest
    if (!keyword) {
      suppliers.value = []
      return
    }
    try {
      const res = await baseDataApi.getSuppliersList({ keyword, page: 1, pageSize: 20 })
      if (disposed || request !== supplierRequest) return
      suppliers.value = extractApiList(res)
    } catch (e) {
      if (!disposed && request === supplierRequest) showToast(getApiErrorMessage(e, '搜索供应商失败，请重试'))
    }
  }

  // === 提交表单 ===
  const submitForm = async () => {
    if (submitting.value || completed.value || imagesBusy.value || !loadReady.value || optionsLoading.value || codeLoading.value || disposed) return
    if (!authStore.hasPermission(isEdit.value ? 'basedata:materials:update' : 'basedata:materials:create')) return
    submitting.value = true
    const targetId = editId.value
    const snapshot = JSON.parse(JSON.stringify(form))
    if (!canMaintainPrices.value) {
      delete snapshot.price
      delete snapshot.costPrice
      delete snapshot.taxRate
    } else {
      for (const priceKey of ['price', 'costPrice', 'taxRate']) {
        if (isMaskedPriceValue(snapshot[priceKey])) {
          delete snapshot[priceKey]
        }
      }
    }
    let loadingToast
    try {
      await formRef.value?.validate()
      if (disposed || String(targetId || '') !== String(editId.value || '')) return
      loadingToast = showLoadingToast({ message: '保存中...', forbidClick: true })
      if (targetId) {
        await baseDataApi.updateMaterial(targetId, snapshot)
      } else {
        const result = extractApiData(await baseDataApi.createMaterial(snapshot))
        if (!result?.id) throw new Error('保存结果缺少物料编号，请刷新列表确认')
        if (disposed) return
        savedMaterialId.value = result.id
      }
      if (disposed) return
      if (materialImages.value?.hasPending()) {
        const uploaded = await materialImages.value.uploadPending(editId.value)
        if (disposed) return
        if (!uploaded) {
          showToast('物料已保存，部分图片上传失败，请再次点击保存重试')
          return
        }
      }
      completed.value = true
      markSaved()
      submitting.value = false
      showToast('物料保存成功')
      router.back()
    } catch (e) {
      if (disposed || Array.isArray(e)) return
      console.error(isEdit.value ? '更新物料失败:' : '创建物料失败:', e)
      showToast(getApiErrorMessage(e, isEdit.value ? '更新物料失败' : '创建物料失败'))
    } finally {
      submitting.value = false
      loadingToast?.close()
    }
  }

  // === 编辑模式：加载物料现有数据 ===
  const loadMaterialForEdit = async () => {
    const id = route.params.id
    const request = ++loadRequest
    savedMaterialId.value = null
    completed.value = false
    loadError.value = false
    loadReady.value = !id
    Object.assign(form, blankForm)
    for (const selected of [selectedProductCategoryName, selectedCategoryName, selectedUnitName, selectedInspectionMethodName,
      selectedMaterialSourceName, selectedSupplierName, selectedProductionGroupName, selectedLocationName, selectedManagerName]) selected.value = ''
    if (!id) { markSaved(); return }
    let loadingToast
    try {
      loadingToast = showLoadingToast({ message: '加载中...', forbidClick: true })
      const res = await baseDataApi.getMaterial(id)
      if (disposed || request !== loadRequest) return
      const data = extractApiData(res, null)
      if (!data?.id) throw new Error('物料不存在或已删除')
      if (data) {
        // 回填表单数据（过滤脱敏占位符 '***'，避免污染数字输入框或产生 NaN%）
        Object.keys(form).forEach(key => {
          if (data[key] !== undefined && data[key] !== null) {
            if (isMaskedPriceValue(data[key])) {
              form[key] = ''
            } else {
              form[key] = data[key]
            }
          }
        })
        // 回填选择器显示文本
        const typeMap = {
          finished_goods: '产成品',
          semi_finished: '半成品',
          raw_material: '原材料',
          packaging: '包装物',
          component: '零部件'
        }
        selectedCategoryName.value = typeMap[data.materialType] || data.categoryName || ''
        if (data.unitName) selectedUnitName.value = data.unitName
        if (data.productCategoryName) selectedProductCategoryName.value = data.productCategoryName
        if (data.materialSourceName) selectedMaterialSourceName.value = data.materialSourceName
        if (data.supplierName) selectedSupplierName.value = data.supplierName
        if (data.inspectionMethodName) selectedInspectionMethodName.value = data.inspectionMethodName
        if (data.locationName) selectedLocationName.value = data.locationName
        if (data.managerName) selectedManagerName.value = data.managerName
        selectedTaxRateName.value = isMaskedPriceValue(data.taxRate)
          ? ''
          : (formatTaxRateLabel(data.taxRate) || selectedTaxRateName.value)
        loadReady.value = true
        markSaved()
      }
    } catch (e) {
      if (disposed || request !== loadRequest) return
      loadError.value = true
      showToast(getApiErrorMessage(e, '加载物料数据失败'))
    } finally {
      loadingToast?.close()
    }
  }

  // === 加载基础数据 ===
  // 安全解析列表数据
  const parseList = extractApiList

  // 构建产品大类树形结构
  const loadAll = async fetcher => {
    const list = [], seen = new Set()
    for (let page = 1; page <= 100; page++) {
      const response = await fetcher({ page, pageSize: 100, status: 1 })
      const rows = extractApiList(response)
      const fresh = rows.filter(row => !seen.has(String(row.id)))
      if (rows.length && !fresh.length) throw new Error('选项分页重复，请重试')
      fresh.forEach(row => seen.add(String(row.id)))
      list.push(...fresh)
      if (rows.length < 100 || list.length >= extractApiTotal(response, Infinity)) return list
    }
    throw new Error('选项过多，请在电脑端维护')
  }

  const loadOptions = async () => {
    const request = ++optionRequest
    optionsLoading.value = true
    optionsError.value = ''
    try {
      const results = await Promise.allSettled([baseDataApi.getCategories(), loadAll(baseDataApi.getUnits), baseDataApi.getProductCategoryOptions(),
        baseDataApi.getMaterialSources(), baseDataApi.getInspectionMethods(), loadAll(baseDataApi.getLocations), baseDataApi.getUsersList()])
      if (disposed || request !== optionRequest) return
      const values = results.map(result => result.status === 'fulfilled' ? result.value : null)
      const labels = ['分类', '单位', '物料大类', '物料来源', '检验方式', '仓库', '负责人']
      const failed = results.flatMap((result, index) => result.status === 'rejected' ? labels[index] : [])
      optionsError.value = failed.length ? `${failed.join('、')}选项加载失败，请重试。` : ''
      categories.value = parseList(values[0])
      units.value = values[1] || []
      productCategories.value = flattenRecords(parseList(values[2])).map(item => ({ ...item, children: undefined }))
      materialSources.value = parseList(values[3])
      inspectionMethods.value = parseList(values[4])
      locations.value = values[5] || []
      managers.value = parseList(values[6]).map(u => ({
        id: u.id,
        username: u.username,
        realName: u.realName || u.nickname || u.username
      }))

      // 生产组暂用空数组，后端如有枚举接口再对接
      productionGroups.value = []

    } catch (e) {
      if (!disposed && request === optionRequest) optionsError.value = getApiErrorMessage(e, '基础数据加载失败，请重试')
    } finally { if (request === optionRequest) optionsLoading.value = false }
  }
  onMounted(loadOptions)
  watch(() => route.params.id, loadMaterialForEdit, { immediate: true })
</script>

<style lang="scss" scoped>
  .create-page {
    height: 100%;
    background: var(--bg-primary);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .content-container {
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .form-section {
    background: var(--bg-secondary);
    margin-bottom: 12px;

    .section-title {
      padding: 14px 16px;
      font-size: 0.95rem;
      font-weight: 600;
      color: var(--text-primary);
      border-bottom: 1px solid var(--surface-border, var(--border-subtle));
      display: flex;
      align-items: center;
      gap: 6px;

      .section-icon {
        font-size: 1rem;
      }
    }
  }

  .supplier-search-header {
    padding: 8px 16px 0;
    background: var(--bg-secondary);

    :deep(.van-field) {
      background: var(--bg-primary);
      border-radius: 8px;
    }
  }

  /* 搜索选择器样式 */
  .search-picker-container {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .search-picker-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
  }

  .search-picker-cancel {
    color: var(--text-secondary);
    font-size: 0.875rem;
    cursor: pointer;
  }

  .search-picker-title {
    font-size: 1rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .search-picker-spacer {
    width: 2rem;
  }

  .search-picker-search {
    padding: 8px 12px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));

    :deep(.van-field) {
      background: var(--bg-primary);
      border-radius: 8px;
    }
  }

  .search-picker-list {
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .search-picker-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    cursor: pointer;
    transition: background 0.15s;

    &:active {
      background: rgba(0, 0, 0, 0.04);
    }

    &.active {
      color: var(--color-primary-text);
      background: rgba(64, 150, 255, 0.06);
    }
  }

  .search-picker-item-text {
    font-size: 0.875rem;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;

    .active & {
      color: var(--color-primary-text);
      font-weight: 600;
    }
  }

  .search-picker-item-check {
    color: var(--color-primary-text);
    font-size: 1.125rem;
    flex-shrink: 0;
    margin-left: 8px;
  }

  .search-picker-empty {
    padding: 40px 16px;
    text-align: center;
    color: var(--text-tertiary);
    font-size: 0.875rem;
  }
</style>
