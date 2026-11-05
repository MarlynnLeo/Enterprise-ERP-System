import { defineComponent } from 'vue';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import PayablesAging from '@/views/finance/ap/Aging.vue';
import ReceivablesAging from '@/views/finance/ar/Aging.vue';

const mocks = vi.hoisted(() => ({
  payables: vi.fn(),
  receivables: vi.fn(),
  print: vi.fn(),
  chart: vi.fn(),
}));
vi.mock('@/api', () => ({
  financeApi: { getPayablesAging: mocks.payables, getReceivablesAging: mocks.receivables },
}));
vi.mock('@/utils/echartsCore', () => ({
  echarts: { init: () => ({ setOption: mocks.chart, dispose() {}, isDisposed: () => false }) },
}));
vi.mock('@/services/printService', () => ({
  default: { generateByDefaultTemplate: mocks.print, previewDocument: vi.fn() },
}));
vi.mock('@/utils/lazyVendors', () => ({ loadExcelJS: vi.fn() }));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const Table = defineComponent({
  name: 'ElTable',
  props: ['data', 'summaryMethod'],
  template: '<div><slot /></div>',
});
const rows = () => [
  {
    customerName: '甲',
    supplierName: '甲',
    totalAmount: '100.00',
    currentAmount: '50.00',
    within30Days: '10.00',
    within60Days: '15.00',
    within90Days: '20.00',
    over90Days: '5.00',
  },
  {
    customerName: '乙',
    supplierName: '乙',
    totalAmount: '900.00',
    currentAmount: '720.00',
    within30Days: '100.00',
    within60Days: '60.00',
    within90Days: '10.00',
    over90Days: '10.00',
  },
];
let wrapper;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.payables.mockResolvedValue({ data: rows() });
  mocks.receivables.mockResolvedValue({ data: rows() });
  mocks.print.mockResolvedValue('<html />');
});
afterEach(() => wrapper?.unmount());

describe.each([
  ['payables', PayablesAging],
  ['receivables', ReceivablesAging],
])('%s aging calculations', (_kind, Page) => {
  const open = async () => {
    wrapper = shallowMount(Page, {
      global: {
        stubs: {
          ElTable: Table,
          ElTableColumn: { props: ['prop'], template: '<span :data-column="prop" />' },
          PageHeader: { template: '<header><slot name="actions" /></header>' },
          FinanceQueryCard: {
            template: '<div><slot name="basic" /><slot name="advanced" /></div>',
          },
          ElButton: { template: '<button><slot /></button>' },
          ElCard: { template: '<div><slot /></div>' },
          ElFormItem: { template: '<div><slot /></div>' },
          ElDatePicker: true,
          ElSelect: true,
          ElOption: true,
          ElInput: true,
          EmptyState: true,
        },
        directives: { permission() {}, loading() {} },
      },
    });
    await wrapper.vm.generateReport();
    await flushPromises();
    return wrapper.findComponent(Table);
  };

  test('keeps DECIMAL strings numeric in charts, row ratios, and property-based totals', async () => {
    const table = await open();
    expect(table.props('data')[0].within30Days).toBe(10);
    expect(wrapper.vm.calculateOverduePercentage(table.props('data')[0])).toBe('50.00%');
    expect(wrapper.find('[data-column="overduePercentage"]').exists()).toBe(true);
    const columns = [
      { type: 'selection' },
      { property: 'supplierName' },
      { property: 'over90Days' },
      { property: 'overduePercentage' },
      { property: 'within30Days' },
      { property: 'customerType' },
      { property: 'totalAmount' },
    ];
    expect(table.props('summaryMethod')({ columns, data: table.props('data') })).toEqual([
      '总计',
      '',
      '15.00',
      '23.00%',
      '110.00',
      '',
      '1,000.00',
    ]);
    const pie = mocks.chart.mock.calls.find(([option]) => option.series[0].type === 'pie')[0];
    expect(pie.series[0].data.map((item) => item.value)).toEqual([770, 110, 75, 30, 15]);
    await wrapper.vm.printReport();
    expect(mocks.print.mock.calls[0][2]).toMatchObject({
      total_amount: '1,000.00',
      over_90_days: '15.00',
    });
  });

  test('returns a zero weighted ratio for a zero balance and blank sums for an empty report', async () => {
    const table = await open();
    expect(wrapper.vm.calculateOverduePercentage({ totalAmount: '0', over90Days: '0' })).toBe(
      '0.00%'
    );
    expect(
      table.props('summaryMethod')({ columns: [{}, { property: 'over90Days' }], data: [] })
    ).toEqual(['总计', '']);
  });
});
