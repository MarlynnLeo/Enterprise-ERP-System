import { expect, test, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import { buildMutationDetail } from '@/utils/aiAgentPresentation';

const materialCreationReceipt = () => ({
  success: true, executed: true, type: 'material_created', data: {
    code: '102804067', name: '带灯自复按钮开关', specs: 'T16-371HCPY/D4', unit: '个',
    safetyStock: 0, status: 1, category: '带灯自复按钮开关', productCategory: '成品',
    materialSource: '采购', location: '成品库', inspectionMethod: '免检',
    supplier: '温州金宏电器有限公司', manager: '王国柱',
    referenceMaterial: { code: '102804052', name: '带灯自复按钮开关', specs: 'T16-371HCPY 3.3VDC', unit: '个' },
    codeRule: '分类前缀 102804 + 三位序号，自动分配', bomAction: '创建采购物料档案，无需BOM',
  },
});
const materialFields = group => Object.fromEntries(group.findAll('.ai-query-fields > div').map(item => [
  item.get('dt').text(), item.get('dd').text(),
]));

test('renders inherited material properties with Chinese business labels', () => {
  const wrapper = mount(AiAgentResult, {
    props: { result: { success: true, executed: true, type: 'material_created', data: {
      code: 'PART-NEW', name: '测试上盖', specs: 'PVC-CAP BF01',
      inspectionMethod: '全检', supplier: '测试供应商', productionGroup: '装配组', manager: '测试负责人',
    } } },
  });
  const facts = Object.fromEntries(wrapper.findAll('.ai-material-creation-form .ai-query-fields > div').map((item) => [
    item.get('dt').text(), item.get('dd').text(),
  ]));
  expect(facts).toMatchObject({ 检验方式: '全检', 供应商: '测试供应商', 生产组: '装配组', 负责人: '测试负责人' });
  for (const field of ['inspectionMethod', 'supplier', 'productionGroup', 'manager'])
    expect(wrapper.text()).not.toContain(field);
  wrapper.unmount();
});

test('groups the saved material receipt into complete readonly fields and keeps its actual material handoff', async () => {
  const result = materialCreationReceipt();
  const original = structuredClone(result);
  const wrapper = mount(AiAgentResult, { props: { result, tool: 'create_material', mode: 'workbench', showNavigation: true } });
  const form = wrapper.get('[aria-label="物料建档结果表单"]');
  expect(form.findAll(':scope > fieldset > legend').map(item => item.text())).toEqual([
    '基础资料', '分类与采购', '参考物料（仅供建档参考）', '建档说明',
  ]);
  expect(materialFields(form.get('[data-group="material"]'))).toEqual({
    编码: '102804067', 名称: '带灯自复按钮开关', 规格: 'T16-371HCPY/D4', 单位: '个', 安全库存: '0', 状态: '启用',
  });
  expect(materialFields(form.get('[data-group="settings"]'))).toEqual({
    物料分类: '带灯自复按钮开关', 产品分类: '成品', 物料来源: '采购', 仓库: '成品库',
    检验方式: '免检', 供应商: '温州金宏电器有限公司', 负责人: '王国柱',
  });
  expect(materialFields(form.get('[data-group="referenceMaterial"]'))).toEqual({
    编码: '102804052', 名称: '带灯自复按钮开关', 规格: 'T16-371HCPY 3.3VDC', 单位: '个',
  });
  expect(materialFields(form.get('[data-group="creation"]'))).toEqual({
    编码规则: result.data.codeRule, BOM处理: result.data.bomAction,
  });
  expect(form.findAll('dd')).toHaveLength(19);
  expect(form.find('input, select, textarea').exists()).toBe(false);
  expect(wrapper.find('.ai-result-metrics').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/basedata/materials', query: { keyword: '102804067' } }]]);
  expect(result).toEqual(original);
  wrapper.unmount();
});

test('keeps optional material fields, inspection warnings and backend BOM wording without an empty reference group', () => {
  const result = materialCreationReceipt();
  delete result.data.referenceMaterial;
  Object.assign(result.data, {
    productionGroup: '装配组', managerUsername: 'wanggz', inspectionMethodWarning: '原检验方式已停用，请在物料档案核对',
    remark: '按客户图纸建档', bomAction: '仅创建物料档案，BOM另行处理', leadTime: 0,
  });
  const wrapper = mount(AiAgentResult, { props: { result, tool: 'create_material' } });
  const form = wrapper.get('.ai-material-creation-form');
  expect(form.find('[data-group="referenceMaterial"]').exists()).toBe(false);
  expect(materialFields(form.get('[data-group="settings"]'))).toMatchObject({ 生产组: '装配组', 负责人账号: 'wanggz' });
  expect(materialFields(form.get('[data-group="creation"]'))).toMatchObject({
    检验方式提醒: result.data.inspectionMethodWarning, 备注: '按客户图纸建档', BOM处理: result.data.bomAction,
  });
  expect(form.get('[data-group="additional"] dd').text()).toBe('0');
  expect(wrapper.text()).not.toContain('已创建BOM');
  wrapper.unmount();
});

test('groups a saved legacy material receipt and consumes duplicate camel and snake aliases once', () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'create_material', result: {
    success: true, type: 'material_created', data: {
      material_code: 'LEGACY-1', material_name: '历史物料', specs: 'S/D4', material_specs: 'S/D4',
      unit_name: '个', safety_stock: 0, status: 0, category_name: '按钮', product_category_name: '成品',
      material_source_name: '采购', code_rule: '按原规则', bom_action: '未创建BOM',
      reference_material: { material_code: 'REF-1', material_name: '参考物料', material_specs: 'S', unit_name: '个' },
    },
  } } });
  const form = wrapper.get('.ai-material-creation-form');
  expect(materialFields(form.get('[data-group="material"]'))).toEqual({
    编码: 'LEGACY-1', 名称: '历史物料', 规格: 'S/D4', 单位: '个', 安全库存: '0', 状态: '停用',
  });
  expect(materialFields(form.get('[data-group="settings"]'))).toEqual({ 物料分类: '按钮', 产品分类: '成品', 物料来源: '采购' });
  expect(materialFields(form.get('[data-group="referenceMaterial"]'))).toEqual({ 编码: 'REF-1', 名称: '参考物料', 规格: 'S', 单位: '个' });
  expect(form.findAll('dd').filter(item => item.text() === 'S/D4')).toHaveLength(1);
  expect(form.find('[data-group="additional"]').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  wrapper.unmount();
});

