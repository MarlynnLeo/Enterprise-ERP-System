<!--
/**
 * InboundDetail.vue - 入库单详情
 * @description 移动端入库单详情页，操作流程与网页端完全一致
 * @date 2026-04-24
 * @version 2.2.0
 *
 * 状态流转：
 *   draft → confirmed → completed
 *   draft → cancelled (取消)
 */
-->
<template>
    <div class="page-container">
        <!-- 导航栏 -->
        <div class="nav-bar">
            <button class="back-btn" @click="router.back()">
                <Icon name="arrow-left" size="1.25rem" />
            </button>
            <h1 class="page-title">入库单详情</h1>
            <div class="nav-actions"></div>
        </div>

        <div class="content-scroll" v-if="inboundOrder">
            <!-- 状态卡片 -->
            <div class="status-section">
                <div class="detail-card status-card">
                    <div class="status-icon" :class="getStatusColorClass(inboundOrder.status)">
                        <Icon :name="getStatusIcon(inboundOrder.status)" size="1.5rem" />
                    </div>
                    <div class="status-info">
                        <h2 class="status-text">{{ getStatusText(inboundOrder.status) }}</h2>
                        <p class="order-code">{{ inboundOrder.inboundNo }}</p>
                    </div>
                    <div class="status-date">
                        {{ formatDate(inboundOrder.createdAt) }}
                    </div>
                </div>
            </div>

            <!-- 基本信息 -->
            <div class="section-title">基本信息</div>
            <div class="detail-card info-card">
                <div class="info-row">
                    <span class="info-label">入库类型</span>
                    <span class="info-value">{{ getInboundType(inboundOrder.inboundType) }}</span>
                </div>
                <div class="info-row">
                    <span class="info-label">入库日期</span>
                    <span class="info-value">{{ formatDate(inboundOrder.inboundDate, 'YYYY-MM-DD') }}</span>
                </div>
                <div class="info-row" v-if="inboundOrder.referenceNo">
                    <span class="info-label">关联单号</span>
                    <span class="info-value accent">{{ inboundOrder.referenceNo }}</span>
                </div>
                <div class="info-row" v-if="inboundOrder.locationName">
                    <span class="info-label">入库仓位</span>
                    <span class="info-value">{{ inboundOrder.locationName }}</span>
                </div>
                <div class="info-row" v-if="inboundOrder.supplierName">
                    <span class="info-label">供应商</span>
                    <span class="info-value">{{ inboundOrder.supplierName }}</span>
                </div>
                <div class="info-row">
                    <span class="info-label">经办人</span>
                    <span class="info-value">{{ inboundOrder.operatorName || inboundOrder.operator || '-' }}</span>
                </div>
                <div class="info-row" v-if="inboundOrder.inspectionNo">
                    <span class="info-label">质检单号</span>
                    <span class="info-value accent">{{ inboundOrder.inspectionNo }}</span>
                </div>
                <div class="info-row" v-if="inboundOrder.remarks">
                    <span class="info-label">备注</span>
                    <span class="info-value">{{ inboundOrder.remarks }}</span>
                </div>
            </div>

            <!-- 物料列表 -->
            <div class="section-title">物料明细 ({{ inboundOrder.items ? inboundOrder.items.length : 0 }})</div>
            <div class="items-list">
                <div class="basic-list-item" v-for="item in inboundOrder.items" :key="item.id">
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
                        <div class="detail-row" v-if="item.batchNo">
                            <span class="detail-label">批次号:</span>
                            <span class="detail-value">{{ item.batchNo }}</span>
                        </div>
                        <div class="detail-row" v-if="item.locationName">
                            <span class="detail-label">库位:</span>
                            <span class="detail-value">{{ item.locationName }}</span>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 财务过账审核 -->
            <template v-if="inboundOrder.status === 'completed' && canViewFinanceApproval && (financeLoading || activePosting || financeError)">
                <div class="section-title">财务过账审核</div>
                <div class="detail-card info-card">
                    <div class="info-row" v-if="financeLoading">
                        <span class="info-label">审核状态</span>
                        <span class="info-value">加载中...</span>
                    </div>
                    <div class="info-row" v-else-if="financeError">
                        <span class="info-label">审核状态</span>
                        <span class="info-value text-error">{{ financeError }}</span>
                    </div>
                    <template v-else-if="activePosting">
                        <div class="info-row">
                            <span class="info-label">审核状态</span>
                            <span class="info-value">
                                <van-tag :type="getFinanceStatusTagType(financeDisplayStatus)">
                                    {{ getFinanceStatusText(financeDisplayStatus) }}
                                </van-tag>
                            </span>
                        </div>
                        <div class="info-row" v-if="activePosting.postingNo">
                            <span class="info-label">过账号</span>
                            <span class="info-value accent">{{ activePosting.postingNo }}</span>
                        </div>
                        <div class="info-row" v-if="activePosting.businessApprovedBy">
                            <span class="info-label">业务完成人</span>
                            <span class="info-value">{{ activePosting.businessApprovedBy }}</span>
                        </div>
                        <div class="info-row" v-if="activePosting.financeApprovedLabel">
                            <span class="info-label">财务审核人</span>
                            <span class="info-value">{{ activePosting.financeApprovedLabel }}</span>
                        </div>
                        <div class="info-row" v-if="activePosting.rejectedLabel">
                            <span class="info-label">驳回人</span>
                            <span class="info-value">{{ activePosting.rejectedLabel }}</span>
                        </div>
                        <div class="info-row" v-if="activePosting.remark">
                            <span class="info-label">审核意见</span>
                            <span class="info-value">{{ activePosting.remark }}</span>
                        </div>
                        <div class="sod-notice" v-if="financeSeparationReason && activePosting.financeStatus === 'pending'">
                            内控提示：{{ financeSeparationReason }}
                        </div>
                    </template>
                </div>
            </template>
        </div>

        <!-- 加载中 -->
        <div class="loading-container" v-else-if="loading">
            <van-loading size="24px" vertical color="var(--color-primary)">加载中...</van-loading>
        </div>

        <!-- 错误/空状态 -->
        <div class="empty-container" v-else>
            <Icon name="document-text" size="4rem" class="empty-icon" />
            <p>未找到入库单信息</p>
            <van-button class="retry-btn" size="small" @click="fetchDetail">重试</van-button>
        </div>

        <!-- 底部操作栏 - 根据状态显示不同操作按钮（与网页端一致） -->
        <div class="bottom-actions" v-if="inboundOrder && (showActions || showFinanceActions)">
            <!-- 草稿状态: 取消 + 确认 -->
            <template v-if="inboundOrder.status === 'draft'">
                <van-button v-permission="'inventory:inbound:update'" type="warning" plain :loading="submitting" @click="handleCancel" class="action-btn">
                    取消
                </van-button>
                <van-button v-permission="'inventory:inbound:update'" type="primary" :loading="submitting" @click="handleConfirm" class="action-btn flex-1">
                    确认入库
                </van-button>
            </template>

            <!-- 已确认状态: 完成入库 -->
            <template v-else-if="inboundOrder.status === 'confirmed'">
                <van-button v-permission="'inventory:inbound:update'" type="primary" block :loading="submitting" @click="handleComplete">
                    完成入库
                </van-button>
            </template>

            <!-- 已完成且存在待审核库存过账: 驳回 + 财务审核 -->
            <template v-else-if="showFinanceActions">
                <van-button
                    v-permission="'finance:inventory:approve'"
                    type="danger"
                    plain
                    :disabled="Boolean(financeSeparationReason)"
                    :loading="financeActionLoading"
                    @click="openRejectPopup"
                    class="action-btn"
                >
                    驳回
                </van-button>
                <van-button
                    v-permission="'finance:inventory:approve'"
                    type="success"
                    :disabled="Boolean(financeSeparationReason)"
                    :loading="financeActionLoading"
                    @click="handleFinanceApprove"
                    class="action-btn flex-1"
                >
                    {{ isReversalPending ? '通过反审' : '财务审核' }}
                </van-button>
            </template>
        </div>

        <van-popup v-model:show="rejectVisible" position="bottom" round safe-area-inset-bottom>
            <div class="reject-popup">
                <div class="reject-popup__title">驳回财务过账</div>
                <van-field
                    v-model="rejectRemark"
                    type="textarea"
                    rows="3"
                    maxlength="1000"
                    show-word-limit
                    placeholder="请输入驳回原因（1至1000字）"
                />
                <div class="reject-popup__actions">
                    <van-button plain class="action-btn" @click="rejectVisible = false">取消</van-button>
                    <van-button type="danger" class="action-btn flex-1" :loading="financeActionLoading" @click="submitFinanceReject">
                        确认驳回
                    </van-button>
                </div>
            </div>
        </van-popup>
    </div>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getActivePinia } from 'pinia'
