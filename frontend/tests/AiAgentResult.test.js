import { expect, test, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import { buildMutationDetail } from '@/utils/aiAgentPresentation';

test('renders the current BOM comparison contract without inventing missing values', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        type: 'bom_comparison',
        data: {
          productA: { code: 'A', name: '产品甲' },
          productB: { code: 'B', name: '产品乙' },
          sameCount: 2,
          differenceCount: 1,
          differences: [
            { materialCode: 'M1', materialName: '部件', quantityA: 3, quantityB: 1, difference: 2 },
          ],
        },
      },
    },
  });
  expect(wrapper.text()).toContain('产品甲');
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['M1', '部件', '3', '1', '2']);
  expect(wrapper.text()).not.toContain('undefined');
});

test('preserves zero availability and indicates unknown material prices', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        type: 'product_cost_analysis',
        data: {
          knownMaterialCost: 0,
          missingPriceCount: 1,
          complete: false,
          items: [{ materialCode: 'M1', unitCost: null, subtotal: null }],
        },
        note: '缺价不填猜测值',
      },
    },
  });
  expect(wrapper.findAll('dd').map((cell) => cell.text())).toEqual(['0', '1', '否']);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['M1', '—', '—']);
  expect(wrapper.text()).toContain('缺价不填猜测值');
});

test('renders mixed query and failure results as separate panels', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: [
        {
          tool: 'query_inventory_stock',
          result: {
            success: true,
            data: [{ materialName: '零件', quantity: 0 }],
            pagination: { total: 200 },
            note: '仅展示第一页',
          },
        },
        { tool: 'query_sales_orders', result: { success: false, message: '没有访问权限' } },
      ],
    },
  });
  expect(wrapper.findAll('section')).toHaveLength(2);
  expect(wrapper.text()).toContain('总计 200 条；当前展示 1 条');
  expect(wrapper.get('[role="status"]').text()).toBe('没有访问权限');
});

test('business actions require navigation and never claim they already ran', async () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        type: 'navigation',
        targetRoute: '/basedata/boms',
        targetName: 'BOM管理',
        executed: false,
        requiresUserAction: true,
        message: '尚未执行修改',
      },
    },
  });
  expect(wrapper.text()).toContain('尚未执行修改');
  await wrapper.get('button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([['/basedata/boms']]);
});

test('renders remote content as text and refuses external navigation', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        targetRoute: 'https://outside.example',
        data: [{ name: '<img src=x onerror=alert(1)>' }],
      },
    },
  });
  expect(wrapper.find('img').exists()).toBe(false);
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.text()).toContain('<img src=x onerror=alert(1)>');
});

test('renders canonical clone fields, its draft state, and both adjustments and BOM details', async () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        executed: true,
        requiresUserAction: true,
        type: 'material_cloned',
        targetRoute: '/basedata/boms',
        targetName: 'BOM管理',
        data: {
          newMaterial: { code: 'NEW', name: '新产品', specs: 'S2' },
          sourceMaterial: { code: 'SOURCE', name: '母件' },
          bomId: 21,
          status: 'draft',
          approvalStatus: 'unapproved',
          clonedDetailsCount: 1,
          adjustments: [{ materialCode: 'M1', oldQty: 2, newQty: 0 }],
          items: [{ materialCode: 'M1', materialName: '子件', quantity: 0, unit: '件' }],
        },
      },
    },
  });
  expect(wrapper.text()).toContain('新产品');
  expect(wrapper.text()).toContain('母件');
  expect(wrapper.text()).toContain('已保存，待审核');
  expect(wrapper.text()).not.toContain('已审核生效');
  expect(wrapper.findAll('table')).toHaveLength(2);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toContain('0');
  await wrapper.get('.ai-result-actions button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([
    [
      {
        path: '/basedata/boms',
        query: { bomId: 21, keyword: 'NEW', autoOpen: 'true' },
      },
    ],
  ]);
});

