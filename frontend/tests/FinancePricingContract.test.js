import { beforeEach, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import { usePricing } from '@/views/finance/pricing/composables/usePricing';
import { useStrategyFields } from '@/views/finance/pricing/composables/useStrategyFields';
import { useBomAdjustment } from '@/views/finance/pricing/composables/useBomAdjustment';
import { ElMessage } from 'element-plus/es/components/message/index';

const api = vi.hoisted(() => ({
  getPricingList: vi.fn(),
  getPricingDetail: vi.fn(),
  createPricing: vi.fn(),
  calculateBomCost: vi.fn(),
  getStrategyFields: vi.fn(),
  saveBomPriceAdjustment: vi.fn(),
  getBomDetails: vi.fn(),
  getBomPriceHistory: vi.fn(),
  getPricingHistory: vi.fn(),
  updateStrategyField: vi.fn(),
  createStrategyField: vi.fn(),
  deleteStrategyField: vi.fn(),
  toggleStrategyField: vi.fn(),
  updatePricingSettings: vi.fn(),
}));
vi.mock('@/api/finance', () => ({ financeApi: api }));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn(async () => 'confirm') },
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
beforeEach(() => {
  vi.clearAllMocks();
  api.getPricingList.mockResolvedValue({ data: { list: [], total: 0 } });
  api.createPricing.mockResolvedValue({ data: {} });
  api.getStrategyFields.mockResolvedValue({ data: [] });
  api.updatePricingSettings.mockResolvedValue({ data: {} });
  api.getPricingDetail.mockResolvedValue({
    data: {
      currentPricing: { suggestedPrice: 240, profitMargin: 100, remarks: '已存' },
      latestBomCost: 120,
      costType: 'purchase',
      strategies: [{ fieldId: 7, fieldValue: 10 }],
    },
  });
});
const product = { productId: 1, productCode: 'P-1', productName: '测试产品', productSpecs: '规格' };

test('the real camelCase API contract fills pricing and strategy fields and submits the same values', async () => {
  const pricing = usePricing();
  const fields = ref([{ id: 7, fieldLabel: '包装', fieldType: 'amount', isAdditive: 1 }]);
  const selected = ref([]);
  await pricing.handleEdit(product, fields, selected);
  expect(pricing.currentProduct.value.specs).toBe('规格');
  expect(pricing.pricingForm).toMatchObject({
    productId: 1,
    costPrice: 120,
    suggestedPrice: 240,
    profitMargin: 84.62,
  });
  expect(selected.value).toEqual([7]);
  expect(fields.value[0].value).toBe(10);
  pricing.formRef.value = { validate: async () => true };
  await expect(pricing.submitPricing([{ fieldId: 7, fieldValue: 10 }])).resolves.toBe(true);
  expect(api.createPricing).toHaveBeenCalledWith(
    expect.objectContaining({
      productId: 1,
      costPrice: 120,
      suggestedPrice: 240,
      profitMargin: 84.62,
      strategies: [{ fieldId: 7, fieldValue: 10 }],
    })
  );
});
test('strategy cost calculations and submission read actual API field names', async () => {
  const strategy = useStrategyFields();
  api.getStrategyFields.mockResolvedValue({
    data: [
      { id: 1, fieldLabel: '金额', unit: '元', fieldType: 'amount', isAdditive: 1, value: 10 },
      { id: 2, fieldType: 'percentage', isAdditive: 1, value: 5 },
      { id: 3, fieldType: 'amount', isAdditive: 0, value: 90 },
    ],
  });
  await strategy.loadAvailableFields();
  strategy.selectedFieldIds.value = [1, 2, 3];
  expect(strategy.calculateAdjustedCost(100)).toBe(115);
  expect(strategy.getFieldLabel(1)).toBe('金额 (元)');
  expect(strategy.getSelectedStrategies()[0]).toEqual({ fieldId: 1, fieldValue: 10 });
});
test('a stale product response or a closed drawer cannot overwrite the current pricing form', async () => {
  const old = deferred();
  api.getPricingDetail.mockReturnValueOnce(old.promise);
  const pricing = usePricing();
  const first = pricing.handleEdit(product);
  await pricing.handleEdit({ ...product, productId: 2 });
  old.resolve({ data: { currentPricing: { suggestedPrice: 999 }, latestBomCost: 999 } });
  await first;
  expect(pricing.pricingForm).toMatchObject({ productId: 2, suggestedPrice: 240, costPrice: 120 });
  const closing = deferred();
  api.getPricingDetail.mockReturnValueOnce(closing.promise);
  const pending = pricing.handleEdit(product);
  pricing.drawerVisible.value = false;
  closing.resolve({ data: { currentPricing: { suggestedPrice: 999 }, latestBomCost: 999 } });
  await pending;
  expect(pricing.pricingForm).toMatchObject({ productId: 2, suggestedPrice: 240, costPrice: 120 });
  expect(pricing.drawerVisible.value).toBe(false);
});