test.each([
  { success: false, message: '保存失败' },
  { executed: false },
  { executed: null },
  { requiresConfirmation: true },
  { confirmationRequired: true },
  { awaitingConfirmation: true },
  { status: 'pending_confirmation' },
  { outcomeUnknown: true },
  { outcome: 'unknown' },
  { transactionCommitted: false },
  { transactionCommitted: null },
  { confirmationToken: 'a'.repeat(64) },
  { expiresAt: '2099-01-01T00:00:00.000Z' },
  { type: 'mutation_preview', executed: false },
  { type: 'operation_recovery', executed: false },
  { isConsensus: true },
  { candidates: [{ code: 'CANDIDATE-1' }] },
  { operationId: '11111111-1111-4111-8111-111111111111', executed: undefined },
])('does not show a saved material form for an unconfirmed or unsuccessful payload: %j', change => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'create_material', result: { ...materialCreationReceipt(), ...change } } });
  expect(wrapper.find('.ai-material-creation-form').exists()).toBe(false);
  wrapper.unmount();
});

test('keeps the shared recovery notice when the material execution outcome is unknown', () => {
  const operationId = '11111111-1111-4111-8111-111111111111';
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'create_material', canOperate: true,
    result: { ...materialCreationReceipt(), operationId },
    operationStates: { [operationId]: { outcome: 'unknown' } },
  } });
  expect(wrapper.find('.ai-material-creation-form').exists()).toBe(false);
  expect(wrapper.text()).toContain('执行结果尚未确认');
  expect(wrapper.text()).toContain(operationId);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('confirm')).toBeUndefined();
  wrapper.unmount();
});

test('live material query presents names, prices and BOM availability without database relation fields', () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_materials', result: {
    success: true, type: 'materials_list', data: { list: [{
      id: 17, code: 'FG-17', name: '成品甲', specs: 'MODEL-A', status: 1,
      categoryId: 2, productCategoryId: 3, unitId: 4, materialSourceId: 5, locationId: 6,
      categoryName: '成品', productCategoryName: '开关', unitName: '个',
      materialSourceName: '自制', locationName: '成品库', stockQuantity: 0,
      price: '***', costPrice: 12.5, hasBom: 1,
    }], total: 1, page: 1, pageSize: 8 } },
  } });
  const headers = wrapper.findAll('thead th').map(cell => cell.text());
  expect(headers.slice(0, 5)).toEqual(['编码', '名称', '规格', '单位', '物料来源']);
  expect(headers).toContain('单价');
  expect(headers).toContain('可用BOM');
  expect(headers).not.toContain('单位编号');
  expect(wrapper.text()).toContain('启用');
  expect(wrapper.text()).toContain('***');
  expect(wrapper.text()).not.toMatch(/price|hasBom|productCategoryName|materialSourceName|单位编号|物料分类编号/);
  wrapper.unmount();
});

test('legacy snake fields map to Chinese labels and keep numeric BOM flags distinct from material status', () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_materials', result: {
    success: true, data: [{ code: 'FG-OLD', unit_name: '个', material_source_name: '自制', status: 0, has_bom: '0', price: 0 }],
  } } });
  const headers = wrapper.findAll('thead th').map(cell => cell.text());
  expect(headers).toEqual(['编码', '单位', '物料来源', '单价', '状态', '可用BOM']);
  expect(wrapper.findAll('tbody td').map(cell => cell.text())).toEqual(['FG-OLD', '个', '自制', '0', '停用', '否']);
  wrapper.unmount();
});

test('a locally paged result distinguishes returned records from the visible table slice', async () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_materials', result: {
    success: true, data: { list: Array.from({ length: 30 }, (_, index) => ({ code: `MAT-${index + 1}` })) },
    pagination: { total: 60, page: 1, pageSize: 30 },
  } } });
  expect(wrapper.findAll('tbody tr')).toHaveLength(25);
  expect(wrapper.text()).toContain('总计 60 条；本次返回 30 条，表格分页展示');
  expect(wrapper.text()).not.toContain('当前展示 30 条');
  await wrapper.get('.ai-table-next').trigger('click');
  expect(wrapper.findAll('tbody tr')).toHaveLength(5);
  expect(wrapper.find('tbody tr').text()).toContain('MAT-26');
  wrapper.unmount();
});

test('a top-level truncated result reports its remaining scope without inventing a total', () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_materials', result: {
    success: true, hasMore: true, data: [{ code: 'MAT-1' }],
  } } });
  expect(wrapper.text()).toContain('当前结果已截取，请在业务页面查看完整明细');
  expect(wrapper.text()).not.toContain('总计');
  wrapper.unmount();
});

test('maps numeric enablement only in material_created receipts', () => {
  for (const [status, expected] of [[0, '停用'], [1, '启用'], ['0', '停用'], ['1', '启用']]) {
    const wrapper = mount(AiAgentResult, { props: {
      result: { success: true, executed: true, type: 'material_created', data: { code: 'PART-1', status } },
    } });
    const statusFact = wrapper.findAll('.ai-material-creation-form .ai-query-fields > div').find((item) => item.get('dt').text() === '状态');
    expect(statusFact.get('dd').text()).toBe(expected);
    wrapper.unmount();
  }
  const wrapper = mount(AiAgentResult, { props: {
    result: { success: true, executed: true, type: 'bom_quantity_updated', data: { status: 1 } },
  } });
  expect(wrapper.get('.ai-result-metrics dd').text()).toBe('1');
});