import { showToast, showConfirmDialog, Tag as VanTag, Popup as VanPopup, Field as VanField } from 'vant'
import { inventoryApi, financeApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { canAccessPermission } from '@/composables/usePermission'
import Icon from '@/components/icons/index.vue'
import dayjs from 'dayjs'
import { getApiErrorMessage } from '@/utils/errorHandler'

const route = useRoute()
const router = useRouter()

const loading = ref(true)
const submitting = ref(false)
const inboundOrder = ref(null)
const financeLoading = ref(false)
const financeActionLoading = ref(false)
const financeError = ref('')
const financeApproval = ref({ movement: null, reversal: null, current: null })
const rejectVisible = ref(false)
const rejectRemark = ref('')
let detailRequest = 0
let disposed = false
const isCurrentOrder = id => !disposed && String(route.params.id) === String(id)

const authStore = computed(() => (getActivePinia() ? useAuthStore() : null))
const canViewFinanceApproval = computed(() => {
    if (!financeApi?.inventoryPostings?.getBySource) return false
    if (!authStore.value) return false
    return canAccessPermission(authStore.value, 'finance:inventory:view')
})
const canApproveFinancePosting = computed(() => {
    if (!authStore.value) return false
    return canAccessPermission(authStore.value, 'finance:inventory:approve')
})

// 是否显示仓库操作栏
const showActions = computed(() => {
    const s = inboundOrder.value?.status
    return s === 'draft' || s === 'confirmed'
})

const activePosting = computed(() => {
    if (['pending', 'approved'].includes(financeApproval.value.reversal?.financeStatus)) {
        return financeApproval.value.reversal
    }
    return financeApproval.value.movement || financeApproval.value.current
})
const isReversalPending = computed(() => financeApproval.value.reversal?.financeStatus === 'pending')
const financeDisplayStatus = computed(() => {
    if (isReversalPending.value) return 'reversal_pending'
    if (financeApproval.value.reversal?.financeStatus === 'approved') return 'reversed'
    return financeApproval.value.movement?.financeStatus || activePosting.value?.financeStatus || ''
})

const getSeparationReason = (posting, reversalPosting, movementPosting, user) => {
    if (!posting) return ''
    if (!user) return '用户身份尚未加载'
    const isReversal = reversalPosting?.financeStatus === 'pending' && String(posting.id) === String(reversalPosting.id)
    const ids = [posting.businessApprovedById]
    const labels = [posting.businessApprovedBy]
    if (isReversal) {
        ids.push(movementPosting?.businessApprovedById, movementPosting?.financeApprovedBy)
        labels.push(movementPosting?.businessApprovedBy, movementPosting?.financeApprovedLabel)
    }
    const actorLabels = [user.realName, user.name, user.username]
        .map(value => String(value || '').trim())
        .filter(Boolean)
    const matchesId = Number(user.id) > 0 && ids.some(id => Number(id) > 0 && Number(id) === Number(user.id))
    const matchesLabel = labels.some(label => label && actorLabels.includes(String(label).trim()))
    if (!matchesId && !matchesLabel) return ''
    return isReversal
        ? '冲销审核人须与申请人、原业务审核人及原财务审核人分离'
        : '制单/业务审核人与财务审核人必须分离'
}

const financeSeparationReason = computed(() => {
    if (!activePosting.value || activePosting.value.financeStatus !== 'pending') return ''
    return getSeparationReason(
        activePosting.value,
        financeApproval.value.reversal,
        financeApproval.value.movement,
        authStore.value?.user
    )
})
const showFinanceActions = computed(() =>
    inboundOrder.value?.status === 'completed' &&
    canViewFinanceApproval.value &&
    canApproveFinancePosting.value &&
    activePosting.value?.financeStatus === 'pending'
)

const fetchFinancePosting = async (order, isCurrent) => {
    financeApproval.value = { movement: null, reversal: null, current: null }
    financeError.value = ''
    if (!order?.id || order.status !== 'completed' || !canViewFinanceApproval.value) return
    financeLoading.value = true
    try {
        const res = await financeApi.inventoryPostings.getBySource({
            sourceType: 'inbound',
            sourceId: order.id,
            ...(order.inboundNo ? { sourceNo: order.inboundNo } : {})
        })
        if (!isCurrent()) return
        const payload = res?.data ?? res ?? {}
        financeApproval.value = {
            movement: payload.movement || null,
            reversal: payload.reversal || null,
            current: payload.current || null
        }
    } catch (error) {
        if (!isCurrent()) return
        financeError.value = getApiErrorMessage(error, '获取财务审核状态失败')
    } finally {
        if (isCurrent()) financeLoading.value = false
    }
}

// 获取详情
const fetchDetail = async () => {
    const id = route.params.id
    const request = ++detailRequest
    const isCurrent = () => isCurrentOrder(id) && request === detailRequest
    loading.value = true
    inboundOrder.value = null
    financeApproval.value = { movement: null, reversal: null, current: null }
    financeError.value = ''
    financeLoading.value = false
    try {
        const res = await inventoryApi.getInboundDetail(id)
        if (!isCurrent()) return
        inboundOrder.value = res.data || res
        await fetchFinancePosting(inboundOrder.value, isCurrent)
    } catch (error) {
        if (!isCurrent()) return
        console.error('获取入库单详情失败:', error)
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
        completed: '已完成',
        cancelled: '已取消'
    }
    return map[status] || status
}

const getStatusIcon = (status) => {
    const map = {
        draft: 'notes',
        confirmed: 'check',
        completed: 'check-circle',
        cancelled: 'x-circle'
    }
    return map[status] || 'document-text'
}

const getStatusColorClass = (status) => {
    const map = {
        draft: 'status-draft',
        confirmed: 'status-confirmed',
        completed: 'status-completed',
        cancelled: 'status-cancelled'
    }
    return map[status] || 'status-draft'
}

const getInboundType = (type) => {
    const map = {
        purchase: '采购入库',
        production: '生产入库',
        production_return: '生产退料',
        defective_return: '不良退回',
        outsourced: '委外入库',
        sales_return: '销售退货',
        return: '销售退货',
        other: '其他入库',
        transfer: '调拨入库'
    }
    return map[type] || type || '-'
}

const formatDate = (date, fmt = 'YYYY-MM-DD HH:mm') => {
    return date ? dayjs(date).format(fmt) : '-'
}

// ========== 操作方法（与网页端逻辑一致） ==========

/**
 * 确认入库 (draft → confirmed)
 * 对应网页端 handleUpdateStatus(row.id, 'confirmed')
 */
const handleConfirm = async () => {
    if (submitting.value || loading.value || !inboundOrder.value?.id) return
    const id = inboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '确认入库',
            message: `确定要确认入库单 ${inboundOrder.value.inboundNo} 吗？`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.updateInboundStatus(id, 'confirmed')
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '确认成功' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('确认入库失败:', error)
            const errorMsg = getApiErrorMessage(error, '确认入库失败')
            showToast(errorMsg)
        }
    } finally {
        submitting.value = false
    }
}

