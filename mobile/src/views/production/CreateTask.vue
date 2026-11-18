<!--
/**
 * CreateTask.vue - 新建生产任务
 * @description 统一卡片风格 + 成品分页搜索选择与幂等提交
 * @date 2026-04-15
 * @version 3.1.0
 */
-->
<template>
  <div class="create-page">
    <NavBar title="新建任务" left-arrow @click-left="$router.go(-1)" />

    <div class="content-wrapper">
      <div class="info-section">
        <div class="section-title">任务信息</div>
        <Form @submit="handleSubmit">
          <CellGroup inset>
            <Field v-model="formData.taskCode" label="任务编号" placeholder="自动生成" readonly />
            <Field
              v-model="formData.productName"
              label="产品名称"
              placeholder="请选择产品"
              is-link
              readonly
              @click="openProductPicker"
              :rules="[{ required: true, message: '请选择产品' }]"
            />
            <Field
              v-model="formData.quantity"
              type="number"
              label="任务数量"
              placeholder="请输入任务数量"
              :rules="[{ required: true, message: '请输入任务数量' }]"
            />
            <Field v-model="formData.unit" label="单位" placeholder="件" />
            <Field
              v-model="formData.startDate"
              label="开始时间"
              placeholder="请选择"
              is-link
              readonly
              @click="showStartPicker = true"
            />
            <Field
              v-model="formData.expectedEndDate"
              label="结束时间"
              placeholder="请选择"
              is-link
              readonly
              @click="showEndPicker = true"
            />
            <Field
              v-model="formData.remarks"
              type="textarea"
              label="备注"
              placeholder="请输入备注"
              rows="3"
            />
          </CellGroup>

          <div class="action-bar">
            <VanButton type="primary" block round native-type="submit" :loading="submitting"
              >创建任务</VanButton
            >
          </div>
        </Form>
      </div>
    </div>

    <!-- 成品物料分页搜索选择弹窗 -->
    <Popup v-model:show="showProductPicker" position="bottom" round :style="{ height: '70%' }">
      <div class="product-picker">
        <div class="picker-header">
          <span class="picker-action" @click="showProductPicker = false">取消</span>
          <span class="picker-title">选择产品</span>
          <span class="picker-action" @click="confirmProduct">确定</span>
        </div>

        <div class="picker-search">
          <Search
            v-model="productKeyword"
            placeholder="搜索产品名称、编码或规格"
            @search="searchProducts(true)"
            @clear="searchProducts(true)"
          />
        </div>

        <div class="picker-content">
          <div
            v-for="product in productList"
            :key="product.id"
            class="product-item"
            :class="{ active: tempSelectedProduct?.id === product.id }"
            @click="selectProduct(product)"
          >
            <div class="product-info">
              <div class="product-name">{{ product.name }}</div>
              <div class="product-code">{{ product.code }}</div>
              <div class="product-spec" v-if="product.specs">{{ product.specs }}</div>
            </div>
            <div class="product-unit">{{ product.unit }}</div>
          </div>

          <Empty v-if="!productLoading && productList.length === 0" description="暂无产品数据" />

          <div class="picker-more" v-if="productHasMore || productLoading">
            <VanButton
              size="small"
              block
              plain
              :loading="productLoading"
              @click="searchProducts(false)"
            >
              加载更多
            </VanButton>
          </div>
        </div>
      </div>
    </Popup>

    <!-- 日期选择器 -->
    <Popup v-model:show="showStartPicker" position="bottom">
      <DatePicker
        v-model="startDate"
        title="选择开始时间"
        @confirm="onStartConfirm"
        @cancel="showStartPicker = false"
      />
    </Popup>
    <Popup v-model:show="showEndPicker" position="bottom">
      <DatePicker
        v-model="endDate"
        title="选择结束时间"
        @confirm="onEndConfirm"
        @cancel="showEndPicker = false"
      />
    </Popup>
  </div>
</template>