test('renders both finance pages without requiring a fictional overall summary', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        type: 'finance_overview',
        data: {
          receivables: {
            success: true,
            data: [{ invoiceNumber: 'AR-1', remainingAmount: 5 }],
            pagination: { total: 14 },
          },
          payables: {
            success: true,
            data: [{ invoiceNumber: 'AP-1', remainingAmount: 7 }],
            pagination: { total: 20 },
          },
        },
      },
    },
  });
  expect(wrapper.findAll('section')).toHaveLength(2);
  expect(wrapper.text()).toContain('AR-1');
  expect(wrapper.text()).toContain('AP-1');
  expect(wrapper.text()).toContain('总计 14 条');
  expect(wrapper.text()).toContain('总计 20 条');
});

test('retains order material details and opens each returned order by its own identity', async () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      tool: 'query_sales_orders',
      result: {
        success: true,
        data: [
          {
            id: 2,
            orderNo: 'SO-2',
            customerName: '客户甲',
            items: [{ materialCode: 'M1', quantity: 3 }],
          },
          {
            id: 3,
            orderNo: 'SO-3',
            customerName: '客户乙',
            items: [{ materialCode: 'M2', quantity: 7 }],
          },
        ],
      },
    },
  });
  expect(wrapper.findAll('details')).toHaveLength(2);
  expect(wrapper.text()).toContain('M1');
  expect(wrapper.text()).toContain('M2');
  const buttons = wrapper.findAll('button').filter((button) => button.text().includes('打开单据'));
  await buttons[1].trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([
    [
      {
        path: '/sales/orders',
        query: { orderId: 3, orderNo: 'SO-3' },
      },
    ],
  ]);
});

test('preserves route query and hash and rejects an explicit invalid route even for a known tool', async () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: {
        success: true,
        type: 'navigation',
        targetRoute: '/quality/nonconformance?keyword=A#detail',
      },
    },
  });
  await wrapper.get('button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([['/quality/nonconforming?keyword=A#detail']]);
  await wrapper.setProps({
    tool: 'query_inventory_stock',
    result: {
      success: true,
      targetRoute: '//outside.example',
      data: [],
    },
  });
  expect(wrapper.find('button').exists()).toBe(false);
});

const OPERATION_ID = '00000000-0000-4000-8000-000000000001';
const CREDENTIAL = 'a'.repeat(64);
const previewResult = () => ({
  success: true,
  type: 'mutation_preview',
  executed: false,
  requiresUserAction: true,
  operationId: OPERATION_ID,
  confirmationToken: CREDENTIAL,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
  message: '待确认：单台用量 2 → 3',
  data: { product: { code: 'P1' }, material: { code: 'M1' }, oldQuantity: 2, newQuantity: 3 },
});

test('presents a preview and emits only its identifier for explicit confirmation and recovery', async () => {
  const wrapper = mount(AiAgentResult, {
    props: { tool: 'update_bom_material_quantity', result: previewResult(), canOperate: true },
  });
  expect(wrapper.text()).toContain('待确认，尚未执行');
  expect(wrapper.text()).toContain('该变更尚未执行');
  expect(wrapper.text()).toContain('单台用量 2 → 3');
  expect(wrapper.emitted('confirm')).toBeUndefined();
  expect(wrapper.html()).not.toContain(CREDENTIAL);
  await wrapper.get('.ai-operation-confirm').trigger('click');
  await wrapper.get('.ai-operation-recover').trigger('click');
  expect(wrapper.emitted('confirm')).toEqual([[OPERATION_ID]]);
  expect(wrapper.emitted('recover')).toEqual([[OPERATION_ID]]);
  await wrapper.setProps({ operationStates: { [OPERATION_ID]: { busy: true } } });
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(true);
  wrapper.unmount();
});