/**
 * 完成入库 (confirmed → completed)
 * 对应网页端 handleUpdateStatus(row.id, 'completed')
 */
const handleComplete = async () => {
    if (submitting.value || loading.value || !inboundOrder.value?.id) return
    const id = inboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '完成入库',
            message: `确定要完成入库单 ${inboundOrder.value.inboundNo} 并提交财务审核吗？审核通过后将更新正式库存。`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.updateInboundStatus(id, 'completed')
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '入库已提交，待财务审核后更新正式库存' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('完成入库失败:', error)
            const errorMsg = getApiErrorMessage(error, '完成入库失败')
            showToast(errorMsg)
        }
    } finally {
        submitting.value = false
    }
}

/**
 * 取消入库 (draft → cancelled)
 * 对应网页端 handleUpdateStatus(row.id, 'cancelled')
 */
const handleCancel = async () => {
    if (submitting.value || loading.value || !inboundOrder.value?.id) return
    const id = inboundOrder.value.id
    submitting.value = true
    try {
        await showConfirmDialog({
            title: '取消确认',
            message: `确定要取消入库单 ${inboundOrder.value.inboundNo} 吗？`
        })

        if (!isCurrentOrder(id)) return
        await inventoryApi.updateInboundStatus(id, 'cancelled')
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: '已取消' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            console.error('取消入库失败:', error)
            const errorMsg = getApiErrorMessage(error, '取消失败')
            showToast(errorMsg)
        }
    } finally {
        submitting.value = false
    }
}

