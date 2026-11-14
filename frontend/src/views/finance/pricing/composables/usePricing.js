import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getApiErrorMessage } from '@/utils/errorHandler';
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
  let strategyFieldsForSession;
  let selectedIdsForSession;
  let strategyEchoComplete = true;
  let stopStrategyEcho;
  const costComplete = ref(true);
  const dialogRequests = usePageRequestScope({
    onLeave: () => {
      drawerVisible.value = false;
    },
  });
  watch(
    drawerVisible,
    (visible) => {
      if (!visible) {
        detailRequest += 1;
        drawerLoading.value = false;
        detailLoadedForSession = false;
        stopStrategyEcho?.();
      }
    },
    { flush: 'sync' }
  );

  const pricingForm = reactive({
    productId: null,
    costPrice: 0,
    suggestedPrice: 0,
    profitMargin: 0,
    effectiveDate: '',
    remarks: '',
    strategies: [],
  });

  const currentStrategies = () =>
    selectedIdsForSession?.value
      ? selectedIdsForSession.value.map((fieldId) => {
          const field = strategyFieldsForSession?.value?.find(
            (item) => String(item.id) === String(fieldId)
          );
          return { fieldId, fieldValue: field?.value };
        })
      : pricingForm.strategies.map((item) => ({
          fieldId: item.fieldId,
          fieldValue: item.fieldValue,
        }));

  const adjustedCostFor = (strategies = currentStrategies()) => {
    const base = Number(pricingForm.costPrice);
    return Number(
      strategies
        .reduce((cost, item) => {
          const field =
            strategyFieldsForSession?.value?.find(
              (value) => String(value.id) === String(item.fieldId)
            ) ||
            pricingForm.strategies.find((value) => String(value.fieldId) === String(item.fieldId));
          const value = Number(item.fieldValue);
          if (!field || !Number.isFinite(value) || Number(field.isAdditive ?? 1) !== 1) return cost;
          return cost + (field.fieldType === 'percentage' ? (base * value) / 100 : value);
        }, base)
        .toFixed(2)
    );
  };

  const updateMarkupFromPrice = (cost = adjustedCostFor()) => {
    pricingForm.profitMargin =
      cost > 0
        ? Number((((Number(pricingForm.suggestedPrice) - cost) / cost) * 100).toFixed(2))
        : 0;
  };

  // ========== 成本类型 ==========
  const costType = ref('bom');

  // ========== 设置(用于筛选和验证) ==========
  const settingsForm = reactive({
    lowMarginThreshold: 10,
    costVarianceThreshold: 5,
    minProfitMargin: -100,
    allowCostPrice: false,
    defaultFilter: '',
  });

  // ========== 验证规则 ==========
  const rules = {
    suggestedPrice: [{ required: true, message: '请输入建议售价', trigger: 'blur' }],
    effectiveDate: [{ required: true, message: '请选择生效日期', trigger: 'change' }],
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
      list = list.map((row) => {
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
        id: row.productId,
        code: row.productCode,
        name: row.productName,
        specs: row.productSpecs,
      };
      Object.assign(pricingForm, {
        productId: row.productId,
        costPrice: latestBomCost || 0,
        suggestedPrice: Number(currentPricing?.suggestedPrice) || 0,
        profitMargin: Number(currentPricing?.profitMargin) || 0,
        effectiveDate: dayjs().format('YYYY-MM-DD'),
        remarks: currentPricing?.remarks || '',
        strategies: (strategies || []).map((item) => ({ ...item })),
      });
      costType.value = type || 'none';
      costComplete.value = res.data.complete !== false;
      stopStrategyEcho?.();
      strategyFieldsForSession = availableStrategyFields;
      selectedIdsForSession = selectedStrategyFieldIds;
      availableStrategyFields?.value?.forEach((field) => {
        field.selected = false;
        field.value = 0;
      });
      if (selectedStrategyFieldIds?.value) selectedStrategyFieldIds.value = [];

      // 保留原策略，目录迟到时补齐回显；目录缺失时不提交空策略覆盖旧版本。
      const echoStrategies = () => {
        if (!isCurrent() || strategyEchoComplete) return;
        const selectedIds = [];
        pricingForm.strategies.forEach((strategyData) => {
          const field = availableStrategyFields?.value?.find(
            (f) => String(f.id) === String(strategyData.fieldId)
          );
          if (field) {
            field.selected = true;
            field.value = Number(strategyData.fieldValue);
            selectedIds.push(field.id);
          }
        });
        if (selectedStrategyFieldIds?.value !== undefined) {
          selectedStrategyFieldIds.value = selectedIds;
        }
        strategyEchoComplete = selectedIds.length === pricingForm.strategies.length;
        if (strategyEchoComplete) updateMarkupFromPrice();
      };
      strategyEchoComplete = !availableStrategyFields || pricingForm.strategies.length === 0;
      if (!strategyEchoComplete) {
        echoStrategies();
        stopStrategyEcho = watch(() => availableStrategyFields.value, echoStrategies, {
          flush: 'sync',
        });
      }
      if (strategyEchoComplete) updateMarkupFromPrice();
      if (!costComplete.value) ElMessage.warning('成本明细不完整，请补齐缺价并重新计算后保存');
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
    if (submitting.value || recalculating.value || drawerLoading.value || !drawerVisible.value)
      return;
    const request = detailRequest;
    const productId = currentProduct.value.id;
    recalculating.value = true;
    try {
      const res = await financeApi.calculateBomCost(productId);
      if (
        request !== detailRequest ||
        !drawerVisible.value ||
        currentProduct.value.id !== productId
      )
        return;
      if (res.data.complete === false || !Number.isFinite(Number(res.data.cost))) {
        throw new Error('成本明细不完整，请补齐缺价后重新计算');
      }
      pricingForm.costPrice = res.data.cost;
      costType.value = res.data.costType || 'none';
      costComplete.value = true;
      updateMarkupFromPrice();
      ElMessage.success('成本已更新');
    } catch (error) {
      if (request !== detailRequest || !drawerVisible.value) return;
      costComplete.value = false;
      ElMessage.error(getApiErrorMessage(error, '计算成本失败，请重试后再保存'));
    } finally {
      recalculating.value = false;
    }
  };

  // 价格变化时更新成本加成率
  const handlePriceChange = (calculateAdjustedCost) => {
    const cost = calculateAdjustedCost ? calculateAdjustedCost() : adjustedCostFor();
    const price = Number(pricingForm.suggestedPrice) || 0;
    if (cost > 0) {
      const margin = ((price - cost) / cost) * 100;
      pricingForm.profitMargin = Number(margin.toFixed(2));
    }
  };

  // 成本加成率变化时更新价格
  const handleMarginChange = (calculateAdjustedCost) => {
    const cost = calculateAdjustedCost ? calculateAdjustedCost() : adjustedCostFor();
    const margin = Number(pricingForm.profitMargin) || 0;
    if (cost > 0) {
      const price = cost * (1 + margin / 100);
      pricingForm.suggestedPrice = Number(price.toFixed(2));
    }
  };

  // 提交定价
  const submitPricing = async (selectedStrategies) => {
    if (
      !formRef.value ||
      submitting.value ||
      recalculating.value ||
      drawerLoading.value ||
      !drawerVisible.value
    )
      return false;
    const request = detailRequest;
    const inActivation = dialogRequests.start('save-pricing');
    const isCurrent = () => inActivation() && request === detailRequest && drawerVisible.value;
    submitting.value = true;
    try {
      if (!(await formRef.value.validate().catch(() => false)) || !isCurrent()) return false;
      if (!strategyEchoComplete) {
        ElMessage.error('策略目录尚未加载完整，请重新加载策略后保存，原策略已保留');
        return false;
      }
      if (!costComplete.value) {
        ElMessage.error('成本读取失败或明细不完整，请重新计算成功后保存');
        return false;
      }
      selectedStrategies = selectedStrategies ?? currentStrategies();
      if (!Array.isArray(selectedStrategies)) {
        ElMessage.warning('策略字段必须为有效明细数组');
        return false;
      }
      const cost = Number(pricingForm.costPrice);
      const price = Number(pricingForm.suggestedPrice);
      const inputMargin = Number(pricingForm.profitMargin);
      if (
        ['costPrice', 'suggestedPrice', 'profitMargin'].some(
          (key) => pricingForm[key] == null || pricingForm[key] === ''
        ) ||
        ![cost, price, inputMargin].every(Number.isFinite) ||
        cost < 0 ||
        price < 0
      ) {
        ElMessage.warning('请填写有效的非负成本、售价和成本加成率');
        return false;
      }
      if (
        selectedStrategies.some(
          (item) =>
            item.fieldValue == null ||
            item.fieldValue === '' ||
            !Number.isFinite(Number(item.fieldValue)) ||
            Number(item.fieldValue) < 0
        )
      ) {
        ElMessage.warning('策略字段值必须为有效的非负数字');
        return false;
      }
      const adjustedCost = adjustedCostFor(selectedStrategies);
      if (adjustedCost <= 0 && price > 0) {
        ElMessage.error('缺少有效成本，请重新计算后保存');
        return false;
      }
      updateMarkupFromPrice(adjustedCost);
      const margin = Number(pricingForm.profitMargin);
      if (price < adjustedCost && !settingsForm.allowCostPrice) {
        ElMessage.error('售价不能低于成本价');
        return false;
      }
      if (!settingsForm.allowCostPrice && price === adjustedCost) {
        ElMessage.error('当前设置不允许成本价销售');
        return false;
      }
      if (settingsForm.minProfitMargin > -100 && margin < settingsForm.minProfitMargin) {
        ElMessage.error(`成本加成率不能低于 ${settingsForm.minProfitMargin}%`);
        return false;
      }
      if (margin < settingsForm.lowMarginThreshold && margin >= settingsForm.minProfitMargin) {
        ElMessage.warning(`低成本加成率警告：当前成本加成率 ${margin.toFixed(2)}%`);
      }
      const submitData = {
        ...pricingForm,
        costPrice: cost,
        suggestedPrice: price,
        profitMargin: margin,
        strategies: selectedStrategies.map((item) => ({ ...item })),
      };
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
        filterType: filterType.value,
      });

      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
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
          } catch (parseError) {
            console.warn('[usePricing] 解析本地定价配置失败，忽略缓存:', parseError?.message || parseError);
          }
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
        } catch (parseError) {
          console.warn('[usePricing] 降级读取本地定价配置失败:', parseError?.message || parseError);
        }
      }
    }
  };

  // 保存设置
  const saveSettings = async () => {
    if (savingSettings.value) return false;
    if (
      ['lowMarginThreshold', 'costVarianceThreshold', 'minProfitMargin'].some(
        (key) =>
          settingsForm[key] == null ||
          settingsForm[key] === '' ||
          !Number.isFinite(Number(settingsForm[key])) ||
          Number(settingsForm[key]) > 100 ||
          Number(settingsForm[key]) < (key === 'minProfitMargin' ? -100 : 0)
      )
    ) {
      ElMessage.warning('请填写有效的成本加成率和成本变动阈值');
      return false;
    }
    const payload = { ...settingsForm };
    savingSettings.value = true;
    try {
      // 保存到后端
      await financeApi.updatePricingSettings(payload);
      // 同时保存到本地作为备份
      try {
        localStorage.setItem('pricingSettings', JSON.stringify(payload));
      } catch {
        /* 服务端已保存，本地缓存不可用不影响结果。 */
      }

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
    costComplete,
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
    resetSettings,
  };
}