test('a failed concurrent reopening keeps the previous pricing form hidden and allows a fresh retry', async () => {
  const pricing = usePricing();
  await pricing.handleEdit(product);
  pricing.drawerVisible.value = false;
  const pending = deferred();
  api.getPricingDetail
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(new Error('新产品失败'));
  const old = pricing.handleEdit({ ...product, productId: 2 });
  await pricing.handleEdit({ ...product, productId: 3 });
  expect(pricing.drawerVisible.value).toBe(false);
  expect(pricing.drawerLoading.value).toBe(false);
  pending.resolve({ data: { currentPricing: { suggestedPrice: 999 }, latestBomCost: 999 } });
  await old;
  expect(pricing.pricingForm.productId).toBe(1);
  await pricing.handleEdit({ ...product, productId: 3 });
  api.getPricingDetail.mockRejectedValueOnce(new Error('切换失败'));
  await pricing.handleEdit({ ...product, productId: 4 });
  expect(pricing.drawerVisible.value).toBe(true);
  expect(pricing.pricingForm.productId).toBe(3);
});

test.each([
  {
    method: 'handleViewBom',
    request: 'getBomDetails',
    visible: 'bomVisible',
    loading: 'bomLoading',
    data: 'bomData',
    args: (id) => [{ productId: id }],
  },
  {
    method: 'handleViewBomPrice',
    request: 'getBomDetails',
    visible: 'bomPriceDialogVisible',
    loading: 'bomPriceLoading',
    data: 'bomPriceData',
    args: (id) => [id],
  },
  {
    method: 'viewPriceHistory',
    request: 'getBomPriceHistory',
    visible: 'priceHistoryDialogVisible',
    loading: 'priceHistoryLoading',
    data: 'priceHistory',
    args: (id) => [{ materialId: id }, id],
  },
  {
    method: 'handleHistory',
    request: 'getPricingHistory',
    visible: 'historyVisible',
    loading: 'historyLoading',
    data: 'historyData',
    args: (id) => [{ productId: id }],
  },
])('$method cannot reuse a closed session when the latest initial request fails', async (page) => {
  const bom = useBomAdjustment();
  const request = api[page.request];
  request.mockResolvedValue({ data: [{ id: 1 }] });
  await bom[page.method](...page.args(1));
  bom[page.visible].value = false;
  const pending = deferred();
  request.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('新详情失败'));
  const old = bom[page.method](...page.args(2));
  await bom[page.method](...page.args(3));
  expect(bom[page.visible].value).toBe(false);
  expect(bom[page.loading].value).toBe(false);
  pending.resolve({ data: [{ id: 2 }] });
  await old;
  expect(bom[page.data].value).toEqual([{ id: 1 }]);
  request.mockResolvedValueOnce({ data: [{ id: 3 }] });
  await bom[page.method](...page.args(3));
  request.mockRejectedValueOnce(new Error('切换失败'));
  await bom[page.method](...page.args(4));
  expect(bom[page.visible].value).toBe(true);
  expect(bom[page.data].value).toEqual([{ id: 3 }]);
});
test('list and cost-warning fields use camelCase and an old search cannot replace newer results', async () => {
  const old = deferred();
  const pricing = usePricing();
  api.getPricingList.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
    data: {
      list: [{ productId: 2, costVariancePercent: 20 }],
      total: 1,
    },
  });
  const first = pricing.fetchData();
  await pricing.fetchData();
  old.resolve({ data: { list: [{ productId: 1 }], total: 30 } });
  await first;
  expect(pricing.tableData.value).toEqual([
    { productId: 2, costVariancePercent: 20, costVarianceFlag: true },
  ]);
  expect(pricing.total.value).toBe(1);
});
test('BOM adjustments retain a legitimate zero price and submit camelCase fields', async () => {
  const bom = useBomAdjustment();
  bom.bomData.value = { bom: { id: 8 } };
  bom.openPriceAdjustDialog(
    {
      bomId: 8,
      materialId: 3,
      materialName: '物料',
      materialCode: 'M3',
      originalPrice: 10,
      adjustedPrice: 0,
      currentPrice: 10,
    },
    1
  );
  expect(bom.priceAdjustForm).toMatchObject({
    productId: 1,
    bomId: 8,
    materialId: 3,
    adjustedPrice: 0,
  });
  bom.priceAdjustForm.adjustmentReason = '确认赠送';
  await bom.savePriceAdjustment();
  expect(api.saveBomPriceAdjustment).toHaveBeenCalledWith(
    expect.objectContaining({
      adjustedPrice: 0,
      adjustmentReason: '确认赠送',
      productId: 1,
      materialId: 3,
    })
  );
});

