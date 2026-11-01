import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
/**
 * 产品定价相关逻辑复用
 * 包含列表、搜索、定价表单等功能
 */
import { ref, reactive, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import dayjs from 'dayjs';
import { financeApi } from '@/api/finance';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

export function usePricing() {
    // ========== 列表状态 ==========
    const loading = ref(false);
    const tableData = ref([]);
    const currentPage = ref(1);
    const pageSize = ref(getThemeDefaultPageSize(10));
    const total = ref(0);
    const searchQuery = ref('');
    const filterType = ref('');
    const exporting = ref(false);

    // ========== 定价抽屉状态 ==========
    const drawerVisible = ref(false);
    const drawerLoading = ref(false);
    const submitting = ref(false);
    const recalculating = ref(false);
    const savingSettings = ref(false);
    const currentProduct = ref({});
    const formRef = ref(null);
    let listRequest = 0;
    let detailRequest = 0;
    let detailLoadedForSession = false;
    const dialogRequests = usePageRequestScope({ onLeave: () => { drawerVisible.value = false; } });
    watch(drawerVisible, (visible) => {
        if (!visible) { detailRequest += 1; drawerLoading.value = false; detailLoadedForSession = false; }
    }, { flush: 'sync' });

    const pricingForm = reactive({
        productId: null,
        costPrice: 0,
        suggestedPrice: 0,
        profitMargin: 0,
        effectiveDate: '',
        remarks: '',
        strategies: []
    });

    // ========== 成本类型 ==========
    const costType = ref('bom');

    // ========== 设置(用于筛选和验证) ==========
    const settingsForm = reactive({
        lowMarginThreshold: 10,
        costVarianceThreshold: 5,
        minProfitMargin: -100,
        allowCostPrice: false,
        defaultFilter: ''
    });

    // ========== 验证规则 ==========
    const rules = {
        suggestedPrice: [{ required: true, message: '请输入建议售价', trigger: 'blur' }],
        effectiveDate: [{ required: true, message: '请选择生效日期', trigger: 'change' }]
    };

    // ========== 方法 ==========

    // 获取列表数据
    const fetchData = async () => {
        const request = ++listRequest;
        loading.value = true;
        try {
            const res = await financeApi.getPricingList({
                page: currentPage.value,
                pageSize: pageSize.value,
                search: searchQuery.value,
                filterType: filterType.value,
                // 服务端分页筛选，避免前端截断导致 total 错误
                lowMarginThreshold: settingsForm.lowMarginThreshold,
                costVarianceThreshold: settingsForm.costVarianceThreshold,
            });
            if (request !== listRequest) return;

            let list = res.data.list;
            const listTotal = res.data.total;

            // 应用成本变动阈值（展示标记）
            list = list.map(row => {
                const showCostWarning = row.costVariancePercent > settingsForm.costVarianceThreshold;
                return { ...row, costVarianceFlag: showCostWarning };
            });

            tableData.value = list;
            total.value = listTotal;
        } catch (error) {
            if (request !== listRequest) return;
            console.error(error);
            ElMessage.error('获取列表失败');
        } finally {
            if (request === listRequest) loading.value = false;
        }
    };

    // 搜索
    const handleSearch = () => {
        currentPage.value = 1;
        fetchData();
    };

    // 打开定价编辑
    const handleEdit = async (row, availableStrategyFields, selectedStrategyFieldIds) => {
        if (submitting.value || recalculating.value) return;
        const request = ++detailRequest;
        const inActivation = dialogRequests.start('pricing');
        const isCurrent = () => inActivation() && request === detailRequest;
        drawerVisible.value = true;
        drawerLoading.value = true;

        try {
            const res = await financeApi.getPricingDetail(row.productId);
            if (!isCurrent()) return;
            const { currentPricing, latestBomCost, costType: type, strategies } = res.data;
            currentProduct.value = {
                id: row.productId, code: row.productCode, name: row.productName, specs: row.productSpecs
            };
            Object.assign(pricingForm, {
                productId: row.productId, costPrice: latestBomCost || 0,
                suggestedPrice: Number(currentPricing?.suggestedPrice) || 0,
                profitMargin: Number(currentPricing?.profitMargin) || 0,
                effectiveDate: dayjs().format('YYYY-MM-DD'), remarks: currentPricing?.remarks || '', strategies: []
            });
            costType.value = type || 'none';
            availableStrategyFields?.value?.forEach(field => { field.selected = false; field.value = 0; });
            if (selectedStrategyFieldIds?.value) selectedStrategyFieldIds.value = [];

            // 回显策略字段
            if (strategies && strategies.length > 0 && availableStrategyFields?.value) {
                const selectedIds = [];
                strategies.forEach(strategyData => {
                    const field = availableStrategyFields.value.find(f => f.id === strategyData.fieldId);
                    if (field) {
                        field.selected = true;
                        field.value = Number(strategyData.fieldValue);
                        selectedIds.push(field.id);
                    }
                });
                if (selectedStrategyFieldIds?.value !== undefined) {
                    selectedStrategyFieldIds.value = selectedIds;
                }
            }
            detailLoadedForSession = true;
        } catch {
            if (!isCurrent()) return;
            ElMessage.error('获取详情失败');
            if (!detailLoadedForSession) drawerVisible.value = false;
        } finally {
            if (isCurrent()) drawerLoading.value = false;
        }
    };

    // 重新计算成本
    const recalculateCost = async () => {
        if (submitting.value || recalculating.value || drawerLoading.value || !drawerVisible.value) return;
        const request = detailRequest;
        const productId = currentProduct.value.id;
        recalculating.value = true;
        try {
            const res = await financeApi.calculateBomCost(productId);
            if (request !== detailRequest || !drawerVisible.value || currentProduct.value.id !== productId) return;
            pricingForm.costPrice = res.data.cost;
            costType.value = res.data.costType || 'none';
            ElMessage.success('成本已更新');
        } catch {
            if (request !== detailRequest || !drawerVisible.value) return;
            ElMessage.error('计算成本失败');
        } finally {
            recalculating.value = false;
        }
    };

    // 价格变化时更新利润率
    const handlePriceChange = (calculateAdjustedCost) => {
        const cost = calculateAdjustedCost ? calculateAdjustedCost() : Number(pricingForm.costPrice) || 0;
        const price = Number(pricingForm.suggestedPrice) || 0;
        if (cost > 0) {
            const margin = ((price - cost) / cost) * 100;
            pricingForm.profitMargin = Number(margin.toFixed(2));
        }
    };

    // 利润率变化时更新价格
    const handleMarginChange = (calculateAdjustedCost) => {
        const cost = calculateAdjustedCost ? calculateAdjustedCost() : Number(pricingForm.costPrice) || 0;
        const margin = Number(pricingForm.profitMargin) || 0;
        if (cost > 0) {
            const price = cost * (1 + margin / 100);
            pricingForm.suggestedPrice = Number(price.toFixed(2));
        }
    };

    // 提交定价
    const submitPricing = async (selectedStrategies = []) => {
        if (!formRef.value || submitting.value || recalculating.value || drawerLoading.value || !drawerVisible.value) return false;
        const request = detailRequest;
        const inActivation = dialogRequests.start('save-pricing');
        const isCurrent = () => inActivation() && request === detailRequest && drawerVisible.value;
        submitting.value = true;
        try {
            if (!(await formRef.value.validate().catch(() => false)) || !isCurrent()) return false;
            const cost = Number(pricingForm.costPrice);
            const price = Number(pricingForm.suggestedPrice);
            const margin = Number(pricingForm.profitMargin);
            if (['costPrice', 'suggestedPrice', 'profitMargin'].some(key => pricingForm[key] == null || pricingForm[key] === '') ||
                ![cost, price, margin].every(Number.isFinite) || cost < 0 || price < 0) {
                ElMessage.warning('请填写有效的非负成本、售价和有效利润率');
                return false;
            }
            if (selectedStrategies.some(item => item.fieldValue == null || item.fieldValue === '' || !Number.isFinite(Number(item.fieldValue)) || Number(item.fieldValue) < 0)) {
                ElMessage.warning('策略字段值必须为有效的非负数字');
                return false;
            }
            if (price < cost && !settingsForm.allowCostPrice) {
                ElMessage.error('售价不能低于成本价');
                return false;
            }
            if (!settingsForm.allowCostPrice && price === cost) {
                ElMessage.error('当前设置不允许成本价销售');
                return false;
            }
            if (settingsForm.minProfitMargin > -100 && margin < settingsForm.minProfitMargin) {
                ElMessage.error(`利润率不能低于 ${settingsForm.minProfitMargin}%`);
                return false;
            }
            if (margin < settingsForm.lowMarginThreshold && margin >= settingsForm.minProfitMargin) {
                ElMessage.warning(`⚠️ 低利润率警告：当前利润率 ${margin.toFixed(2)}%`);
            }
            const submitData = { ...pricingForm, costPrice: cost, suggestedPrice: price, profitMargin: margin,
                strategies: selectedStrategies.map(item => ({ ...item })) };
            await financeApi.createPricing(submitData);
            ElMessage.success('保存成功');
            if (isCurrent()) drawerVisible.value = false;
            await fetchData();
            return true;
        } catch (error) {
            if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '保存失败'));
            return false;
        } finally {
            submitting.value = false;
        }
    };

    // 导出
    const handleExport = async () => {
        exporting.value = true;
        try {
            const res = await financeApi.exportPricingList({
                search: searchQuery.value,
                filterType: filterType.value
            });

            const blob = new Blob([res.data], {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            });
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `产品定价表_${dayjs().format('YYYYMMDD_HHmmss')}.xlsx`;
            link.click();
            window.URL.revokeObjectURL(url);

            ElMessage.success('导出成功');
        } catch (error) {
            console.error(error);
            ElMessage.error('导出失败');
        } finally {
            exporting.value = false;
        }
    };

    // 加载设置
    const loadSettings = async () => {
        try {
            // 尝试从后端加载
            const res = await financeApi.getPricingSettings();
            if (res.data && Object.keys(res.data).length > 0) {
                Object.assign(settingsForm, res.data);
                if (settingsForm.defaultFilter) {
                    filterType.value = settingsForm.defaultFilter;
                }
            } else {
                // 如果后端没有，尝试本地或者使用默认
                const saved = localStorage.getItem('pricingSettings');
                if (saved) {
                    try {
                        const settings = JSON.parse(saved);
                        Object.assign(settingsForm, settings);
                        // 同步到后端
                        saveSettings();
                    } catch { }
                }
            }
        } catch (error) {
            console.error('加载设置失败', error);
            // 降级到本地存储
            const saved = localStorage.getItem('pricingSettings');
            if (saved) {
                try {
                    const settings = JSON.parse(saved);
                    Object.assign(settingsForm, settings);
                } catch { }
            }
        }
    };

    // 保存设置
    const saveSettings = async () => {
        if (savingSettings.value) return false;
        if (['lowMarginThreshold', 'costVarianceThreshold', 'minProfitMargin'].some(key =>
            settingsForm[key] == null || settingsForm[key] === '' || !Number.isFinite(Number(settingsForm[key])) ||
            Number(settingsForm[key]) > 100 || Number(settingsForm[key]) < (key === 'minProfitMargin' ? -100 : 0))) {
            ElMessage.warning('请填写有效的利润率和成本变动阈值');
            return false;
        }
        const payload = { ...settingsForm };
        savingSettings.value = true;
        try {
            // 保存到后端
            await financeApi.updatePricingSettings(payload);
            // 同时保存到本地作为备份
            try { localStorage.setItem('pricingSettings', JSON.stringify(payload)); } catch { /* 服务端已保存，本地缓存不可用不影响结果。 */ }

            ElMessage.success('设置已保存');
            await fetchData();
            return true;
        } catch (error) {
            ElMessage.error(getApiErrorMessage(error, '保存设置失败'));
            return false;
        } finally {
            savingSettings.value = false;
        }
    };

    // 重置设置
    const resetSettings = async () => {
        if (savingSettings.value) return false;
        settingsForm.lowMarginThreshold = 10;
        settingsForm.costVarianceThreshold = 5;
        settingsForm.minProfitMargin = -100;
        settingsForm.allowCostPrice = false;
        settingsForm.defaultFilter = '';
        return saveSettings();
    };

    return {
        // 状态
        loading,
        tableData,
        currentPage,
        pageSize,
        total,
        searchQuery,
        filterType,
        exporting,
        drawerVisible,
        drawerLoading,
        submitting,
        recalculating,
        savingSettings,
        currentProduct,
        formRef,
        pricingForm,
        costType,
        settingsForm,
        rules,
        // 方法
        fetchData,
        handleSearch,
        handleEdit,
        recalculateCost,
        handlePriceChange,
        handleMarginChange,
        submitPricing,
        handleExport,
        loadSettings,
        saveSettings,
        resetSettings
    };
}