test('shows material creation defaults and reference fields without treating the preview code as an existing record', async () => {
  const result = {
    ...previewResult(),
    message: '请核对 KTC-50 BF01 的物料建档预览，确认后生成编码并保存。',
    targetName: '物料管理',
    data: {
      code: '105205 + 三位顺序号（确认后生成）',
      name: '脚踏开关', specs: 'KTC-50 BF01', unit: '只', safetyStock: 0, status: 'active',
      category: '脚踏开关', productCategory: '成品', materialSource: '自产', location: '成品仓',
      referenceMaterial: { code: '105205049', name: '脚踏开关', specs: 'KTC-50 BF00', unit: '只' },
      codeRule: '按分类前缀 105205 加三位顺序号生成编码，确认后分配。',
      bomAction: '本次仅建物料档案，BOM后续维护。',
    },
  };
  const wrapper = mount(AiAgentResult, {
    props: { tool: 'create_material', result, canOperate: true },
  });
  try {
    const facts = Object.fromEntries(wrapper.findAll('.ai-result-metrics > div').map((item) => [
      item.get('dt').text(), item.get('dd').text(),
    ]));
    expect(facts).toMatchObject({
      规格: 'KTC-50 BF01', 单位: '只', 安全库存: '0', 状态: '启用',
      物料分类: '脚踏开关', 产品分类: '成品', 物料来源: '自产', 仓库: '成品仓',
      编码规则: result.data.codeRule, BOM处理: result.data.bomAction,
      '参考物料（仅供建档参考） · 编码': '105205049',
      '参考物料（仅供建档参考） · 规格': 'KTC-50 BF00',
      '参考物料（仅供建档参考） · 单位': '只',
    });
    expect(wrapper.get('.ai-result-status').text()).toBe('待确认，尚未执行');
    expect(wrapper.text()).not.toContain('物料建档结果');
    expect(buildMutationDetail({ toolUsed: 'create_material', toolResult: result })).toBeNull();
    expect(wrapper.emitted('confirm')).toBeUndefined();
    expect(wrapper.html()).not.toContain(CREDENTIAL);
    await wrapper.get('.ai-result-actions button').trigger('click');
    expect(wrapper.emitted('navigate')).toEqual([['/basedata/materials']]);

    await wrapper.setProps({ result: {
      success: true, executed: true, type: 'material_created', data: { code: '105205050', specs: 'KTC-50 BF01' },
    } });
    expect(wrapper.get('.ai-result-status').text()).toBe('已完成');
    await wrapper.get('.ai-result-actions button').trigger('click');
    expect(wrapper.emitted('navigate').at(-1)).toEqual([
      { path: '/basedata/materials', query: { keyword: '105205050' } },
    ]);
  } finally {
    wrapper.unmount();
  }
});

test('hides credential metadata in nested facts, tables and detail arrays', () => {
  const result = previewResult();
  result.data = {
    material: { code: 'M1', confirmationToken: 'nested-secret' },
    items: [
      {
        quantity: 3,
        confirmationToken: 'row-secret',
        details: [{ name: '零件', confirmationToken: 'detail-secret' }],
      },
    ],
    confirmationToken: ['array-secret'],
  };
  const wrapper = mount(AiAgentResult, { props: { result } });
  for (const secret of [
    CREDENTIAL,
    'nested-secret',
    'row-secret',
    'detail-secret',
    'array-secret',
    'confirmationToken',
  ]) {
    expect(wrapper.html()).not.toContain(secret);
  }
  expect(wrapper.text()).toContain('零件');
  wrapper.unmount();
});

test('disables confirmation as an open preview expires while keeping original-result recovery available', async () => {
  vi.useFakeTimers();
  const result = previewResult();
  result.expiresAt = new Date(Date.now() + 1000).toISOString();
  const wrapper = mount(AiAgentResult, { props: { result, canOperate: true } });
  try {
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(1001);
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
    expect(wrapper.text()).toContain('预览已过期');
    expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(false);
    await wrapper.get('.ai-operation-confirm').trigger('click');
    expect(wrapper.emitted('confirm')).toBeUndefined();
    await wrapper.setProps({ canOperate: false });
    expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(true);
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});

test('shows completed receipts without a confirmation button and uncertain restored results without a success claim', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: [
        {
          tool: 'create_material',
          result: {
            success: true,
            executed: true,
            operationId: OPERATION_ID,
            data: { code: 'M1' },
          },
        },
        {
          result: {
            type: 'operation_recovery',
            operationId: '00000000-0000-4000-8000-000000000002',
            message: '结果尚待核对',
          },
        },
      ],
    },
  });
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.findAll('.ai-operation-recover')).toHaveLength(2);
  expect(wrapper.text()).toContain('结果待核实');
  expect(wrapper.text()).toContain('结果尚待核对');
  wrapper.unmount();
});

