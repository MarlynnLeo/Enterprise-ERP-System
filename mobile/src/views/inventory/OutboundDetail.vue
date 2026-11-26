<!--
/**
 * OutboundDetail.vue - 出库单详情
 * @description 移动端出库单详情页，操作流程与网页端完全一致
 * @date 2026-04-24
 * @version 2.2.0
 *
 * 状态流转：
 *   draft → confirmed → completed
 *   completed → reversed (反审核经财务审批后冲销库存)
 *   draft → deleted (删除)
 */
-->
<template>
    <div class="page-container">
        <!-- 导航栏 -->
        <div class="nav-bar">
            <button class="back-btn" @click="router.back()">
                <Icon name="arrow-left" size="1.25rem" />
            </button>
            <h1 class="page-title">出库单详情</h1>
            <div class="nav-actions"></div>
        </div>

        <div class="content-scroll" v-if="outboundOrder">
            <!-- 状态卡片 -->
            <div class="status-section">
                <div class="detail-card status-card">
                    <div class="status-icon" :class="getStatusColorClass(outboundOrder.status)">
                        <Icon :name="getStatusIcon(outboundOrder.status)" size="1.5rem" />
                    </div>
                    <div class="status-info">
                        <h2 class="status-text">{{ getStatusText(outboundOrder.status) }}</h2>
                        <p class="order-code">{{ outboundOrder.outboundNo }}</p>
                    </div>
                    <div class="status-date">
                        {{ formatDate(outboundOrder.createdAt) }}
                    </div>
                </div>
            </div>

            <!-- 基本信息 -->
            <div class="section-title">基本信息</div>
            <div class="detail-card info-card">
                <div class="info-row">
                    <span class="info-label">出库类型</span>
                    <span class="info-value">{{ getOutboundType(outboundOrder.outboundType) }}</span>
                </div>
                <div class="info-row">
                    <span class="info-label">出库日期</span>
                    <span class="info-value">{{ formatDate(outboundOrder.outboundDate, 'YYYY-MM-DD') }}</span>
                </div>
                <div class="info-row" v-if="outboundOrder.productionTaskCode">
                    <span class="info-label">关联任务</span>
                    <span class="info-value accent">{{ outboundOrder.productionTaskCode }}</span>
                </div>
                <div class="info-row" v-if="outboundOrder.locationName">
                    <span class="info-label">出库仓位</span>
                    <span class="info-value">{{ outboundOrder.locationName }}</span>
                </div>
                <div class="info-row" v-if="outboundOrder.customerName">
                    <span class="info-label">客户</span>
                    <span class="info-value">{{ outboundOrder.customerName }}</span>
                </div>
                <div class="info-row">
                    <span class="info-label">经办人</span>
                    <span class="info-value">{{ outboundOrder.operatorName || outboundOrder.operator || '-' }}</span>
                </div>
                <div class="info-row" v-if="outboundOrder.remarks">
                    <span class="info-label">备注</span>
                    <span class="info-value">{{ outboundOrder.remarks }}</span>
                </div>
            </div>

            <!-- 物料列表 -->
            <div class="section-title">物料明细 ({{ outboundOrder.items ? outboundOrder.items.length : 0 }})</div>
            <div class="items-list">
                <div class="basic-list-item" v-for="item in outboundOrder.items" :key="item.id">
                    <div class="item-title-row">
                        <div class="item-title">{{ item.materialName }}</div>
                        <div class="item-subtitle">SKU: {{ item.materialCode }}</div>
                    </div>
                    <div class="item-details">
                        <div class="detail-row" v-if="item.specification">
                            <span class="detail-label">规格:</span>
                            <span class="detail-value">{{ item.specification }}</span>
                        </div>
                        <div class="detail-row">
                            <span class="detail-label">计划数量:</span>
                            <span class="detail-value">{{ item.plannedQuantity ?? item.quantity }} {{ item.unitName }}</span>
                        </div>
                        <div class="detail-row">
                            <span class="detail-label">实际数量:</span>
                            <span class="detail-value highlight">{{ item.actualQuantity ?? item.quantity ?? '-' }} {{ item.unitName }}</span>
                        </div>
                        <div class="detail-row" v-if="item.locationName">
                            <span class="detail-label">仓位:</span>
                            <span class="detail-value">{{ item.locationName }}</span>
                        </div>
                        <div class="detail-row" v-if="item.stockQuantity != null">
                            <span class="detail-label">当前库存:</span>
                            <span class="detail-value" :class="{ 'text-danger': Number(item.stockQuantity) < Number(item.quantity) }">
                                {{ item.stockQuantity }}
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <!-- 加载中 -->
        <div class="loading-container" v-else-if="loading">
            <van-loading size="24px" vertical color="var(--color-primary)">加载中...</van-loading>
        </div>

        <!-- 错误/空状态 -->
        <div class="empty-container" v-else>
            <Icon name="document-text" size="4rem" class="empty-icon" />
            <p>未找到出库单信息</p>
            <van-button class="retry-btn" size="small" @click="fetchDetail">重试</van-button>
        </div>

        <!-- 底部操作栏 - 根据状态显示不同操作按钮（与网页端一致） -->
        <div class="bottom-actions" v-if="outboundOrder && showActions">
            <!-- 草稿状态: 确认 + 删除 -->
            <template v-if="outboundOrder.status === 'draft'">
                <van-button v-permission="'inventory:outbound:delete'" type="danger" plain :loading="submitting" @click="handleDelete" class="action-btn">
                    删除
                </van-button>
                <van-button v-permission="'inventory:outbound:update'" type="primary" :loading="submitting" @click="handleConfirm" class="action-btn flex-1">
                    确认出库
                </van-button>
            </template>

            <!-- 已确认状态: 完成出库 -->
            <template v-else-if="outboundOrder.status === 'confirmed'">
                <van-button v-permission="'inventory:outbound:update'" type="primary" block :loading="submitting" @click="handleComplete">
                    完成出库
                </van-button>
            </template>

            <!-- 已完成状态: 撤销 -->
            <template v-else-if="['completed', 'partial_completed'].includes(outboundOrder.status)">
                <van-button v-permission="'inventory:outbound:cancel'" type="danger" block :loading="submitting" @click="handleRevoke">
                    撤销出库
                </van-button>
            </template>
        </div>
    </div>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog } from 'vant'