test.each([
  { hasSubBom: 1, refBomId: 500, expected: '是' },
  { has_sub_bom: '0', ref_bom_id: null, expected: '否' },
])('renders sub-BOM flags and identifiers in the shared result card (%#)', ({ expected, ...data }) => {
  const wrapper = mount(AiAgentResult, { props: {
    result: { success: true, type: 'materials_list', data: [{ code: 'PART-1', ...data }] },
  } });
  expect(wrapper.findAll('th').map((cell) => cell.text())).toEqual(['编码', '引用子BOM', '引用BOM编号']);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['PART-1', expected, expected === '是' ? '500' : '—']);
});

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

const notExecutedResult = () => ({
  type: 'operation_not_executed', code: 'OPERATION_NOT_EXECUTED',
  success: false, executed: false, requiresUserAction: false, transactionCommitted: false,
  operationId: OPERATION_ID, message: '本次保存失败，事务已回滚。',
});

test('shows a strictly terminal failure as not executed with no operation actions or stale unknown advice', () => {
  const wrapper = mount(AiAgentResult, {
    props: { result: { ...notExecutedResult(), data: {
      newMaterial: { code: 'UNSAVED' }, bomCloned: true, bomId: 21,
      items: [{ materialCode: 'M1', quantity: 1 }],
    } }, tool: 'clone_material_and_bom', canOperate: true,
    operationStates: { [OPERATION_ID]: { outcome: 'unknown', busy: true, error: '旧核对状态' } },
    },
  });
  expect(wrapper.get('.ai-result-status').text()).toBe('未执行');
  expect(wrapper.get('[role="status"]').text()).toBe(notExecutedResult().message);
  expect(wrapper.text()).toContain(OPERATION_ID);
  expect(wrapper.text()).toContain('本次操作已确定未执行');
  expect(wrapper.text()).not.toContain('请先核对原操作结果');
  expect(wrapper.text()).not.toContain('旧核对状态');
  expect(wrapper.find('.ai-bom-result').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('confirm')).toBeUndefined();
  expect(wrapper.emitted('recover')).toBeUndefined();
  wrapper.unmount();
});

test('keeps the operation identifier without a recovery button when terminal guarantees are missing', () => {
  const wrapper = mount(AiAgentResult, {
    props: { result: { ...notExecutedResult(), transactionCommitted: true }, canOperate: true },
  });
  expect(wrapper.text()).not.toContain('本次操作已确定未执行');
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.text()).toContain(OPERATION_ID);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('recover')).toBeUndefined();
  wrapper.unmount();
});

test('presents a preview and emits only its identifier for explicit confirmation', async () => {
  const wrapper = mount(AiAgentResult, {
    props: { tool: 'update_bom_material_quantity', result: previewResult(), canOperate: true },
  });
  expect(wrapper.text()).toContain('待确认，尚未执行');
  expect(wrapper.text()).toContain('该变更尚未执行');
  expect(wrapper.text()).toContain('单台用量 2 → 3');
  expect(wrapper.emitted('confirm')).toBeUndefined();
  expect(wrapper.html()).not.toContain(CREDENTIAL);
  await wrapper.get('.ai-operation-confirm').trigger('click');
  expect(wrapper.emitted('confirm')).toEqual([[OPERATION_ID]]);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('recover')).toBeUndefined();
  await wrapper.setProps({ operationStates: { [OPERATION_ID]: { busy: true } } });
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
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
    expect(wrapper.find('.ai-material-creation-form').exists()).toBe(false);
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(false);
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

test('disables confirmation as an open preview expires and keeps the original operation identifier', async () => {
  vi.useFakeTimers();
  const result = previewResult();
  result.expiresAt = new Date(Date.now() + 1000).toISOString();
  const wrapper = mount(AiAgentResult, { props: { result, canOperate: true } });
  try {
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(1001);
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
    expect(wrapper.text()).toContain('预览已过期');
    expect(wrapper.text()).toContain(OPERATION_ID);
    expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
    await wrapper.get('.ai-operation-confirm').trigger('click');
    expect(wrapper.emitted('confirm')).toBeUndefined();
    await wrapper.setProps({ canOperate: false });
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
    expect(wrapper.emitted('recover')).toBeUndefined();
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
  expect(wrapper.findAll('.ai-operation-recover')).toHaveLength(0);
  expect(wrapper.text()).toContain(OPERATION_ID);
  expect(wrapper.text()).toContain('00000000-0000-4000-8000-000000000002');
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
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  await wrapper.setProps({
    canOperate: true,
    result: { ...previewResult(), confirmationToken: 'g'.repeat(64) },
  });
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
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
    expect(wrapper.text()).toContain(OPERATION_ID);
    expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
    expect(wrapper.emitted('recover')).toBeUndefined();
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
  expect(wrapper.text()).toContain(OPERATION_ID);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.emitted('recover')).toBeUndefined();
  wrapper.unmount();
});

const orderRows = () => [
  { id: 2, orderNo: 'SO-2', customerName: '客户甲', items: [{ materialCode: 'M1', quantity: 3 }] },
  { id: 3, orderNo: 'SO-3', customerName: '客户乙', items: [{ materialCode: 'M2', quantity: 7 }] },
];

test('a message with a workbench has one entry and keeps its normalized document actions', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', showWorkbench: true, canOperate: true,
    result: { success: true, requiresUserAction: true, targetRoute: '/sales/orders', data: orderRows() },
  } });
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['在工作台查看 →']);
  expect(wrapper.findAll('th').map((cell) => cell.text())).not.toContain('业务单据');
  expect(wrapper.text()).toContain('SO-2');
  expect(wrapper.text()).toContain('M2');
  await wrapper.get('.ai-workbench-action').trigger('click');
  expect(wrapper.emitted('workbench')).toEqual([[]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  await wrapper.setProps({ showWorkbench: false });
  const buttons = wrapper.findAll('button').filter((button) => button.text().includes('打开单据'));
  await buttons[1].trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/sales/orders', query: { orderId: 3, orderNo: 'SO-3' } }]]);
  wrapper.unmount();
});

