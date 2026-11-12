import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

test('a finished-product clone identifies the new code and preserves its inherited-component review', () => {
  const message =
    '参考BOM含历史停用子件【3012001071 · 防水微动开关】，本次原样保留到待审核草稿。审核前须维护或替换这些子件；其主档停用状态保持原样。';
  const result = {
    success: true,
    executed: true,
    transactionCommitted: true,
    type: 'material_cloned',
    message: '已创建成品编码及BOM草稿',
    data: {
      newMaterial: {
        id: 99,
        code: '105224999',
        name: '脚踏开关',
        specs: 'HRF-HD6P2YBW-RW-0M DH',
        unit: '个',
      },
      sourceMaterial: {
        id: 51,
        code: '105224336',
        name: '脚踏开关',
        specs: 'HRF-HD6P2YBW-RW-0M',
        unit: '个',
      },
      referenceMother: {
        code: '105224336',
        name: '脚踏开关',
        specs: 'HRF-HD6P2YBW-RW-0M',
        autoMatched: true,
      },
      bomId: 100,
      version: 'V1.1',
      status: 'draft',
      approvalStatus: 'unapproved',
      bomCloned: true,
      detailsCount: 53,
      items: [],
      bomDependencyReview: { requiresResolutionBeforeApproval: true, message },
      warnings: [message],
    },
  };
  const wrapper = mount(AiAgentResult, { props: { result, tool: 'clone_material_and_bom' } });
  expect(wrapper.text()).toContain('105224999');
  expect(wrapper.text()).toContain('HRF-HD6P2YBW-RW-0M DH');
  expect(wrapper.get('.bom-dependency-review').text()).toContain('审核前需处理');
  expect(wrapper.get('.bom-dependency-review').text()).toContain(message);
  expect(wrapper.text()).not.toContain('业务操作未完成');
  wrapper.unmount();
});