import { inventoryApi } from '@/api'
import Icon from '@/components/icons/index.vue'
import dayjs from 'dayjs'
import { getApiErrorMessage } from '@/utils/errorHandler'

const route = useRoute()
const router = useRouter()

const loading = ref(true)
const submitting = ref(false)
const outboundOrder = ref(null)
let detailRequest = 0
let disposed = false
const isCurrentOrder = id => !disposed && String(route.params.id) === String(id)

// 是否显示操作栏
const showActions = computed(() => {
    const s = outboundOrder.value?.status
    return ['draft', 'confirmed', 'completed', 'partial_completed'].includes(s)
})

// 获取详情
const fetchDetail = async () => {
    const id = route.params.id
    const request = ++detailRequest
    const isCurrent = () => isCurrentOrder(id) && request === detailRequest
    loading.value = true
    outboundOrder.value = null
    try {
        const res = await inventoryApi.getOutboundDetail(id)
        if (!isCurrent()) return
        outboundOrder.value = res.data || res
    } catch (error) {
        if (!isCurrent()) return
        console.error('获取出库单详情失败:', error)
        showToast('加载失败')
    } finally {
        if (isCurrent()) loading.value = false
    }
}

// ========== 状态映射 ==========

const getStatusText = (status) => {
    const map = {
        draft: '草稿',
        confirmed: '已确认',
        partial_completed: '部分完成',
        completed: '已完成',
        reversed: '已冲销',
        cancelled: '已取消'
    }
    return map[status] || status
}

const getStatusIcon = (status) => {
    const map = {
        draft: 'notes',
        confirmed: 'check',
        partial_completed: 'clock',
        completed: 'check-circle',
        cancelled: 'x-circle'
    }
    return map[status] || 'document-text'
}

const getStatusColorClass = (status) => {
    const map = {
        draft: 'status-draft',
        confirmed: 'status-confirmed',
        partial_completed: 'status-partial',
        completed: 'status-completed',
        cancelled: 'status-cancelled'
    }
    return map[status] || 'status-draft'
}

const getOutboundType = (type) => {
    const map = {
        manual: '手动出库',
        bom_issue: 'BOM发料',
        batch_issue: '批量发料',
        sales: '销售出库',
        production: '生产领料',
        return: '采购退货',
        other: '其他出库',
        transfer: '调拨出库'
    }
    return map[type] || type || '-'
}

