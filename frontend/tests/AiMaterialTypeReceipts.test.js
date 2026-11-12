import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

const receipt = (materialType) => ({
  success: true,
  executed: true,
  type: 'material_cloned',
  requiresUserAction: true,
  data: {
    newMaterial: {
      code: '300120002',
      name: '合成装配档案',
      specs: 'PART-42 NEW',
      unit: '个',
      ...(materialType ? { materialType } : {}),
    },
    sourceMaterial: {
      code: '300120001',
      name: '参考装配档案',
      specs: 'PART-42',
      unit: '个',
      materialType: 'component',
    },
    bomId: 902,
    version: 'V1.1',
    bomCloned: true,
    status: 'draft',
    approvalStatus: 'unapproved',
    detailsCount: 1,
    items: [
      {
        materialCode: 'STOP-01',
        materialName: '历史关键件',
        quantity: 4,
        baseQuantity: 1,
        unit: '个',
        isCritical: true,
      },
    ],
    bomDependencyReview: {
      message: '历史停用子件 STOP-01 已原样保留，审核前需处理。',
      requiresResolutionBeforeApproval: true,
    },
  },
});

test.each([
  ['component', '零部件'],
  ['semi_finished', '半成品'],
  ['finished_goods', '成品'],
  ['raw_material', '原材料'],
  ['packaging', '包装物'],
])(
  'the real saved BOM component presents a %s according to its type rather than code prefix',
  (type, label) => {
    const wrapper = mount(AiAgentResult, {
      props: { tool: 'clone_material_and_bom', result: receipt(type) },
    });
    expect(wrapper.get('.bom-product-label').text()).toBe(`新增${label}`);
    expect(wrapper.get('.bom-product').text()).toContain(`物料类型：${label}`);
    expect(wrapper.text()).toContain('300120002');
    expect(wrapper.text()).toContain('PART-42 NEW');
    expect(wrapper.text()).toContain('未审核');
    expect(wrapper.get('.bom-dependency-review').text()).toContain('STOP-01');
    expect(wrapper.findAll('tbody tr')).toHaveLength(1);
    expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
    if (type !== 'finished_goods')
      expect(wrapper.get('.bom-product-label').text()).not.toBe('新增成品');
    wrapper.unmount();
  }
);

test('an independent component archive shows its type and the actual absence of a copied BOM', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      tool: 'create_material',
      result: {
        success: true,
        executed: true,
        type: 'material_created',
        data: {
          code: '300130002',
          name: '自制定位件',
          specs: 'PIN-42 NEW',
          unit: '个',
          material_type: 'component',
          status: 1,
          materialSource: '自制',
          bomCloned: false,
          bomAction: '仅创建物料档案，未复制BOM',
        },
      },
    },
  });
  const form = wrapper.get('[aria-label="物料建档结果表单"]');
  const fields = Object.fromEntries(
    form.findAll('dt').map((dt) => [dt.text(), dt.element.nextElementSibling.textContent])
  );
  expect(fields['物料类型']).toBe('零部件');
  expect(fields['BOM处理']).toBe('仅创建物料档案，未复制BOM');
  expect(form.text()).toContain('300130002');
  expect(form.text()).toContain('PIN-42 NEW');
  expect(wrapper.find('.bom-clone').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('BOM 已生成草稿');
  wrapper.unmount();
});

test('a legacy receipt without target type remains a new material even when its reference has a known type', () => {
  const result = receipt();
  result.data.sourceMaterial.materialType = 'finished_goods';
  const wrapper = mount(AiAgentResult, { props: { tool: 'clone_material_and_bom', result } });
  expect(wrapper.get('.bom-product-label').text()).toBe('新物料');
  expect(wrapper.get('.bom-product').text()).not.toContain('物料类型');
  expect(wrapper.get('.bom-dependency-review').text()).toContain('STOP-01');
  wrapper.unmount();
});

test('the supplied type does not make an unexecuted receipt into a saved BOM card', () => {
  const wrapper = mount(AiAgentResult, {
    props: {
      tool: 'clone_material_and_bom',
      result: { ...receipt('component'), executed: false },
    },
  });
  expect(wrapper.find('.bom-clone').exists()).toBe(false);
  wrapper.unmount();
});