test.each([undefined, null, '', NaN, Infinity, -1])(
  'BOM adjustment rejects missing or invalid price %s without losing the reason',
  async (value) => {
    const bom = useBomAdjustment();
    bom.openPriceAdjustDialog({ bomId: 8, materialId: 3, currentPrice: 10 }, 1);
    Object.assign(bom.priceAdjustForm, { adjustedPrice: value, adjustmentReason: '核对采购价格' });
    expect(await bom.savePriceAdjustment()).toBe(false);
    expect(api.saveBomPriceAdjustment).not.toHaveBeenCalled();
    expect(bom.priceAdjustDialogVisible.value).toBe(true);
    expect(bom.priceAdjustForm.adjustmentReason).toBe('核对采购价格');
  }
);

test('strategy save locks before asynchronous validation and keeps the entered form after a failed request', async () => {
  const strategy = useStrategyFields();
  strategy.handleAdd();
  Object.assign(strategy.form, { fieldName: 'packing', fieldLabel: '包装费', sortOrder: 3 });
  const validation = deferred(),
    request = deferred();
  strategy.formRef.value = { validate: () => validation.promise };
  api.createStrategyField.mockReturnValueOnce(request.promise);
  const first = strategy.save();
  await strategy.save();
  strategy.handleAdd();
  expect(strategy.form.fieldName).toBe('packing');
  expect(strategy.submitting.value).toBe(true);
  validation.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(api.createStrategyField).toHaveBeenCalledTimes(1);
  expect(api.createStrategyField.mock.calls[0][0]).not.toBe(strategy.form);
  request.reject(new Error('名称重复'));
  await first;
  expect(strategy.submitting.value).toBe(false);
  expect(strategy.dialogVisible.value).toBe(true);
  expect(strategy.form.fieldLabel).toBe('包装费');
});

test('closing a strategy form during validation cancels the write and a rejected validator releases its lock', async () => {
  const strategy = useStrategyFields();
  strategy.handleAdd();
  const validation = deferred();
  strategy.formRef.value = { validate: () => validation.promise };
  const save = strategy.save();
  strategy.dialogVisible.value = false;
  validation.resolve(true);
  await save;
  expect(api.createStrategyField).not.toHaveBeenCalled();
  strategy.handleAdd();
  strategy.formRef.value = {
    validate: async () => {
      throw new Error('必填项');
    },
  };
  await strategy.save();
  expect(strategy.submitting.value).toBe(false);
});

test('strategy toggle blocks a second toggle and edit until the first write completes', async () => {
  const strategy = useStrategyFields();
  const request = deferred(),
    row = { id: 3, isActive: 1 };
  api.toggleStrategyField.mockReturnValueOnce(request.promise);
  const first = strategy.handleToggle(row, 0);
  await strategy.handleToggle(row, 0);
  strategy.handleEdit(row);
  expect(api.toggleStrategyField).toHaveBeenCalledExactlyOnceWith(3);
  expect(strategy.dialogVisible.value).toBe(false);
  expect(row.isActive).toBe(1);
  request.resolve({ data: {} });
  await first;
  expect(row.isActive).toBe(0);
  expect(strategy.submitting.value).toBe(false);
});