const getFinanceStatusText = (status) => ({
    pending: '待财务审核',
    approved: '已审',
    rejected: '已驳回',
    reversed: '已反审',
    reversal_pending: '反审待审核'
}[status] || status || '-')

const getFinanceStatusTagType = (status) => ({
    pending: 'warning',
    approved: 'success',
    rejected: 'danger',
    reversed: 'default',
    reversal_pending: 'warning'
}[status] || 'default')

const handleFinanceApprove = async () => {
    if (financeActionLoading.value || loading.value || !inboundOrder.value?.id || !activePosting.value?.id) return
    if (financeSeparationReason.value || !showFinanceActions.value) return
    const id = inboundOrder.value.id
    const postingId = activePosting.value.id
    const wasReversal = isReversalPending.value
    financeActionLoading.value = true
    try {
        await showConfirmDialog({
            title: '财务审核确认',
            message: wasReversal
                ? '确认通过反审核申请？通过后将冲销原库存流水并更新业务单据。'
                : '确认通过财务审核？通过后确认存货成本并正式入账。'
        })
        if (!isCurrentOrder(id)) return
        await financeApi.inventoryPostings.approve(postingId)
        if (!isCurrentOrder(id)) return
        showToast({ type: 'success', message: wasReversal ? '反审核已通过，库存已冲销' : '财务审核通过，已确认入账' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id) && error !== 'cancel' && error !== 'close' && error?.message !== 'cancel' && error?.message !== 'close') {
            showToast(getApiErrorMessage(error, '财务审核失败'))
        }
    } finally {
        financeActionLoading.value = false
    }
}

