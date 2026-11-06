import { beforeEach, expect, test, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { usePricing } from '@/views/finance/pricing/composables/usePricing';
import ProductPricing from '@/views/finance/pricing/ProductPricing.vue';
import { clickButton, financeDirectives, financeStubs } from './helpers/financeFormHarness';
import { ElMessage } from 'element-plus/es/components/message/index';

const api = vi.hoisted(() => ({
  getPricingList: vi.fn(),
  getPricingDetail: vi.fn(),
  createPricing: vi.fn(),
  calculateBomCost: vi.fn(),
  getPricingSettings: vi.fn(),
  getStrategyFields: vi.fn(),
}));
vi.mock('@/api/finance', () => ({ financeApi: api }));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
const product = { productId: 1, productCode: 'TEST-P', productName: '合成定价产品' };
beforeEach(() => {
  vi.resetAllMocks();
  api.getPricingList.mockResolvedValue({ data: { list: [], total: 0 } });
  api.createPricing.mockResolvedValue({ data: {} });
  api.getPricingSettings.mockResolvedValue({ data: {} });
  api.getStrategyFields.mockResolvedValue({ data: [] });
  api.getPricingDetail.mockResolvedValue({
    data: {
      currentPricing: { costPrice: 100, suggestedPrice: 200, profitMargin: 100 },
      latestBomCost: 100,
      costType: 'purchase',
      complete: true,
      strategies: [],
    },
  });
  api.calculateBomCost.mockResolvedValue({ data: { cost: 125, complete: true, costType: 'bom' } });
});

test('recalculation preserves selling price, derives cost markup and saves a consistent form', async () => {
  const pricing = usePricing();
  await pricing.handleEdit(product);
  pricing.formRef.value = { validate: async () => true };
  await pricing.recalculateCost();
  expect(pricing.pricingForm).toMatchObject({
    costPrice: 125,
    suggestedPrice: 200,
    profitMargin: 60,
  });
  expect(await pricing.submitPricing()).toBe(true);
  expect(api.createPricing).toHaveBeenCalledWith(
    expect.objectContaining({ costPrice: 125, suggestedPrice: 200, profitMargin: 60 })
  );
});

test('late strategy catalog preserves stored values and blocks saving until all fields can be shown', async () => {
  api.getPricingDetail.mockResolvedValue({
    data: {
      currentPricing: { suggestedPrice: 220, profitMargin: 100 },
      latestBomCost: 100,
      complete: true,
      strategies: [{ fieldId: 7, fieldValue: 10, fieldType: 'amount', isAdditive: 1 }],
    },
  });
  const pricing = usePricing(),
    fields = ref([]),
    selected = ref([]);
  await pricing.handleEdit(product, fields, selected);
  pricing.formRef.value = { validate: async () => true };
  expect(pricing.pricingForm.strategies).toEqual([
    expect.objectContaining({ fieldId: 7, fieldValue: 10 }),
  ]);
  expect(await pricing.submitPricing([])).toBe(false);
  expect(api.createPricing).not.toHaveBeenCalled();
  fields.value = [{ id: 7, fieldType: 'amount', isAdditive: 1 }];
  await nextTick();
  expect(selected.value).toEqual([7]);
  expect(fields.value[0].value).toBe(10);
  expect(await pricing.submitPricing([{ fieldId: 7, fieldValue: 10 }])).toBe(true);
  expect(api.createPricing).toHaveBeenCalledWith(
    expect.objectContaining({ profitMargin: 100, strategies: [{ fieldId: 7, fieldValue: 10 }] })
  );
});

test('failed or incomplete cost recalculation preserves inputs and blocks stale publication until retry', async () => {
  const pricing = usePricing();
  await pricing.handleEdit(product);
  pricing.formRef.value = { validate: async () => true };
  const before = { ...pricing.pricingForm };
  api.calculateBomCost.mockRejectedValueOnce(new Error('合成成本读取失败'));
  await pricing.recalculateCost();
  expect(pricing.pricingForm).toEqual(before);
  expect(await pricing.submitPricing()).toBe(false);
  api.calculateBomCost.mockResolvedValueOnce({
    data: { cost: 60, complete: false, missingMaterials: [{ code: 'MISSING' }] },
  });
  await pricing.recalculateCost();
  expect(pricing.pricingForm).toEqual(before);
  expect(await pricing.submitPricing()).toBe(false);
  expect(ElMessage.error).toHaveBeenCalled();
  expect(api.createPricing).not.toHaveBeenCalled();
  await pricing.recalculateCost();
  expect(await pricing.submitPricing()).toBe(true);
});

test('clearing strategies explicitly after successful echo recalculates the markup without restoring them', async () => {
  api.getPricingDetail.mockResolvedValue({
    data: {
      currentPricing: { suggestedPrice: 220, profitMargin: 100 },
      latestBomCost: 100,
      strategies: [{ fieldId: 7, fieldValue: 10, fieldType: 'amount', isAdditive: 1 }],
    },
  });
  const pricing = usePricing(),
    fields = ref([{ id: 7, fieldType: 'amount', isAdditive: 1 }]),
    selected = ref([]);
  await pricing.handleEdit(product, fields, selected);
  pricing.formRef.value = { validate: async () => true };
  selected.value = [];
  expect(await pricing.submitPricing([])).toBe(true);
  expect(api.createPricing).toHaveBeenCalledWith(
    expect.objectContaining({ profitMargin: 120, strategies: [] })
  );
});

test('the pricing page explains cost markup and keeps it distinct from gross margin', async () => {
  api.getPricingList.mockResolvedValue({
    data: {
      total: 25,
      list: [{ ...product, id: 1, costPrice: 100, suggestedPrice: 200, profitMargin: 100 }],
    },
  });
  const wrapper = mount(ProductPricing, {
    global: {
      plugins: [createPinia()],
      directives: financeDirectives,
      stubs: {
        ...financeStubs,
        SettingsDrawer: true,
        BomPreviewDialog: true,
        BomPriceDialog: true,
        PriceAdjustDialog: true,
        PriceHistoryDialog: true,
        PricingHistoryDialog: true,
      },
    },
  });
  try {
    await flushPromises();
    expect(wrapper.text()).toContain('本页平均成本加成率');
    expect(wrapper.text()).not.toContain('平均毛利率');
    expect(wrapper.findAll('.statistics-row .stat-value').map((item) => item.text())).toEqual([
      '25',
      '1',
      '0',
      '100.0%',
    ]);
    const table = wrapper.findComponent(financeStubs.ElTable);
    table.vm.$emit('row-click', table.props('data')[0], {}, { target: { closest: () => null } });
    await flushPromises();
    await clickButton(wrapper, '调整定价');
    const form = wrapper.get('[data-dialog="产品定价设置"]');
    expect(form.text()).toContain('目标成本加成率 (%)');
    expect(form.text()).toContain('包材等参与成本的策略计入调整后成本');
    expect(form.text()).toContain('重新计算成本会保留售价并更新加成率');
  } finally {
    wrapper.unmount();
  }
});