test.each([
  ['query_sales_orders', '/sales/orders'],
  ['query_purchase_orders', '/purchase/orders'],
])('workbench editable rows emit their exact action for %s', async (tool, path) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: false, canOperate: true, editableRoutes: [path],
    result: { success: true, data: orderRows() },
  } });
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['编辑明细', '编辑明细']);
  const buttons = wrapper.findAll('.ai-result-row-edit');
  expect(buttons.every((button) => !button.element.disabled)).toBe(true);
  await buttons[1].trigger('click');
  expect(wrapper.emitted('edit')).toEqual([[{ path, query: { orderId: 3, orderNo: 'SO-3' } }]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test('workbench edits remain disabled without permission', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', mode: 'workbench', canOperate: false,
    editableRoutes: ['/sales/orders'], result: { success: true, data: orderRows() },
  } });
  const button = wrapper.get('.ai-result-row-edit');
  expect(button.element.disabled).toBe(true);
  await button.trigger('click');
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each([[[]], [['/purchase/orders']]])('uneditable workbench rows keep one view entry per document (%j)', async (editableRoutes) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', mode: 'workbench', showWorkbench: true,
    canOperate: false, editableRoutes, result: { success: true, data: orderRows() },
  } });
  const buttons = wrapper.findAll('button');
  expect(buttons.map((button) => button.text())).toEqual(['查看单据 →', '查看单据 →']);
  expect(buttons[1].element.disabled).toBe(false);
  await buttons[1].trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/sales/orders', query: { orderId: 3, orderNo: 'SO-3' } }]]);
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('workbench')).toBeUndefined();
  wrapper.unmount();
});

test('message mode never offers editing even for an editable route', () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', editableRoutes: ['/sales/orders'], canOperate: true,
    result: { success: true, data: orderRows() },
  } });
  expect(wrapper.find('.ai-result-row-edit').exists()).toBe(false);
  expect(wrapper.findAll('button').filter((button) => button.text().includes('打开单据'))).toHaveLength(2);
  wrapper.unmount();
});

test('workbench omits the generic footer even when only navigation was returned', () => {
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', showNavigation: false, result: { success: true, type: 'navigation', targetRoute: '/purchase/orders', message: '请在业务页面办理' },
  } });
  expect(wrapper.text()).toContain('请在业务页面办理');
  expect(wrapper.find('button').exists()).toBe(false);
  wrapper.unmount();
});

test('the workbench entry does not replace a real explicit confirmation', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    result: previewResult(), tool: 'update_bom_material_quantity', canOperate: true, showWorkbench: true,
  } });
  expect(wrapper.findAll('button').map((button) => button.text()).sort()).toEqual(['确认提交', '在工作台查看 →'].sort());
  expect(wrapper.text()).toContain(OPERATION_ID);
  await wrapper.get('.ai-operation-confirm').trigger('click');
  expect(wrapper.emitted('confirm')).toEqual([[OPERATION_ID]]);
  expect(wrapper.emitted('recover')).toBeUndefined();
  wrapper.unmount();
});

test('purchase requisition list edits retain each exact document identity and exclude nested material ids', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_purchase_requisitions', mode: 'workbench', showNavigation: false,
    editableRoutes: ['/purchase/requisitions'], canOperate: true,
    result: { success: true, data: [
      { id: 91, requisitionNumber: 'PR-91', items: [{ id: 991, materialCode: 'PART-1', quantity: 3 }] },
      { requisitionId: 92, requisitionNo: 'PR-92', items: [{ id: 992, materialCode: 'PART-2', quantity: 7 }] },
      { requisitionId: '93', requisitionNumber: 'PR-93' },
    ] },
  } });
  const buttons = wrapper.findAll('.ai-result-row-edit');
  expect(buttons).toHaveLength(3);
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['编辑明细', '编辑明细', '编辑明细']);
  for (const button of buttons) await button.trigger('click');
  expect(wrapper.emitted('edit')).toEqual([
    [{ path: '/purchase/requisitions', query: { requisitionId: 91, keyword: 'PR-91' } }],
    [{ path: '/purchase/requisitions', query: { requisitionId: 92, keyword: 'PR-92' } }],
    [{ path: '/purchase/requisitions', query: { requisitionId: '93', keyword: 'PR-93' } }],
  ]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each([
  { id: 0, requisitionNumber: 'PR-0' },
  { id: -1, requisitionNo: 'PR-NEGATIVE' },
  { id: 1.5, requisitionNumber: 'PR-DECIMAL' },
  { id: true, requisitionNumber: 'PR-BOOLEAN' },
  { id: 'bad-id', requisitionNumber: 'PR-INVALID' },
  { id: '1e2', requisitionNo: 'PR-EXPONENT' },
  { id: Number.MAX_SAFE_INTEGER + 1, requisitionNumber: 'PR-UNSAFE' },
  { id: 91, requisitionNumber: ' ' },
  { id: 91, materialCode: 'PART-91', quantity: 5 },
])('purchase requisition row actions require a real document number and positive record id (%j)', (row) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_purchase_requisitions', mode: 'workbench', showNavigation: false,
    editableRoutes: ['/purchase/requisitions'], canOperate: true,
    result: { success: true, data: [row] },
  } });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.findAll('th').map(cell => cell.text())).not.toContain('业务单据');
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test('saved purchase requisition material details do not use their row ids as document ids', () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'create_purchase_requisition', mode: 'workbench', showNavigation: false,
    editableRoutes: ['/purchase/requisitions'], canOperate: true,
    result: { success: true, executed: true, type: 'purchase_requisition_created', data: {
      id: 91, requisitionNumber: 'PR-91', status: 'draft',
      items: [{ id: 991, materialCode: 'PART-1', quantity: 3 }],
    } },
  } });
  expect(wrapper.text()).toContain('PR-91');
  expect(wrapper.text()).toContain('PART-1');
  expect(wrapper.find('button').exists()).toBe(false);
  wrapper.unmount();
});