const formatDate = (date, fmt = 'YYYY-MM-DD HH:mm') => {
    return date ? dayjs(date).format(fmt) : '-'
}

// ========== 操作方法（与网页端逻辑一致） ==========

/**
 * 确认出库 (draft → confirmed)
 * 对应网页端 handleUpdateStatus(row, 'confirmed')
 */
const handleConfirm = async () => {
    if (submitting.value || loading.value || !outboundOrder.value?.id) return
    const id = outboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '确认出库',
            message: `确定要确认出库单 ${outboundOrder.value.outboundNo} 吗？`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.updateOutboundStatus(id, 'confirmed')
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '确认成功' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('确认出库失败:', error)
            const errorMsg = getApiErrorMessage(error, '确认出库失败')
            showToast(errorMsg)
        }
    } finally {
        submitting.value = false
    }
}

/**
 * 完成出库 (confirmed → completed)
 * 对应网页端 handleUpdateStatus(row, 'completed')
 * 包含库存预检逻辑
 */
const handleComplete = async () => {
    if (submitting.value || loading.value || !outboundOrder.value?.id) return
    const id = outboundOrder.value.id
    submitting.value = true
    try {
        // [库存预检] 与网页端一致，检查物料库存是否充足
        const items = outboundOrder.value.items || []
        const insufficientList = []

        for (const item of items) {
            const stockQty = parseFloat(item.stockQuantity || 0)
            const outQty = parseFloat(item.quantity || 0)
            if (outQty > stockQty) {
                insufficientList.push(
                    `${item.materialCode}: 需出库 ${outQty}, 库存 ${stockQty}`
                )
            }
        }

        // 有不足时警告
        if (insufficientList.length > 0) {
            await showConfirmDialog({
                title: '库存预检警告',
                message: `以下物料库存不足：\n${insufficientList.join('\n')}\n\n后端将尝试FIFO分批出库，是否继续？`
            })
        } else {
            await showConfirmDialog({
                title: '完成出库',
                message: `确定要完成出库单 ${outboundOrder.value.outboundNo} 并提交财务审核吗？审核通过后将扣减正式库存。`
            })
        }

        if (!isCurrentOrder(id)) return
        await inventoryApi.updateOutboundStatus(id, 'completed')
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '出库已提交，待财务审核后扣减正式库存' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('完成出库失败:', error)
            const errorMsg = getApiErrorMessage(error, '完成出库失败')
            showToast(errorMsg)
        }
    } finally {
        submitting.value = false
    }
}

/**
 * 提交反审核，由财务审批后冲销库存并结束业务
 * 对应网页端 handleCancelOutbound(row)
 */
const handleRevoke = async () => {
    if (submitting.value || loading.value || !outboundOrder.value?.id) return
    const id = outboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '撤销确认',
            message: `确定要提交出库单 ${outboundOrder.value.outboundNo} 的反审核申请吗？财务审核通过后将冲销库存。`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.cancelOutbound(id, false)
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '反审核申请已提交，待财务审批后冲销库存' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('撤销出库失败:', error)
            const errorData = error.response?.data

            // 处理需要强制确认的情况（生产中状态），与网页端一致
            if (errorData?.code === 'NEED_CONFIRM' && (errorData?.details?.needConfirm ?? errorData?.data?.needConfirm)) {
                try {
                    await showConfirmDialog({
                        title: '需要确认',
                        message: `${getApiErrorMessage(error, '撤销失败')}\n\n确定要强制撤销吗？这可能会导致库存数据不一致。`
                    })
                    // 用户确认后强制撤销
                    if (!isCurrentOrder(id)) return
                    await inventoryApi.cancelOutbound(id, true)
                    if (!isCurrentOrder(id)) return
                    showToast({ type: 'success', message: '反审核申请已提交，待财务审批后冲销库存' })
                    await fetchDetail()
                } catch (forceError) {
                    if (isCurrentOrder(id) && forceError !== 'cancel' && forceError !== 'close') {
                        showToast(getApiErrorMessage(forceError, '反审核申请失败'))
                    }
                }
            } else {
                showToast(getApiErrorMessage(error, '撤销失败'))
            }
        }
    } finally {
        submitting.value = false
    }
}

/**
 * 删除出库单（仅草稿状态）
 * 对应网页端 handleDelete(row)
 */