<script setup>
  import { ref, reactive, onBeforeUnmount } from 'vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Form,
    Field,
    CellGroup,
    Popup,
    Search,
    Empty,
    DatePicker,
    Button as VanButton,
    showToast
  } from 'vant'
  import { productionApi, baseDataApi } from '@/api'
  import { extractApiList, extractApiTotal } from '@/utils/apiHelper'
  import { getBusinessDate } from '@/utils/format'
  import { createIdempotencyKey } from '@/utils/idempotency'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const submitting = ref(false)
  const showProductPicker = ref(false)
  const showStartPicker = ref(false)
  const showEndPicker = ref(false)
  const defaultDateParts = getBusinessDate().split('-')
  const startDate = ref([...defaultDateParts])
  const endDate = ref([...defaultDateParts])

  // 产品分页搜索状态
  const productKeyword = ref('')
  const productList = ref([])
  const productLoading = ref(false)
  const productHasMore = ref(false)
  const tempSelectedProduct = ref(null)
  let productPage = 1
  let productRequestSeq = 0
  let disposed = false

  // 幂等键维护
  let submittedFingerprint = ''
  let taskIdempotencyKey = ''

  onBeforeUnmount(() => {
    disposed = true
    productRequestSeq++
  })

  // 纯 camel，后端 productionTaskMap.fromApi
  const formData = reactive({
    taskCode: '',
    productName: '',
    productCode: '',
    productId: null,
    quantity: '',
    unit: '件',
    startDate: '',
    expectedEndDate: '',
    remarks: ''
  })

  const searchProducts = async (reset = true) => {
    if (productLoading.value && !reset) return
    const reqId = ++productRequestSeq
    const requestedPage = reset ? 1 : productPage
    const pageSize = 20
    if (reset) {
      productList.value = []
      productHasMore.value = false
    }
    productLoading.value = true
    try {
      const keyword = productKeyword.value.trim()
      const params = {
        page: requestedPage,
        pageSize,
        status: 1
      }
      if (keyword) {
        params.search = keyword
        params.keyword = keyword
      }
      const response = await baseDataApi.getMaterials(params)
      if (disposed || reqId !== productRequestSeq) return
      const rows = extractApiList(response).map((item) => ({
        ...item,
        unit: item.unitName || item.unit || '件'
      }))
      productList.value = reset ? rows : [...productList.value, ...rows]
      const total = extractApiTotal(response)
      productHasMore.value =
        total >= 0 ? productList.value.length < total : rows.length >= pageSize
      productPage = requestedPage + 1
    } catch (error) {
      if (!disposed && reqId === productRequestSeq) {
        showToast(getApiErrorMessage(error, '获取产品列表失败'))
      }
    } finally {
      if (!disposed && reqId === productRequestSeq) {
        productLoading.value = false
      }
    }
  }

  const openProductPicker = () => {
    if (submitting.value) return
    showProductPicker.value = true
    if (productList.value.length === 0) {
      searchProducts(true)
    }
  }

  const selectProduct = (product) => {
    tempSelectedProduct.value = product
  }

  const confirmProduct = () => {
    if (!tempSelectedProduct.value) {
      showToast('请先选择产品')
      return
    }
    const chosen = tempSelectedProduct.value
    formData.productId = chosen.id
    formData.productName = chosen.name
    formData.productCode = chosen.code || ''
    formData.unit = chosen.unit || '件'
    showProductPicker.value = false
  }

  const onStartConfirm = ({ selectedValues }) => {
    formData.startDate = selectedValues.join('-')
    showStartPicker.value = false
  }
  const onEndConfirm = ({ selectedValues }) => {
    formData.expectedEndDate = selectedValues.join('-')
    showEndPicker.value = false
  }

  const handleSubmit = async () => {
    if (submitting.value) return
    if (!formData.productName || !formData.quantity) {
      showToast('请填写必填项')
      return
    }
    if (!formData.productId) {
      showToast('请选择有效产品')
      return
    }
    const qty = Number(formData.quantity)
    if (!Number.isFinite(qty) || qty <= 0) {
      showToast('任务数量必须大于0')
      return
    }
    if (
      formData.startDate &&
      formData.expectedEndDate &&
      formData.expectedEndDate < formData.startDate
    ) {
      showToast('结束时间不能早于开始时间')
      return
    }

    submitting.value = true
    const payload = {
      productId: formData.productId,
      quantity: qty,
      startDate: formData.startDate || null,
      expectedEndDate: formData.expectedEndDate || null,
      remarks: formData.remarks
    }
    const fingerprint = JSON.stringify(payload)
    if (fingerprint !== submittedFingerprint || !taskIdempotencyKey) {
      submittedFingerprint = fingerprint
      taskIdempotencyKey = createIdempotencyKey('production-task')
    }

    try {
      await productionApi.createProductionTask(payload, taskIdempotencyKey)
      submittedFingerprint = ''
      taskIdempotencyKey = ''
      if (disposed) return
      showToast('创建成功')
      router.go(-1)
    } catch (e) {
      const body = e?.response?.data || {}
      const committed = body.data?.transactionCommitted ?? body.transactionCommitted
      const code = body.errorCode || body.code || e?.code
      if (committed === false && code !== 'IDEMPOTENCY_CONFLICT') {
        submittedFingerprint = ''
        taskIdempotencyKey = ''
      }
      if (!disposed) {
        console.error('创建任务失败:', e)
        showToast(getApiErrorMessage(e, '创建失败'))
      }
    } finally {
      submitting.value = false
    }
  }
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .content-wrapper {
    padding: 12px;
  }

  .info-section {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .section-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;
  }
  .action-bar {
    margin-top: 24px;
    padding: 0 16px;
  }

  .product-picker {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  .picker-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    .picker-title {
      font-size: 1rem;
      font-weight: 600;
      color: var(--text-primary);
    }
    .picker-action {
      color: var(--van-primary-color);
      cursor: pointer;
    }
  }
  .picker-search {
    padding: 8px 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
  }
  .picker-content {
    flex: 1;
    overflow-y: auto;
    padding: 12px 16px;
  }
  .product-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    border-radius: 8px;
    margin-bottom: 8px;
    cursor: pointer;
    &.active {
      border-color: var(--van-primary-color);
      background-color: rgba(99, 102, 241, 0.1);
    }
  }
  .product-info {
    flex: 1;
    min-width: 0;
    .product-name {
      font-weight: 500;
      color: var(--text-primary);
      margin-bottom: 2px;
    }
    .product-code,
    .product-spec {
      font-size: 0.75rem;
      color: var(--text-secondary);
    }
  }
  .product-unit {
    font-size: 0.875rem;
    color: var(--text-secondary);
    margin-left: 8px;
  }
  .picker-more {
    padding: 8px 0;
  }
</style>