const orderDocumentCases = [
  ['query_purchase_orders', '/purchase/orders'],
  ['query_sales_orders', '/sales/orders'],
];
const documentCases = [
  ...orderDocumentCases.map(([tool, path]) => [tool, path, 'orderId', 'orderNo', 'ORDER-42']),
  ['query_purchase_requisitions', '/purchase/requisitions', 'requisitionId', 'requisitionNumber', 'PR-42'],
];

test.each(orderDocumentCases)('a live %s document renders material details without treating their ids as orders', async (tool, path) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: false, editableRoutes: [path], canOperate: true,
    result: { success: true, type: 'workbench_document', data: {
      id: 42, orderId: 42, orderNo: 'ORDER-42', status: 'draft',
      items: [
        { id: 7001, orderId: 42, materialId: 21, materialCode: 'M1', quantity: 3, price: 10 },
        { id: 7002, orderId: 42, materialId: 22, materialCode: 'M2', quantity: 5, price: 15 },
      ],
    } },
  } });
  expect(wrapper.text()).toContain('M1');
  expect(wrapper.text()).toContain('M2');
  expect(wrapper.find('button').exists()).toBe(false);
  await wrapper.setProps({ editableRoutes: [] });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each(documentCases)('a copied document number on a %s material row needs an explicit parent id', async (tool, path, idKey, numberKey, number) => {
  const child = { id: 7001, [numberKey]: ` ${number} `, materialCode: 'M1', quantity: 3 };
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: false, editableRoutes: [path], canOperate: true,
    result: { success: true, data: [child] },
  } });
  expect(wrapper.find('button').exists()).toBe(false);
  await wrapper.setProps({ result: { success: true, data: [{ ...child, [idKey]: 42 }] } });
  expect(wrapper.findAll('.ai-result-row-edit')).toHaveLength(1);
  await wrapper.get('.ai-result-row-edit').trigger('click');
  const query = idKey === 'requisitionId'
    ? { requisitionId: 42, keyword: number }
    : { orderId: 42, orderNo: number };
  expect(wrapper.emitted('edit')).toEqual([[{ path, query }]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each(orderDocumentCases)('%s uses explicit order identities and trims both camel and legacy number aliases', async (tool, path) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', editableRoutes: [path], canOperate: true,
    result: { success: true, data: [
      { id: 7001, orderId: 42, orderNo: ' ', orderNumber: ' ORDER-42 ' },
      { order_id: '43', order_number: ' ORDER-43 ' },
    ] },
  } });
  const buttons = wrapper.findAll('.ai-result-row-edit');
  expect(buttons).toHaveLength(2);
  for (const button of buttons) await button.trigger('click');
  expect(wrapper.emitted('edit')).toEqual([
    [{ path, query: { orderId: 42, orderNo: 'ORDER-42' } }],
    [{ path, query: { orderId: '43', orderNo: 'ORDER-43' } }],
  ]);
  wrapper.unmount();
});

test.each(documentCases)('%s refuses malformed explicit document ids without falling back to row ids', (tool, path, idKey, numberKey, number) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: false, editableRoutes: [path], canOperate: true,
    result: { success: true, data: [
      { id: 7001, [idKey]: 'bad-id', [numberKey]: number, materialCode: 'M1', quantity: 3 },
      { id: 42, [idKey]: 0, [numberKey]: number },
      { id: 43, [idKey]: 1.5, [numberKey]: number },
    ] },
  } });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each(orderDocumentCases)('%s requires a real document number and a valid record id', (tool, path) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: false, editableRoutes: [path], canOperate: true,
    result: { success: true, data: [
      { id: 42, orderNo: ' ' },
      { id: 43, customerName: '客户甲' },
      ...[0, -1, 1.5, true, 'bad-id', '1e2', Number.MAX_SAFE_INTEGER + 1].map(id => ({ id, orderNo: 'ORDER-INVALID' })),
    ] },
  } });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.findAll('th').map(cell => cell.text())).not.toContain('业务单据');
  expect(wrapper.emitted('edit')).toBeUndefined();
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

const nestedDocumentRows = () => [{
  id: 42, orderNo: 'ORDER-42', items: [{
    id: 7001, orderNo: 'ORDER-42', materialCode: 'M1', quantity: 3,
    details: [{ id: 8001, orderNo: 'ORDER-42', materialCode: 'SUB1', quantity: 1 }],
  }],
}];

test('nested message results inherit action hiding and leave one top-level workbench entry', () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_purchase_orders', showWorkbench: true, canOperate: true,
    editableRoutes: ['/purchase/orders'], result: { success: true, data: nestedDocumentRows() },
  } });
  expect(wrapper.text()).toContain('SUB1');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['在工作台查看 →']);
  const children = wrapper.findAllComponents(AiAgentResult).filter(child => child.props('depth') > 0);
  expect(children.map(child => child.props('depth')).sort()).toEqual([1, 2]);
  for (const child of children) {
    expect(child.props('showNavigation')).toBe(false);
    expect(child.props('showIdentifierActions')).toBe(false);
    expect(child.props('showWorkbench')).toBe(false);
    expect(child.props('canOperate')).toBe(true);
    expect(child.props('editableRoutes')).toEqual(['/purchase/orders']);
  }
  wrapper.unmount();
});

