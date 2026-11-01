import { getApiErrorMessage } from '@/utils/errorHandler'
/**
 * BOM价格调整相关逻辑复用
 * 包含BOM查看、价格调整、历史记录等功能
 */
import { ref, reactive, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { financeApi } from '@/api/finance';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

export function useBomAdjustment() {
    // ========== BOM预览对话框状态 ==========
    const bomVisible = ref(false);
    const bomLoading = ref(false);
    const bomDialogMode = ref('preview'); // 'preview' | 'edit'
    const bomData = ref({
        hasBom: false,
        bom: null,
        details: [],
        totalCost: 0,
        lastSavedCost: 0,
        costVariance: 0,
        lastPricingDate: null
    });

    // ========== BOM价格调整对话框状态(简化版) ==========
    const bomPriceDialogVisible = ref(false);
    const bomPriceLoading = ref(false);
    const bomPriceData = ref({
        hasBom: false,
        details: [],
        totalCost: 0
    });

    // ========== 价格调整表单状态 ==========
    const priceAdjustDialogVisible = ref(false);
    const priceAdjustSubmitting = ref(false);
    const priceAdjustFormRef = ref(null);
    const priceAdjustForm = reactive({
        productId: null,
        bomId: null,
        materialId: null,
        materialName: '',
        materialCode: '',
        originalPrice: 0,
        adjustedPrice: 0,
        adjustmentReason: ''
    });

    // ========== 价格调整历史状态 ==========
    const priceHistoryDialogVisible = ref(false);
    const priceHistory = ref([]);
    const priceHistoryLoading = ref(false);
    const currentHistoryMaterial = ref('');

    // ========== 定价历史对话框状态 ==========
    const historyVisible = ref(false);
    const historyData = ref([]);
    const historyLoading = ref(false);
    const loadedForSession = new Set();
    const requests = usePageRequestScope({ onLeave: () => {
        bomVisible.value = false;
        bomPriceDialogVisible.value = false;
        priceHistoryDialogVisible.value = false;
        historyVisible.value = false;
        priceAdjustDialogVisible.value = false;
    } });
    for (const [visible, busy, key] of [
        [bomVisible, bomLoading, 'bom'], [bomPriceDialogVisible, bomPriceLoading, 'bom-price'],
        [priceHistoryDialogVisible, priceHistoryLoading, 'price-history'], [historyVisible, historyLoading, 'history'],
        [priceAdjustDialogVisible, priceAdjustSubmitting, 'adjust'],
    ]) {
        watch(visible, open => {
            if (!open) { requests.start(key); if (key !== 'adjust') busy.value = false; loadedForSession.delete(key); }
        }, { flush: 'sync' });
    }

    // ========== 方法 ==========

    // 查看BOM预览 (只读模式)
    const handleViewBom = async (row, mode = 'preview', currentProduct = null) => {
        const isCurrent = requests.start('bom');
        bomVisible.value = true;
        bomLoading.value = true;

        try {
            const [bomRes, detailRes] = await Promise.all([
                financeApi.getBomDetails(row.productId),
                financeApi.getPricingDetail(row.productId)
            ]);
            if (!isCurrent()) return;
            bomDialogMode.value = mode;
            bomData.value = bomRes.data;
            if (currentProduct) {
                currentProduct.value = { ...row, strategies: detailRes.data?.strategies || [] };
            }
            loadedForSession.add('bom');
        } catch (error) {
            if (!isCurrent()) return;
            ElMessage.error('获取BOM明细失败: ' + (getApiErrorMessage(error, '未知错误')));
            if (!loadedForSession.has('bom')) bomVisible.value = false;
        } finally {
            if (isCurrent()) bomLoading.value = false;
        }
    };

    // 打开BOM价格调整对话框 (定价设置专用)
    const handleViewBomPrice = async (productId) => {
        const isCurrent = requests.start('bom-price');
        bomPriceDialogVisible.value = true;
        bomPriceLoading.value = true;

        try {
            const res = await financeApi.getBomDetails(productId);
            if (!isCurrent()) return;
            bomPriceData.value = res.data;
            loadedForSession.add('bom-price');
        } catch (error) {
            if (!isCurrent()) return;
            ElMessage.error('获取BOM明细失败: ' + (getApiErrorMessage(error, '未知错误')));
            if (!loadedForSession.has('bom-price')) bomPriceDialogVisible.value = false;
        } finally {
            if (isCurrent()) bomPriceLoading.value = false;
        }
    };

    // 刷新BOM价格数据
    const refreshBomPrice = async (productId) => {
        if (!bomPriceDialogVisible.value) return;
        const isCurrent = requests.start('bom-price');
        bomPriceLoading.value = true;
        try {
            const res = await financeApi.getBomDetails(productId);
            if (!isCurrent()) return;
            bomPriceData.value = res.data;
            loadedForSession.add('bom-price');
        } catch {
            if (!isCurrent()) return;
            ElMessage.error('刷新BOM明细失败');
            if (!loadedForSession.has('bom-price')) bomPriceDialogVisible.value = false;
        } finally {
            if (isCurrent()) bomPriceLoading.value = false;
        }
    };

    // 打开价格调整对话框
    const openPriceAdjustDialog = (row, productId, sourceBomId) => {
        if (priceAdjustSubmitting.value) return;
        const actualBomId = row.bomId ?? sourceBomId;
        if (!productId || !row.materialId || !actualBomId) {
            ElMessage.warning('调价来源不完整，请重新打开当前产品的 BOM 明细');
            return;
        }
        requests.start('adjust');

        Object.assign(priceAdjustForm, {
            productId: productId,
            bomId: actualBomId,
            materialId: row.materialId,
            materialName: row.materialName,
            materialCode: row.materialCode,
            originalPrice: Number(row.originalPrice ?? row.currentPrice) || 0,
            adjustedPrice: Number(row.adjustedPrice ?? row.currentPrice) || 0,
            adjustmentReason: ''
        });
        priceAdjustDialogVisible.value = true;
    };

    // 保存价格调整
    const savePriceAdjustment = async (productId) => {
        if (priceAdjustSubmitting.value || !priceAdjustDialogVisible.value) return false;
        if (!priceAdjustForm.adjustmentReason || priceAdjustForm.adjustmentReason.trim() === '') {
            ElMessage.warning('请填写调整原因');
            return false;
        }

        const adjustedPrice = Number(priceAdjustForm.adjustedPrice);
        if (priceAdjustForm.adjustedPrice == null || priceAdjustForm.adjustedPrice === '' || !Number.isFinite(adjustedPrice) || adjustedPrice < 0) {
            ElMessage.warning('请填写有效的非负调整后价格');
            return false;
        }

        const isCurrent = requests.start('adjust');
        const payload = { ...priceAdjustForm, adjustedPrice, adjustmentReason: priceAdjustForm.adjustmentReason.trim() };
        try {
            priceAdjustSubmitting.value = true;
            await financeApi.saveBomPriceAdjustment(payload);
            if (!isCurrent()) return false;
            ElMessage.success('价格调整成功');
            priceAdjustDialogVisible.value = false;

            // 刷新数据
            if (productId) {
                if (bomPriceDialogVisible.value) {
                    await refreshBomPrice(productId);
                } else if (bomVisible.value) {
                    await handleViewBom({ productId: productId }, bomDialogMode.value);
                }
            }
            return true;
        } catch (error) {
            if (!isCurrent()) return false;
            console.error('保存价格调整失败:', error);
            ElMessage.error(getApiErrorMessage(error, '保存失败'));
            return false;
        } finally {
            priceAdjustSubmitting.value = false;
        }
    };

    // 查看价格调整历史
    const viewPriceHistory = async (row, productId) => {
        const isCurrent = requests.start('price-history');
        priceHistoryDialogVisible.value = true;
        priceHistoryLoading.value = true;
        try {
            const res = await financeApi.getBomPriceHistory(productId, row.materialId);
            if (!isCurrent()) return;
            currentHistoryMaterial.value = `${row.materialName} (${row.materialCode})`;
            priceHistory.value = res.data || [];
            priceHistoryDialogVisible.value = true;
            loadedForSession.add('price-history');
        } catch (error) {
            if (!isCurrent()) return;
            console.error('获取调整历史失败:', error);
            ElMessage.error('获取调整历史失败');
            if (!loadedForSession.has('price-history')) priceHistoryDialogVisible.value = false;
        } finally {
            if (isCurrent()) priceHistoryLoading.value = false;
        }
    };

    // 查看定价历史
    const handleHistory = async (row) => {
        const isCurrent = requests.start('history');
        historyVisible.value = true;
        historyLoading.value = true;
        try {
            const res = await financeApi.getPricingHistory(row.productId);
            if (!isCurrent()) return;
            historyData.value = res.data;
            loadedForSession.add('history');
        } catch {
            if (!isCurrent()) return;
            ElMessage.error('获取历史记录失败');
            if (!loadedForSession.has('history')) historyVisible.value = false;
        } finally {
            if (isCurrent()) historyLoading.value = false;
        }
    };

    return {
        // BOM预览状态
        bomVisible,
        bomLoading,
        bomDialogMode,
        bomData,
        // BOM价格调整状态
        bomPriceDialogVisible,
        bomPriceLoading,
        bomPriceData,
        // 价格调整表单状态
        priceAdjustDialogVisible,
        priceAdjustSubmitting,
        priceAdjustFormRef,
        priceAdjustForm,
        // 历史状态
        priceHistoryDialogVisible,
        priceHistory,
        priceHistoryLoading,
        currentHistoryMaterial,
        historyVisible,
        historyData,
        historyLoading,
        // 方法
        handleViewBom,
        handleViewBomPrice,
        refreshBomPrice,
        openPriceAdjustDialog,
        savePriceAdjustment,
        viewPriceHistory,
        handleHistory
    };
}
