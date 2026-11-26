<!--
/**
 * CreateSalesOrder.vue - 新建销售订单
 * @description 移动端新建销售订单表单
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <div class="create-page">
    <NavBar title="新建销售订单" left-arrow @click-left="router.back()">
      <template #right>
        <Button type="primary" size="small" @click="submitForm" :loading="submitting">保存</Button>
      </template>
    </NavBar>

    <div class="content-container">
      <Form @submit="submitForm" ref="formRef">
        <!-- 基本信息 -->
        <div class="form-section">
          <div class="section-title">基本信息</div>
          <Field v-model="form.orderNo" name="orderNo" label="订单编号" placeholder="系统自动生成" readonly />
          <Field v-model="selectedCustomerName" name="customer" label="选择客户" placeholder="请选择客户" readonly is-link @click="showCustomerPicker = true" :rules="[{ required: true, message: '请选择客户' }]" />
          <Field v-model="form.orderDate" name="orderDate" label="订单日期" placeholder="请选择订单日期" type="date" :rules="[{ required: true, message: '请选择订单日期' }]" />
          <Field v-model="form.deliveryDate" name="deliveryDate" label="交货日期" placeholder="请选择交货日期" type="date" :rules="[{ required: true, message: '请选择交货日期' }]" />
        </div>

        <!-- 联系信息 -->
        <div class="form-section" v-if="selectedCustomer">
          <div class="section-title">联系信息</div>
          <Field v-model="form.contactPerson" name="contactPerson" label="联系人" placeholder="请输入联系人" />
          <Field v-model="form.contactPhone" name="contactPhone" label="联系电话" placeholder="请输入联系电话" type="tel" />
          <Field v-model="form.address" name="address" label="收货地址" placeholder="请输入收货地址" type="textarea" rows="2" />
        </div>

        <!-- 订单明细 -->
        <div class="form-section">
          <div class="section-title">
            订单明细
            <Button type="primary" size="mini" @click="addItem">添加产品</Button>
          </div>

          <div class="items-container" v-if="orderItems.length > 0">
            <div v-for="(item, index) in orderItems" :key="index" class="item-card">
              <div class="item-header">
                <span class="item-name">{{ item.materialName || '未选择产品' }}</span>
                <VanIcon name="cross" size="16" @click="removeItem(index)" />
              </div>
              <div class="item-details">
                <div class="item-row"><span class="label">编码:</span><span class="value">{{ item.materialCode || '-' }}</span></div>
                <div class="item-row"><span class="label">数量:</span><span class="value">{{ item.quantity }} {{ item.unit || '件' }}</span></div>
                <div class="item-row"><span class="label">单价:</span><span class="value">¥{{ formatAmount(item.unitPrice) }}</span></div>
                <div class="item-row"><span class="label">小计:</span><span class="value total">¥{{ formatAmount(item.totalPrice) }}</span></div>
              </div>
              <div class="item-actions"><Button size="small" @click="editItem(index)">编辑</Button></div>
            </div>
          </div>

          <div v-else class="empty-items">
            <Empty description="暂无订单明细" />
            <Button type="primary" @click="addItem">添加产品</Button>
          </div>
        </div>

        <!-- 订单汇总 -->
        <div class="form-section" v-if="orderItems.length > 0">
          <div class="section-title">订单汇总</div>
          <div class="summary-container">
            <div class="summary-row"><span class="label">产品种类:</span><span class="value">{{ orderItems.length }} 种</span></div>
            <div class="summary-row"><span class="label">订单总额:</span><span class="value total-amount">¥{{ formatAmount(totalAmount) }}</span></div>
          </div>
        </div>

        <!-- 备注 -->
        <div class="form-section">
          <div class="section-title">备注信息</div>
          <Field v-model="form.remarks" name="remarks" label="备注" placeholder="请输入备注信息（可选）" type="textarea" rows="3" />
        </div>
      </Form>
    </div>

    <!-- 客户选择弹窗 -->
    <Popup v-model:show="showCustomerPicker" position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <div class="picker-header">
          <span @click="showCustomerPicker = false">取消</span>
          <span class="picker-title">选择客户</span>
          <span @click="confirmCustomer">确定</span>
        </div>
        <div class="picker-search">
          <Search v-model="customerSearchValue" placeholder="搜索客户名称或编码" @update:model-value="scheduleCustomerSearch" @search="searchCustomers" />
        </div>
        <div class="picker-content">
          <VanList
            v-model:loading="customerLoading"
            :finished="customerFinished"
            :immediate-check="false"
            finished-text="没有更多客户"
            @load="loadCustomers(false)"
          >
            <div v-for="c in customerList" :key="c.id" class="picker-item" :class="{ active: tempCustomer?.id === c.id }" @click="tempCustomer = c">
              <div class="picker-item-name">{{ c.name }}</div>
              <div class="picker-item-sub">{{ c.contact }} · {{ c.phone }}</div>
            </div>
            <Empty v-if="customerList.length === 0 && !customerLoading" description="暂无客户数据" />
          </VanList>
        </div>
      </div>
    </Popup>

    <!-- 产品编辑弹窗 -->
    <Popup v-model:show="showItemEditor" position="bottom" :style="{ height: '80%' }">
      <div class="picker-panel">
        <div class="picker-header">
          <span @click="showItemEditor = false">取消</span>
          <span class="picker-title">{{ editingIndex >= 0 ? '编辑' : '添加' }}产品</span>
          <span @click="confirmItem">确定</span>
        </div>
        <div class="editor-content">
          <Form ref="itemFormRef">
            <Field v-model="selectedMaterialName" name="material" label="选择产品" placeholder="请选择产品" readonly is-link @click="showMaterialPicker = true" :rules="[{ required: true, message: '请选择产品' }]" />
            <Field v-model="currentItem.quantity" name="quantity" label="销售数量" placeholder="请输入数量" type="number" :rules="[{ required: true, message: '请输入数量' }]" />
            <Field v-model="currentItem.unitPrice" name="unitPrice" label="销售单价" placeholder="请输入单价" type="number" :rules="[{ required: true, message: '请输入单价' }]" />
            <Field v-model="currentItem.remarks" name="remarks" label="备注" placeholder="请输入备注（可选）" />
          </Form>
        </div>
      </div>
    </Popup>

    <!-- 产品选择弹窗 -->
    <Popup v-model:show="showMaterialPicker" position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <div class="picker-header">
          <span @click="showMaterialPicker = false">取消</span>
          <span class="picker-title">选择产品</span>
          <span @click="confirmMaterial">确定</span>
        </div>
        <div class="picker-search">
          <Search v-model="materialSearchValue" placeholder="搜索产品名称或编码" @update:model-value="scheduleMaterialSearch" @search="searchMaterials" />
        </div>
        <div class="picker-content">
          <VanList
            v-model:loading="materialLoading"
            :finished="materialFinished"
            :immediate-check="false"
            finished-text="没有更多产品"
            @load="loadMaterials(false)"
          >
            <div v-for="m in materialList" :key="m.id" class="picker-item" :class="{ active: tempMaterial?.id === m.id }" @click="tempMaterial = m">
              <div class="picker-item-name">{{ m.name }}</div>
              <div class="picker-item-sub">{{ m.code }} · {{ m.specs || '' }}</div>
            </div>
            <Empty v-if="materialList.length === 0 && !materialLoading" description="暂无产品数据" />
          </VanList>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
import { getBusinessDate } from '@/utils/format'

  import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue'
  import { useRouter } from 'vue-router'
  import { NavBar, Button, Form, Field, Popup, Search, List as VanList, Empty, Icon as VanIcon, showToast, showLoadingToast, closeToast } from 'vant'
  import { salesApi, baseDataApi } from '@/api'
  import { extractApiPaginated } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { createIdempotencyKey } from '@/utils/idempotency'

  const router = useRouter()
  const formRef = ref()
  const itemFormRef = ref()
  const submitting = ref(false)

  // 纯 camel，后端 salesOrderMap.fromApi
  const form = reactive({
    orderNo: '', customerId: '', orderDate: '', deliveryDate: '',
    contactPerson: '', contactPhone: '', address: '', remarks: ''
  })

  // 弹窗状态
  const showCustomerPicker = ref(false)
  const showItemEditor = ref(false)
  const showMaterialPicker = ref(false)

  // 客户
  const customerList = ref([])
  const customerSearchValue = ref('')
  const customerLoading = ref(false)
  const customerFinished = ref(false)
  let customerPage = 1
  const tempCustomer = ref(null)
  const selectedCustomer = ref(null)
  const selectedCustomerName = computed(() => selectedCustomer.value ? selectedCustomer.value.name : '')

  // 产品
  const materialList = ref([])
  const materialSearchValue = ref('')
  const materialLoading = ref(false)
  const materialFinished = ref(false)
  let materialPage = 1
  const tempMaterial = ref(null)
  const selectedMaterial = ref(null)
  const selectedMaterialName = computed(() => selectedMaterial.value ? `${selectedMaterial.value.name} (${selectedMaterial.value.code})` : '')

  // 订单明细
  const orderItems = ref([])
  const currentItem = reactive({ materialId: '', materialName: '', materialCode: '', quantity: '', unitPrice: '', unit: '', remarks: '' })
  const editingIndex = ref(-1)
  const totalAmount = computed(() => orderItems.value.reduce((s, i) => s + (parseFloat(i.totalPrice) || 0), 0))

  const formatAmount = (v) => v ? parseFloat(v).toFixed(2) : '0.00'

  // 客户操作（分页加载）
  let customerSearchTimer = null
  let customerSearchRequest = 0
  const loadCustomers = async (reset = false) => {
    if (!reset && (customerLoading.value || customerFinished.value)) return
    const requestId = ++customerSearchRequest
    if (reset) {
      customerPage = 1
      customerFinished.value = false
    }
    customerLoading.value = true
    try {
      const keyword = customerSearchValue.value.trim()
      const pageSize = 50
      const res = await baseDataApi.getCustomers({
        page: customerPage,
        pageSize,
        status: 1,
        search: keyword || undefined
      })
      if (requestId !== customerSearchRequest) return
      const { list, total } = extractApiPaginated(res)
      if (reset) {
        customerList.value = list
      } else {
        const seen = new Set(customerList.value.map((c) => c.id))
        customerList.value.push(...list.filter((c) => !seen.has(c.id)))
      }
      if (list.length < pageSize || (total >= 0 && customerList.value.length >= total)) {
        customerFinished.value = true
      } else {
        customerPage += 1
      }
    } catch (e) {
      if (requestId === customerSearchRequest) {
        console.error(e)
        customerFinished.value = true
      }
    } finally {
      if (requestId === customerSearchRequest) customerLoading.value = false
    }
  }
  const searchCustomers = () => loadCustomers(true)
  const scheduleCustomerSearch = () => {
    clearTimeout(customerSearchTimer)
    customerSearchTimer = setTimeout(() => { void loadCustomers(true) }, 250)
  }
  const confirmCustomer = () => {
    if (tempCustomer.value) {
      selectedCustomer.value = tempCustomer.value
      form.customerId = tempCustomer.value.id
      if (tempCustomer.value.contactPerson || tempCustomer.value.contact) {
        form.contactPerson = tempCustomer.value.contactPerson || tempCustomer.value.contact
      }
      if (tempCustomer.value.contactPhone || tempCustomer.value.phone) {
        form.contactPhone = tempCustomer.value.contactPhone || tempCustomer.value.phone
      }
      if (tempCustomer.value.address) form.address = tempCustomer.value.address
    }
    showCustomerPicker.value = false
  }

  // 产品操作（分页加载）
  let materialSearchTimer = null
  let materialSearchRequest = 0
  const loadMaterials = async (reset = false) => {
    if (!reset && (materialLoading.value || materialFinished.value)) return
    const requestId = ++materialSearchRequest
    if (reset) {
      materialPage = 1
      materialFinished.value = false
    }
    materialLoading.value = true
    try {
      const keyword = materialSearchValue.value.trim()
      const pageSize = 50
      const res = await baseDataApi.getMaterials({
        page: materialPage,
        pageSize,
        status: 1,
        search: keyword || undefined
      })
      if (requestId !== materialSearchRequest) return
      const { list, total } = extractApiPaginated(res)
      if (reset) {
        materialList.value = list
      } else {
        const seen = new Set(materialList.value.map((m) => m.id))
        materialList.value.push(...list.filter((m) => !seen.has(m.id)))
      }
      if (list.length < pageSize || (total >= 0 && materialList.value.length >= total)) {
        materialFinished.value = true
      } else {
        materialPage += 1
      }
    } catch (e) {
      if (requestId === materialSearchRequest) {
        console.error(e)
        materialFinished.value = true
      }
    } finally {
      if (requestId === materialSearchRequest) materialLoading.value = false
    }
  }
  const searchMaterials = () => loadMaterials(true)
  const scheduleMaterialSearch = () => {
    clearTimeout(materialSearchTimer)
    materialSearchTimer = setTimeout(() => { void loadMaterials(true) }, 250)
  }
  const confirmMaterial = () => {
    if (tempMaterial.value) {
      selectedMaterial.value = tempMaterial.value
      currentItem.materialId = tempMaterial.value.id
      currentItem.materialName = tempMaterial.value.name
      currentItem.materialCode = tempMaterial.value.code
      currentItem.unit = tempMaterial.value.unitName || tempMaterial.value.unit || '件'
    }
    showMaterialPicker.value = false
  }

  // 明细操作
  const addItem = () => { resetItem(); editingIndex.value = -1; showItemEditor.value = true }
  const editItem = (i) => {
    const item = orderItems.value[i]
    Object.assign(currentItem, item)
    selectedMaterial.value = { id: item.materialId, name: item.materialName, code: item.materialCode }
    editingIndex.value = i
    showItemEditor.value = true
  }
  const confirmItem = async () => {
    try {
      await itemFormRef.value?.validate()
      if (!currentItem.materialId) { showToast('请选择产品'); return }
      currentItem.totalPrice = (parseFloat(currentItem.quantity) || 0) * (parseFloat(currentItem.unitPrice) || 0)
      if (editingIndex.value >= 0) orderItems.value[editingIndex.value] = { ...currentItem }
      else orderItems.value.push({ ...currentItem })
      showItemEditor.value = false
      resetItem()
    } catch (e) { console.error(e) }
  }
  const removeItem = (i) => orderItems.value.splice(i, 1)
  const resetItem = () => {
    Object.assign(currentItem, { materialId: '', materialName: '', materialCode: '', quantity: '', unitPrice: '', unit: '', remarks: '' })
    selectedMaterial.value = null
  }

  let submittedOrderPayload = ''
  let salesOrderIdempotencyKey = ''

  const submitForm = async () => {
    if (submitting.value) return
    submitting.value = true
    try {
      await formRef.value?.validate()
      if (!form.customerId) { showToast('请选择客户'); return }
      if (orderItems.value.length === 0) { showToast('请添加订单明细'); return }
      showLoadingToast({ message: '保存中...', forbidClick: true })
      const payload = {
        customerId: form.customerId,
        orderDate: form.orderDate,
        deliveryDate: form.deliveryDate,
        contactPerson: form.contactPerson,
        contactPhone: form.contactPhone,
        address: form.address,
        remarks: form.remarks,
        totalAmount: totalAmount.value,
        items: orderItems.value.map(i => ({
          materialId: i.materialId,
          quantity: parseFloat(i.quantity),
          unitPrice: parseFloat(i.unitPrice),
          remarks: i.remarks
        }))
      }
      const fingerprint = JSON.stringify(payload)
      if (fingerprint !== submittedOrderPayload) {
        submittedOrderPayload = fingerprint
        salesOrderIdempotencyKey = createIdempotencyKey('sales-order')
      }
      await salesApi.createSalesOrder(payload, salesOrderIdempotencyKey)
      closeToast()
      showToast('销售订单创建成功')
      router.back()
    } catch (e) {
      closeToast()
      console.error('创建销售订单失败:', e)
      showToast(getApiErrorMessage(e, '创建销售订单失败'))
    } finally { submitting.value = false }
  }

  watch(showCustomerPicker, (visible) => {
    if (visible && customerList.value.length === 0) void searchCustomers()
  })
  watch(showMaterialPicker, (visible) => {
    if (visible && materialList.value.length === 0) void searchMaterials()
  })

  onMounted(() => {
    form.orderDate = getBusinessDate()
  })

  onBeforeUnmount(() => {
    clearTimeout(customerSearchTimer)
    clearTimeout(materialSearchTimer)
    customerSearchRequest += 1
    materialSearchRequest += 1
  })
</script>

<style lang="scss" scoped>
  .create-page { height: 100%; background: var(--bg-primary); display: flex; flex-direction: column; overflow: hidden; }
  .content-container { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; }
  .form-section { background: var(--bg-secondary); margin-bottom: 12px;
    .section-title { padding: 16px; font-size: 1rem; font-weight: 600; color: var(--text-primary); border-bottom: 1px solid var(--surface-border, var(--border-subtle)); display: flex; justify-content: space-between; align-items: center; }
  }
  .items-container { padding: 16px; }
  .item-card { border: 1px solid var(--surface-border, var(--border-subtle)); border-radius: 8px; padding: 12px; margin-bottom: 12px; }
  .item-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;
    .item-name { font-weight: 500; color: var(--text-primary); }
  }
  .item-details { margin-bottom: 12px; }
  .item-row { display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 0.875rem;
    .label { color: var(--text-secondary); }
    .value { color: var(--text-primary); &.total { color: var(--van-primary-color); font-weight: 500; } }
  }
  .item-actions { text-align: right; }
  .empty-items { padding: 40px 20px; text-align: center; }
  .summary-container { padding: 16px; }
  .summary-row { display: flex; justify-content: space-between; padding: 8px 0; font-size: 0.9375rem;
    .total-amount { color: var(--van-primary-color); font-weight: 600; font-size: 1.125rem; }
  }
  .picker-panel { height: 100%; display: flex; flex-direction: column; }
  .picker-header { display: flex; justify-content: space-between; align-items: center; padding: 16px; border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    .picker-title { font-weight: 600; }
    span { color: var(--van-primary-color); cursor: pointer; }
  }
  .picker-search { padding: 8px; }
  .picker-content { flex: 1; overflow-y: auto; }
  .picker-item { padding: 12px 16px; border-bottom: 1px solid var(--surface-border, var(--border-subtle)); cursor: pointer;
    &.active { background: rgba(25, 137, 250, 0.1); }
    .picker-item-name { font-weight: 500; color: var(--text-primary); }
    .picker-item-sub { font-size: 0.8125rem; color: var(--text-secondary); margin-top: 4px; }
  }
  .editor-content { flex: 1; overflow-y: auto; }
</style>