test('standalone identifier actions stay enabled by default and can be hidden independently of navigation', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', canOperate: true, result: { success: true, data: orderRows() },
  } });
  expect(wrapper.findAll('[aria-label^="复制单号"]')).toHaveLength(2);
  expect(wrapper.findAll('[aria-label^="填入下一问"]')).toHaveLength(2);
  await wrapper.setProps({ showIdentifierActions: false });
  expect(wrapper.find('[aria-label^="复制单号"]').exists()).toBe(false);
  expect(wrapper.find('[aria-label^="填入下一问"]').exists()).toBe(false);
  const buttons = wrapper.findAll('button').filter(button => button.text().includes('打开单据'));
  expect(buttons).toHaveLength(2);
  await buttons[1].trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/sales/orders', query: { orderId: 3, orderNo: 'SO-3' } }]]);
  wrapper.unmount();
});

test('recursive workbench result events preserve exact targets and operation identifiers through every layer', () => {
  const operationStates = { [OPERATION_ID]: { outcome: 'pending' } };
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_purchase_orders', mode: 'workbench', showNavigation: false,
    canOperate: true, editableRoutes: ['/purchase/orders'], operationStates,
    result: { success: true, data: nestedDocumentRows() },
  } });
  const child = wrapper.findAllComponents(AiAgentResult).find(view => view.props('depth') === 2);
  const action = { path: '/purchase/orders', query: { orderId: 42, orderNo: 'ORDER-42' } };
  expect(child.props('canOperate')).toBe(true);
  expect(child.props('editableRoutes')).toEqual(['/purchase/orders']);
  expect(child.props('operationStates')).toEqual(operationStates);
  child.vm.$emit('navigate', action);
  child.vm.$emit('edit', action);
  child.vm.$emit('select-candidate', 'M1');
  child.vm.$emit('confirm', OPERATION_ID);
  child.vm.$emit('recover', OPERATION_ID);
  expect(wrapper.emitted('navigate')).toEqual([[action]]);
  expect(wrapper.emitted('edit')).toEqual([[action]]);
  expect(wrapper.emitted('select-candidate')).toEqual([['M1']]);
  expect(wrapper.emitted('confirm')).toEqual([[OPERATION_ID]]);
  expect(wrapper.emitted('recover')).toEqual([[OPERATION_ID]]);
  expect(wrapper.find('.ai-workbench-action').exists()).toBe(false);
  wrapper.unmount();
});

test('row actions can be hidden for header controls and restored with the exact original document target', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', mode: 'workbench', showNavigation: false, canOperate: true,
    allowRowActions: false, editableRoutes: ['/sales/orders'],
    result: { success: true, data: orderRows() },
  } });
  expect(wrapper.text()).toContain('SO-2');
  expect(wrapper.text()).toContain('M2');
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.findAll('th').map(cell => cell.text())).not.toContain('业务单据');
  await wrapper.setProps({ allowRowActions: true });
  const buttons = wrapper.findAll('.ai-result-row-edit');
  expect(buttons).toHaveLength(2);
  await buttons[1].trigger('click');
  expect(wrapper.emitted('edit')).toEqual([[{ path: '/sales/orders', query: { orderId: 3, orderNo: 'SO-3' } }]]);
  await wrapper.setProps({ allowRowActions: false, editableRoutes: [] });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test('BOM parent rows and their recursive results inherit row-action suppression', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_material_where_used', mode: 'workbench', canOperate: true,
    allowRowActions: false, editableRoutes: ['/basedata/boms'],
    result: { success: true, type: 'where_used', targetRoute: '/basedata/boms', data: {
      directParents: [{ bomId: 51, productCode: 'P1', items: [{ materialCode: 'M1', quantity: 3 }] }],
    } },
  } });
  expect(wrapper.text()).toContain('P1');
  expect(wrapper.text()).toContain('M1');
  expect(wrapper.find('button').exists()).toBe(false);
  const child = wrapper.findAllComponents(AiAgentResult).find(view => view.props('depth') === 1);
  expect(child.props('allowRowActions')).toBe(false);
  await wrapper.setProps({ allowRowActions: true });
  expect(child.props('allowRowActions')).toBe(true);
  expect(wrapper.findAll('.ai-result-row-edit')).toHaveLength(1);
  await wrapper.get('.ai-result-row-edit').trigger('click');
  expect(wrapper.emitted('edit')).toEqual([[{ path: '/basedata/boms', query: { bomId: 51, keyword: 'P1', autoOpen: 'true' } }]]);
  wrapper.unmount();
});

const unsupportedWorkbenchCases = [
  ...['process', 'final'].map(type => ({
    name: `${type} quality query`, tool: 'query_quality_inspections', args: { type },
    result: { success: true, data: [{ id: 91, inspectionNumber: `QC-${type}-91` }] },
    destination: `/quality/${type}`,
  })),
  {
    name: 'production reporting query', tool: 'query_production_reporting',
    args: { taskId: 8, operator: '测试操作工', page: 2, pageSize: 8 },
    result: { success: true, targetRoute: '/production/report', data: {
      items: [{ id: 17, reportNo: 'REPORT-17', taskCode: 'TASK-8', completedQuantity: 12 }],
      total: 21, page: 2, pageSize: 8,
    }, pagination: { page: 2, total: 21, pageSize: 8, totalPages: 3 } },
    destination: { path: '/production/report', query: { taskId: '8', operator: '测试操作工', page: '2', pageSize: '8' } },
  },
  {
    name: 'equipment query', tool: 'query_equipment', args: { keyword: 'EQ-1', status: 'running', page: 1, pageSize: 8 },
    result: { success: true, type: 'equipment_list', data: { list: [{ id: 31, code: 'EQ-1', name: '装配设备' }], total: 1, page: 1, pageSize: 8 } },
    destination: { path: '/equipment/list', query: { keyword: 'EQ-1', status: 'running', page: '1', pageSize: '8' } },
  },
  {
    name: 'equipment maintenance handoff', tool: 'system_navigation', args: { pageName: '设备保养' },
    result: { success: true, type: 'navigation', targetRoute: '/equipment/maintenance', targetName: '设备保养',
      requiresUserAction: true, executed: false,
      message: '尚未执行修改，请在业务页面核对具体单据并提交；状态、审批和审计由业务流程处理' },
    destination: '/equipment/maintenance',
  },
];