const openRejectPopup = () => {
    if (financeActionLoading.value || financeSeparationReason.value || !showFinanceActions.value) return
    rejectRemark.value = ''
    rejectVisible.value = true
}

const submitFinanceReject = async () => {
    if (financeActionLoading.value || !inboundOrder.value?.id || !activePosting.value?.id) return
    const remark = String(rejectRemark.value || '').trim()
    if (!remark || remark.length > 1000) {
        showToast('请填写 1 至 1000 字的驳回原因')
        return
    }
    const id = inboundOrder.value.id
    const postingId = activePosting.value.id
    financeActionLoading.value = true
    try {
        await financeApi.inventoryPostings.reject(postingId, { remark })
        if (!isCurrentOrder(id)) return
        rejectVisible.value = false
        rejectRemark.value = ''
        showToast({ type: 'success', message: '审批已驳回' })
        await fetchDetail()
    } catch (error) {
        if (isCurrentOrder(id)) {
            showToast(getApiErrorMessage(error, '驳回失败'))
        }
    } finally {
        financeActionLoading.value = false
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
.text-error { color: var(--color-error-text); }
.sod-notice {
    margin-top: 4px;
    padding: 8px 10px;
    border-radius: 8px;
    font-size: 0.75rem;
    color: var(--module-blue-text);
    background: rgba(59, 130, 246, 0.1);
}
.reject-popup {
    padding: 16px;
    background: var(--bg-secondary);
}
.reject-popup__title {
    font-size: 1rem;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 12px;
}
.reject-popup__actions {
    display: flex;
    gap: 12px;
    margin-top: 12px;
}
</style>