const handleDelete = async () => {
    if (submitting.value || loading.value || !outboundOrder.value?.id) return
    const id = outboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '删除确认',
            message: `确定要删除出库单 ${outboundOrder.value.outboundNo} 吗？\n此操作无法恢复。`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.deleteOutbound(id)
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '删除成功' })
        router.back()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('删除出库单失败:', error)
            showToast('删除失败')
        }
    } finally {
        submitting.value = false
    }
}

watch(() => route.params.id, fetchDetail, { immediate: true })
onBeforeUnmount(() => { disposed = true; detailRequest += 1 })
</script>

<style lang="scss" scoped>
.page-container {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-fixed-control-space);
    display: flex;
    flex-direction: column;
}

.nav-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: calc(48px + var(--safe-area-top, 0px));
    margin: 0;
    padding: var(--safe-area-top, 0px) 12px 0;
    background: var(--bg-secondary);
    border: 0;
    border-bottom: 1px solid var(--van-border-color, var(--surface-border));
    border-radius: 0;
    position: sticky;
    top: 0;
    z-index: 50;
}

.back-btn {
    background: none;
    border: none;
    color: var(--text-primary);
    padding: 0.5rem;
    margin-left: -0.5rem;
    cursor: pointer;
}

.page-title {
    font-size: 1rem;
    font-weight: 700;
    color: var(--text-primary);
}

.nav-actions { width: 2rem; }

.content-scroll {
    padding: 0 12px var(--app-fixed-control-space);
}

.status-section { margin-bottom: 1.5rem; }

.detail-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
}

.status-card {
    display: flex;
    align-items: center;
    gap: 1rem;
}

.status-icon {
    width: 3rem;
    height: 3rem;
    border-radius: 1rem;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    &.status-draft { background: color-mix(in srgb, var(--text-tertiary) 15%, transparent); color: var(--text-tertiary); }
    &.status-confirmed { background: rgba(59, 130, 246, 0.15); color: var(--module-blue-text); }
    &.status-partial { background: color-mix(in srgb, var(--color-warning) 15%, transparent); color: var(--color-warning-text); }
    &.status-completed { background: color-mix(in srgb, var(--color-success) 15%, transparent); color: var(--color-success-text); }
    &.status-cancelled { background: rgba(239, 68, 68, 0.15); color: var(--color-error-text); }
}

.status-info { flex: 1; }
.status-text {
    font-size: 1.125rem;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 0.25rem;
}
.order-code {
    font-size: 0.875rem;
    color: var(--text-secondary);
}
.status-date {
    font-size: 0.75rem;
    color: var(--text-tertiary);
}

.section-title {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-secondary);
    margin-bottom: 0.75rem;
    margin-top: 1.5rem;
}

.info-card {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
}

.info-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    font-size: 0.875rem;
}
.info-label {
    color: var(--text-secondary);
    min-width: 5rem;
    flex-shrink: 0;
}
.info-value {
    color: var(--text-primary);
    text-align: right;
    flex: 1;
    word-break: break-all;
    &.accent { color: var(--module-blue-text); font-weight: 500; }
}

.items-list {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
}

.basic-list-item {
    background: var(--bg-secondary);
    border-radius: 8px;
    padding: 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
}
.item-title-row {
    margin-bottom: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
}
.item-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-primary);
}
.item-subtitle {
    font-size: 12px;
    color: var(--text-tertiary);
    margin-top: 4px;
}

.item-details {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
}
.detail-row {
    display: flex;
    justify-content: space-between;
    font-size: 0.75rem;
}
.detail-label { color: var(--text-tertiary); }
.detail-value { color: var(--text-primary); }
.detail-value.highlight { color: var(--module-purple-text); font-weight: 600; }
.text-danger { color: var(--color-error-text) !important; font-weight: 600; }

.loading-container,
.empty-container {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 2rem;
    color: var(--text-tertiary);
}
.empty-icon { color: var(--text-tertiary); margin-bottom: 1rem; }
.retry-btn { margin-top: 1rem; }

.bottom-actions {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    padding: 12px 16px;
    padding-bottom: var(--app-fixed-control-padding-bottom);
    background: var(--bg-secondary);
    border-top: 1px solid var(--surface-border, var(--border-subtle));
    z-index: 40;
    display: flex;
    gap: 12px;
}
.action-btn { flex-shrink: 0; }
.flex-1 { flex: 1; }
</style>