test.each(unsupportedWorkbenchCases)('keeps one workbench header handoff for an unsupported $name', async ({ tool, args, result, destination }) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, args, result, showWorkbench: true, canOperate: true,
  } });
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['在工作台查看 →']);
  await wrapper.setProps({ mode: 'workbench' });
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →']);
  expect(wrapper.get('.ai-result-header .ai-workbench-document-action').exists()).toBe(true);
  expect(wrapper.find('.ai-result-actions button').exists()).toBe(false);
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[destination]]);
  await wrapper.setProps({ showNavigation: false });
  expect(wrapper.find('button').exists()).toBe(false);
  wrapper.unmount();
});

test('different unsupported business targets retain one header handoff each', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', result: unsupportedWorkbenchCases.slice(0, 2).map(({ tool, args, result }) => ({ tool, args, result })),
  } });
  expect(wrapper.findAll('.ai-result-panel')).toHaveLength(2);
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →', '查看单据 →']);
  for (const button of wrapper.findAll('.ai-workbench-document-action')) await button.trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([['/quality/process'], ['/quality/final']]);
  wrapper.unmount();
});

test('duplicate fallback paths and queries are shown once while distinct queries remain available', async () => {
  const source = unsupportedWorkbenchCases.find(item => item.tool === 'query_production_reporting');
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', result: [
      { tool: source.tool, args: source.args, result: source.result },
      { tool: source.tool, args: { pageSize: 8, page: 2, operator: '测试操作工', taskId: '8' }, result: source.result },
      { tool: source.tool, args: { ...source.args, taskId: 9 }, result: source.result },
    ],
  } });
  const panels = wrapper.findAll('.ai-result-panel');
  expect(panels[0].findAll('.ai-workbench-document-action')).toHaveLength(1);
  expect(panels[1].find('.ai-workbench-document-action').exists()).toBe(false);
  expect(panels[2].findAll('.ai-workbench-document-action')).toHaveLength(1);
  for (const button of wrapper.findAll('.ai-workbench-document-action')) await button.trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([
    [source.destination],
    [{ path: '/production/report', query: { taskId: '9', operator: '测试操作工', page: '2', pageSize: '8' } }],
  ]);
  wrapper.unmount();
});

test('a workbench handoff does not duplicate existing visible document row actions', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_sales_orders', mode: 'workbench', canOperate: true, showNavigation: true,
    editableRoutes: ['/sales/orders'], result: { success: true, data: orderRows() },
  } });
  expect(wrapper.find('.ai-workbench-document-action').exists()).toBe(false);
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['编辑明细', '编辑明细']);
  await wrapper.setProps({ editableRoutes: [] });
  expect(wrapper.find('.ai-workbench-document-action').exists()).toBe(false);
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →', '查看单据 →']);
  wrapper.unmount();
});

test('BOM navigation stays hidden from the workbench header for rich cards and plain handoffs', () => {
  for (const result of [
    { success: true, type: 'bom', targetRoute: '/basedata/boms', data: { product: { code: 'P1' }, bomId: 51, totalItems: 1, items: [{ materialCode: 'M1', quantity: 1 }] } },
    { success: true, type: 'navigation', targetRoute: '/basedata/boms?keyword=P1#details', message: '请在 BOM 页面核对' },
  ]) {
    const wrapper = mount(AiAgentResult, { props: { mode: 'workbench', showNavigation: true, result } });
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.find('.ai-workbench-document-action').exists()).toBe(false);
    wrapper.unmount();
  }
});

test('failed or invalid-route results do not create a workbench header handoff', () => {
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', showNavigation: true, result: [
      { tool: 'query_equipment', result: { success: false, message: '没有访问权限' } },
      { tool: 'query_quality_inspections', args: { type: 'process' }, result: { success: true, targetRoute: 'https://outside.example', data: [] } },
    ],
  } });
  expect(wrapper.text()).toContain('没有访问权限');
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test('route-string fallback deduplication preserves question marks in query values and query-key order', async () => {
  const routes = [
    '/equipment/list?keyword=EQ?A&status=running',
    '/equipment/list?status=running&keyword=EQ?A',
    '/equipment/list?keyword=EQ?B&status=running',
  ];
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', result: routes.map(targetRoute => ({
      tool: 'system_navigation', result: { success: true, type: 'navigation', targetRoute },
    })),
  } });
  const panels = wrapper.findAll('.ai-result-panel');
  expect(panels[0].findAll('.ai-workbench-document-action')).toHaveLength(1);
  expect(panels[1].find('.ai-workbench-document-action').exists()).toBe(false);
  expect(panels[2].findAll('.ai-workbench-document-action')).toHaveLength(1);
  for (const button of wrapper.findAll('.ai-workbench-document-action')) await button.trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[routes[0]], [routes[2]]]);
  wrapper.unmount();
});

test('an ambiguous material query keeps its existing handoff and candidate selection', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_materials', mode: 'workbench', canOperate: true, result: {
      success: false, targetRoute: '/basedata/materials', message: '存在同名物料，请用编码区分',
      candidates: [{ code: 'MAT-A', name: '物料甲' }, { code: 'MAT-B', name: '物料乙' }],
    },
  } });
  expect(wrapper.text()).toContain('存在同名物料');
  expect(wrapper.findAll('.ai-workbench-document-action')).toHaveLength(1);
  expect(wrapper.findAll('.ai-candidate-select')).toHaveLength(2);
  await wrapper.get('.ai-candidate-select').trigger('click');
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('select-candidate')).toEqual([['MAT-A']]);
  expect(wrapper.emitted('navigate')).toEqual([['/basedata/materials']]);
  wrapper.unmount();
});

