<template>
  <div class="detail-page">
    <NavBar title="外协入库详情" left-arrow @click-left="router.back()" />

    <div v-if="loading" class="state">
      <Loading size="24px" vertical>加载中...</Loading>
    </div>

    <div v-else-if="receipt" class="content">
      <div class="hero">
        <div>
          <div class="code">{{ receipt.receiptNo || '-' }}</div>
          <div class="name">{{ receipt.supplierName || '未关联供应商' }}</div>
        </div>
        <Tag :type="statusType(receipt.status)">{{ statusText(receipt.status) }}</Tag>
      </div>

      <CellGroup inset title="基本信息">
        <Cell title="加工单号" :value="receipt.processingNo || '-'" />
        <Cell title="入库仓库" :value="receipt.warehouseName || '-'" />
        <Cell title="入库日期" :value="dateText(receipt.receiptDate)" />
        <Cell title="经办人" :value="receipt.operator || '-'" />
        <Cell title="备注" :label="receipt.remarks || '-'" />
      </CellGroup>

      <CellGroup inset title="入库明细">
        <div v-if="items.length" class="items">
          <div v-for="item in items" :key="item.id || item.productId" class="item-row">
            <div>
              <div class="item-title">{{ item.productName || item.materialName || item.productCode || item.materialCode || '未命名产品' }}</div>
              <div class="item-subtitle">{{ item.productCode || item.specification || '-' }}</div>
            </div>
            <div class="qty">
              <strong>{{ item.actualQuantity || item.arrivedQuantity || item.expectedQuantity || 0 }}</strong>
              <span>{{ item.unit || item.unitName || '' }}（计划 {{ item.expectedQuantity || 0 }} / 已到 {{ item.arrivedQuantity || 0 }}）</span>
            </div>
          </div>
        </div>
        <Empty v-else description="暂无入库明细" />
      </CellGroup>

      <div v-if="hasPendingArrival || nextAction" v-permission="'purchase:processing-receipts:edit'" class="submit-area">
        <Button
          v-if="hasPendingArrival"
          type="primary"
          block
          round
          :loading="submitting"
          style="margin-bottom: 10px"
          @click="openArrivalPopup"
        >
          登记到货并送检
        </Button>
        <Button
          v-if="nextAction"
          :type="hasPendingArrival ? 'default' : 'primary'"
          block
          round
          :loading="submitting"
          @click="handleNextStatus"
        >
          {{ nextAction.label }}
        </Button>
      </div>
    </div>

    <Empty v-else description="外协入库单不存在" />

    <Popup v-model:show="showArrivalPopup" position="bottom" round closeable style="max-height: 75vh">
      <div class="arrival-popup">
        <div class="arrival-popup-title">登记委外到货并送检</div>
        <div class="arrival-list">
          <div v-for="entry in arrivalItems" :key="entry.productId" class="arrival-item">
            <div class="arrival-item-info">
              <div class="item-title">{{ entry.productName }}</div>
              <div class="item-subtitle">待到货: {{ entry.pendingQuantity }} {{ entry.unit }}</div>
            </div>
            <Stepper
              v-model="entry.receiveQuantity"
              :min="0"
              :max="entry.pendingQuantity"
              :decimal-length="2"
              theme="round"
              button-size="22"
            />
          </div>
        </div>
        <div class="submit-area">
          <Button type="primary" block round :loading="submitting" @click="confirmArrival">
            确认到货并下推来料检验
          </Button>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { computed, onMounted, onActivated, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Empty, Loading, NavBar, Popup, Stepper, Tag, showConfirmDialog, showToast } from 'vant'
  import { purchaseApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { createIdempotencyKey } from '@/utils/idempotency'

  const route = useRoute()
  const router = useRouter()
  const loading = ref(true)
  const submitting = ref(false)
  const receipt = ref(null)
  const showArrivalPopup = ref(false)
  const arrivalItems = ref([])
  let arrivalAttempt = null
  let detailRequestSeq = 0
  let activatedOnce = false

  const items = computed(() => receipt.value?.items || [])
  const pendingArrivalQty = (item) => {
    const expected = Number(item?.expectedQuantity || 0)
    const arrived = Number(item?.arrivedQuantity ?? item?.actualQuantity ?? 0)
    return Math.max(0, Number((expected - arrived).toFixed(4)))
  }
  const hasPendingArrival = computed(() =>
    ['pending', 'arrived'].includes(receipt.value?.status) &&
    items.value.some((item) => pendingArrivalQty(item) > 0.000001)
  )
  const nextAction = computed(() => {
    if (receipt.value?.status === 'arrived') return { status: 'confirmed', label: '确认入库' }
    if (receipt.value?.status === 'confirmed') return { status: 'completed', label: '完成入库' }
    return null
  })

  const dateText = (value) => (value ? String(value).slice(0, 10) : '-')
  const statusText = (status) =>
    ({
      pending: '待到货',
      arrived: '已到货',
      confirmed: '已确认',
      completed: '已完成',
      cancelled: '已取消'
    })[status] || status || '-'
  const statusType = (status) =>
    ({
      pending: 'warning',
      arrived: 'primary',
      confirmed: 'primary',
      completed: 'success',
      cancelled: 'default'
    })[status] || 'default'

  const fetchDetail = async () => {
    const seq = ++detailRequestSeq
    loading.value = true
    try {
      const response = await purchaseApi.getProcessingReceipt(route.params.id)
      if (seq !== detailRequestSeq) return
      receipt.value = extractApiData(response, null)
    } catch (error) {
      if (seq !== detailRequestSeq) return
      console.error('加载外协入库详情失败:', error)
    } finally {
      if (seq === detailRequestSeq) loading.value = false
    }
  }

  const openArrivalPopup = () => {
    if (!hasPendingArrival.value || submitting.value) return
    arrivalItems.value = items.value
      .map((item) => {
        const pending = pendingArrivalQty(item)
        return {
          productId: item.productId,
          productName: item.productName || item.productCode || '未命名产品',
          unit: item.unit || item.unitName || '',
          pendingQuantity: pending,
          receiveQuantity: pending
        }
      })
      .filter((entry) => entry.pendingQuantity > 0)
    showArrivalPopup.value = true
  }

  const confirmArrival = async () => {
    if (submitting.value) return
    const payloadItems = arrivalItems.value
      .filter((entry) => Number(entry.receiveQuantity) > 0)
      .map((entry) => ({
        productId: entry.productId,
        receiveQuantity: Number(entry.receiveQuantity)
      }))
    if (payloadItems.length === 0) {
      showToast('请至少填写一个成品的到货数量')
      return
    }
    const receiptId = route.params.id
    const signature = JSON.stringify({ receiptId, items: payloadItems })
    if (arrivalAttempt?.signature !== signature) {
      arrivalAttempt = { signature, key: createIdempotencyKey(`outsourced-arrival:${receiptId}`) }
    }
    submitting.value = true
    try {
      const response = await purchaseApi.receiveProcessingReceiptWithInspection(
        receiptId,
        payloadItems,
        arrivalAttempt.key
      )
      const data = extractApiData(response, {})
      showToast({ type: 'success', message: `到货成功，已生成 ${data.successCount || 0} 张来料检验单` })
      showArrivalPopup.value = false
      await fetchDetail()
    } catch (error) {
      showToast({ type: 'fail', message: getApiErrorMessage(error, '登记到货失败') })
    } finally {
      submitting.value = false
    }
  }

  const handleNextStatus = async () => {
    if (submitting.value || !nextAction.value) return
    try {
      await showConfirmDialog({ title: nextAction.value.label, message: '确认执行该操作？' })
      if (submitting.value || !nextAction.value) return
      submitting.value = true
      await purchaseApi.updateProcessingReceiptStatus(route.params.id, nextAction.value.status)
      showToast({ type: 'success', message: '状态已更新' })
      await fetchDetail()
    } catch (error) {
      if (error !== 'cancel') {
        console.error('更新外协入库状态失败', error)
        showToast({ type: 'fail', message: getApiErrorMessage(error, '更新外协入库状态失败') })
      }
    } finally {
      submitting.value = false
    }
  }

  onMounted(fetchDetail)
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    fetchDetail()
  })
</script>

<style lang="scss" scoped>
  .arrival-popup {
    padding: 16px 12px 24px;
  }

  .arrival-popup-title {
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
    text-align: center;
    margin-bottom: 12px;
  }

  .arrival-list {
    max-height: 45vh;
    overflow-y: auto;
  }

  .arrival-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 4px;
    border-bottom: 1px solid var(--surface-border);
  }
  .detail-page {
    min-height: 100%;
    background: var(--bg-primary);
  }

  .content {
    padding: 12px 0 24px;
  }

  .hero {
    margin: 0 12px 12px;
    padding: 16px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--surface-border);
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }

  .code {
    font-size: 16px;
    font-weight: 700;
    color: var(--text-primary);
  }

  .name,
  .item-subtitle,
  .qty span {
    margin-top: 4px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .items {
    padding: 0 12px var(--app-bottom-space);
  }

  .item-row {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 0;
    border-bottom: 1px solid var(--surface-border);
  }

  .item-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .qty {
    text-align: right;
    strong,
    span {
      display: block;
    }
  }

  .submit-area {
    padding: 20px 16px;
  }

  .state {
    padding-top: 35vh;
  }
</style>