test('pricing validation rejects nonfinite values and prevents save while recalculation is pending', async () => {
  const pricing = usePricing();
  await pricing.handleEdit(product);
  pricing.formRef.value = { validate: async () => true };
  pricing.pricingForm.suggestedPrice = Infinity;
  expect(await pricing.submitPricing()).toBe(false);
  expect(api.createPricing).not.toHaveBeenCalled();
  pricing.pricingForm.suggestedPrice = 240;
  const request = deferred();
  api.calculateBomCost.mockReturnValueOnce(request.promise);
  const recalculation = pricing.recalculateCost();
  expect(await pricing.submitPricing()).toBe(false);
  await pricing.recalculateCost();
  expect(api.calculateBomCost).toHaveBeenCalledTimes(1);
  request.resolve({ data: { cost: 125 } });
  await recalculation;
  expect(pricing.pricingForm.costPrice).toBe(125);
  expect(pricing.recalculating.value).toBe(false);
});

test('pricing save cannot change product or submit twice and a failed write retains all inputs', async () => {
  const pricing = usePricing();
  await pricing.handleEdit(product);
  pricing.formRef.value = { validate: async () => true };
  const request = deferred();
  api.createPricing.mockReturnValueOnce(request.promise);
  const save = pricing.submitPricing([{ fieldId: 7, fieldValue: 10 }]);
  await Promise.resolve();
  await Promise.resolve();
  await pricing.handleEdit({ ...product, productId: 2 });
  expect(await pricing.submitPricing()).toBe(false);
  expect(pricing.pricingForm.productId).toBe(1);
  expect(api.createPricing).toHaveBeenCalledTimes(1);
  request.reject(new Error('保存失败'));
  await save;
  expect(pricing.drawerVisible.value).toBe(true);
  expect(pricing.pricingForm.suggestedPrice).toBe(240);
  expect(pricing.submitting.value).toBe(false);
});

test('pricing settings only report success after persistence and reset failures are not announced as success', async () => {
  const pricing = usePricing();
  pricing.settingsForm.lowMarginThreshold = 18;
  const request = deferred();
  api.updatePricingSettings.mockReturnValueOnce(request.promise);
  const save = pricing.saveSettings();
  expect(await pricing.saveSettings()).toBe(false);
  expect(api.updatePricingSettings).toHaveBeenCalledTimes(1);
  expect(ElMessage.success).not.toHaveBeenCalled();
  request.reject(new Error('服务不可用'));
  expect(await save).toBe(false);
  expect(pricing.settingsForm.lowMarginThreshold).toBe(18);
  expect(pricing.savingSettings.value).toBe(false);
  api.updatePricingSettings.mockRejectedValueOnce(new Error('服务不可用'));
  expect(await pricing.resetSettings()).toBe(false);
  expect(ElMessage.success).not.toHaveBeenCalled();
});

test.each([null, '', Infinity, -1, 101])(
  'pricing settings reject invalid thresholds %s before writing',
  async (value) => {
    const pricing = usePricing();
    pricing.settingsForm.lowMarginThreshold = value;
    expect(await pricing.saveSettings()).toBe(false);
    expect(api.updatePricingSettings).not.toHaveBeenCalled();
  }
);

test('adjustments use the current detail source instead of a previously opened BOM cache', async () => {
  const bom = useBomAdjustment();
  bom.bomData.value = { bom: { id: 8 } };
  bom.bomPriceData.value = { bom: { id: 9 } };
  bom.openPriceAdjustDialog({ bomId: 9, materialId: 3, currentPrice: 10 }, 2, 9);
  bom.priceAdjustForm.adjustmentReason = '产品二调价';
  await bom.savePriceAdjustment();
  expect(api.saveBomPriceAdjustment).toHaveBeenCalledWith(
    expect.objectContaining({ productId: 2, bomId: 9, materialId: 3 })
  );
});

test.each([-2, NaN, null, ''])(
  'selected strategy value %s is rejected by the actual pricing submit path',
  async (value) => {
    const pricing = usePricing(),
      strategy = useStrategyFields();
    await pricing.handleEdit(product);
    pricing.formRef.value = { validate: async () => true };
    strategy.availableFields.value = [{ id: 7, value }];
    strategy.selectedFieldIds.value = [7];
    expect(strategy.getSelectedStrategies()).toHaveLength(1);
    expect(await pricing.submitPricing(strategy.getSelectedStrategies())).toBe(false);
    expect(api.createPricing).not.toHaveBeenCalled();
  }
);