test('an unexecuted preview keeps explicit confirmation without a fabricated document handoff', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    mode: 'workbench', showNavigation: true, canOperate: true, tool: 'create_purchase_requisition',
    result: { ...previewResult(), targetRoute: '/purchase/requisitions', data: { requisitionNumber: 'PROPOSED-PR' } },
  } });
  expect(wrapper.find('.ai-workbench-document-action').exists()).toBe(false);
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['确认提交']);
  expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(false);
  await wrapper.get('.ai-operation-confirm').trigger('click');
  expect(wrapper.emitted('confirm')).toEqual([[OPERATION_ID]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test.each([
  {
    name: 'recovery without a completed receipt', tool: 'create_material',
    result: { success: true, type: 'operation_recovery', executed: false, operationId: OPERATION_ID },
  },
  {
    name: 'unknown operation without an execution receipt', tool: 'query_materials',
    result: { success: true, type: 'material_operation', operationId: OPERATION_ID },
    state: { outcome: 'unknown' },
  },
  {
    name: 'failed mutation with candidate rows', tool: 'create_material',
    result: { success: false, executed: false, message: '业务操作未完成', candidates: [{ code: 'MAT-A' }] },
  },
  ...['unknown', 'rejected', 'unavailable'].map(outcome => ({
    name: `${outcome} execution status`, tool: 'create_material',
    result: { success: true, executed: true, type: 'material_created', operationId: OPERATION_ID },
    state: { outcome },
  })),
  {
    name: 'explicitly unexecuted mutation without an operation id', tool: 'create_material',
    result: { success: true, executed: false, type: 'material_created' },
  },
  {
    name: 'recovery payload reporting completion', tool: 'create_material',
    result: { success: true, executed: true, type: 'operation_recovery', operationId: OPERATION_ID },
    state: { outcome: 'completed' },
  },
])('does not add a document handoff for $name', ({ tool, result, state }) => {
  const wrapper = mount(AiAgentResult, { props: {
    tool, mode: 'workbench', showNavigation: true, canOperate: true,
    operationStates: state ? { [OPERATION_ID]: state } : {},
    result: { ...result, targetRoute: '/basedata/materials', data: { code: 'UNVERIFIED-CODE' } },
  } });
  expect(wrapper.find('.ai-workbench-document-action').exists()).toBe(false);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  wrapper.unmount();
});

test('a completed material receipt retains its actual material handoff', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'create_material', mode: 'workbench', showNavigation: true,
    operationStates: { [OPERATION_ID]: { outcome: 'completed' } },
    result: { success: true, executed: true, type: 'material_created', operationId: OPERATION_ID,
      targetRoute: '/basedata/materials', data: { code: 'REAL-CODE' } },
  } });
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →']);
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/basedata/materials', query: { keyword: 'REAL-CODE' } }]]);
  wrapper.unmount();
});

test('a completed material-only clone keeps its material handoff without a BOM link', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'clone_material_and_bom', mode: 'workbench', showNavigation: true,
    result: { success: true, executed: true, type: 'material_cloned', operationId: OPERATION_ID,
      targetRoute: '/basedata/boms', data: {
        newMaterial: { code: 'REAL-CODE', name: '真实新物料' }, sourceMaterial: { code: 'SOURCE-CODE' },
        bomCloned: false, detailsCount: 0, items: [],
      } },
  } });
  expect(wrapper.text()).toContain('未克隆');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →']);
  expect(wrapper.find('.ai-bom-navigation-action').exists()).toBe(false);
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/basedata/materials', query: { keyword: 'REAL-CODE' } }]]);
  wrapper.unmount();
});

test('a successful legacy material-only clone keeps readonly viewing when execution metadata was not stored', async () => {
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'clone_material_and_bom', mode: 'workbench', showNavigation: true,
    result: { success: true, type: 'material_cloned', targetRoute: '/basedata/boms', data: {
      newMaterial: { code: 'LEGACY-CODE', name: '历史已保存物料' }, sourceMaterial: { code: 'SOURCE-CODE' },
      bomCloned: false, detailsCount: 0, items: [],
    } },
  } });
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →']);
  expect(wrapper.find('.ai-bom-navigation-action').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  await wrapper.get('.ai-workbench-document-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{ path: '/basedata/materials', query: { keyword: 'LEGACY-CODE' } }]]);
  expect(wrapper.emitted('confirm')).toBeUndefined();
  wrapper.unmount();
});

test('hides opaque edit revisions in facts, rows and nested results while retaining document navigation', async () => {
  const revisions = ['a', 'b', 'c', 'd', 'e', 'f'].map(letter => letter.repeat(64));
  const wrapper = mount(AiAgentResult, { props: {
    tool: 'query_purchase_orders', mode: 'workbench', showNavigation: true,
    result: { success: true, data: {
      total: 1, workbenchRevision: revisions[0], workbench_revision: revisions[1],
      summary: { workbenchRevision: revisions[2], workbench_revision: revisions[3] },
      items: [{
        id: 503, orderNo: 'PO-20261106-001', supplierName: '测试供应商',
        workbenchRevision: revisions[4], workbench_revision: revisions[5],
        items: [{ materialCode: 'M-901', quantity: 2,
          workbenchRevision: revisions[0], workbench_revision: revisions[1] }],
      }],
    } },
  } });
  expect(wrapper.text()).toContain('PO-20261106-001');
  expect(wrapper.text()).toContain('M-901');
  for (const revision of revisions) expect(wrapper.text()).not.toContain(revision);
  expect(wrapper.text()).not.toContain('workbenchRevision');
  expect(wrapper.text()).not.toContain('workbench_revision');
  expect(wrapper.findAll('button').map(button => button.text())).toEqual(['查看单据 →']);
  await wrapper.get('button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{
    path: '/purchase/orders', query: { orderId: 503, orderNo: 'PO-20261106-001' },
  }]]);
  wrapper.unmount();
});