test('shows localized reference version changes and replacement child removal counts before confirmation', () => {
  const result = previewResult();
  result.data = {
    removedCount: 2,
    referenceChanges: [
      {
        detailId: 1,
        materialId: 11,
        materialCode: 'SUB1',
        materialName: '子件一',
        previousBomId: 11,
        nextBomId: 21,
        nextVersion: 'V2',
        description: '子件 SUB1 将从BOM #11切换到BOM #21（V2）',
      },
      {
        detailId: 2,
        materialId: 12,
        materialCode: 'SUB2',
        materialName: '子件二',
        previousBomId: 12,
        nextBomId: 22,
        nextVersion: 'V3',
      },
    ],
  };
  const wrapper = mount(AiAgentResult, { props: { tool: 'replace_bom_material', result } });
  expect(wrapper.text()).toContain('子BOM引用变更');
  expect(wrapper.findAll('th').map((item) => item.text())).toEqual([
    'BOM明细编号',
    '物料编码',
    '物料名称',
    '原引用BOM编号',
    '新引用BOM编号',
    '新引用版本',
    '变更说明',
  ]);
  expect(wrapper.text()).toContain('子件 SUB1 将从BOM #11切换到BOM #21（V2）');
  const secondRow = wrapper.findAll('tbody tr')[1];
  expect(secondRow.findAll('td').map((item) => item.text())).toEqual([
    '2',
    'SUB2',
    '子件二',
    '12',
    '22',
    'V3',
    '—',
  ]);
  const count = wrapper
    .findAll('.ai-result-metrics > div')
    .find((item) => item.find('dt').text() === '移除子级明细数');
  expect(count.find('dd').text()).toBe('2');
  expect(wrapper.emitted('confirm')).toBeUndefined();
  expect(wrapper.html()).not.toContain(CREDENTIAL);
  wrapper.unmount();
});

test('labels the complete removed subtree count without describing it as only child rows', () => {
  const result = previewResult();
  result.data = { removedMaterial: { code: 'M1', name: '子树根节点', removedCount: 4 } };
  const wrapper = mount(AiAgentResult, { props: { tool: 'delete_bom_material', result } });
  expect(wrapper.text()).toContain('移除物料 · 移除明细数（含本行及子级）');
  expect(wrapper.findAll('dt').map((item) => item.text())).not.toContain('移除子级明细数');
  expect(wrapper.findAll('dd').map((item) => item.text())).toContain('4');
  wrapper.unmount();
});

test('disables operations by default and refuses malformed identifiers and confirmation credentials', async () => {
  const wrapper = mount(AiAgentResult, { props: { result: previewResult() } });
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(true);
  await wrapper.setProps({
    canOperate: true,
    result: { ...previewResult(), confirmationToken: 'g'.repeat(64) },
  });
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(false);
  await wrapper.setProps({ result: { ...previewResult(), operationId: 'unresolved' } });
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('confirm')).toBeUndefined();
  wrapper.unmount();
});

test('does not invite a new operation when an old preview expires with its execution outcome unknown', async () => {
  vi.useFakeTimers();
  const result = previewResult();
  result.expiresAt = new Date(Date.now() + 1000).toISOString();
  const wrapper = mount(AiAgentResult, {
    props: {
      result,
      canOperate: true,
      operationStates: { [OPERATION_ID]: { outcome: 'unknown' } },
    },
  });
  try {
    await vi.advanceTimersByTimeAsync(1001);
    expect(wrapper.text()).toContain('执行结果待核实');
    expect(wrapper.text()).toContain('请先核对原操作结果');
    expect(wrapper.text()).not.toContain('预览已过期，请重新生成');
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
    expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(false);
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});

test('keeps an invalidated preview read-only even while its original credential has not expired', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      result: previewResult(),
      canOperate: true,
      operationStates: {
        [OPERATION_ID]: {
          outcome: 'rejected',
          errorCode: 'OPERATION_TARGET_CHANGED',
          error: '业务数据已发生变化，请重新核对',
        },
      },
    },
  });
  expect(wrapper.text()).toContain('未执行，预览已失效');
  expect(wrapper.text()).toContain('业务数据已发生变化');
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.get('.ai-operation-recover').element.disabled).toBe(false);
  wrapper.unmount();
});
