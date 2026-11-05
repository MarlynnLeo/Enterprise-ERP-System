import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AIAgentAssistant from '@/views/baseData/AIAgentAssistant.vue';
import {
  MUTATION_TOOLS,
  isMutationTool,
  buildMutationDetail,
  createReceiptLogEntry,
  resolveWebAiRoute,
} from '@/utils/aiAgentPresentation';

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { id: 1, realName: '测试用户' },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: [],
    getSessionGeneration: () => 1,
  }),
}));

vi.mock('@/api/aiAgent', () => ({
  default: { chat: vi.fn() },
}));

describe('AIAgentAssistant component resolution', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  test('resolves Link icon and other Element Plus icons without component resolution warnings', () => {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => {
      warnings.push(args.join(' '));
      originalWarn(...args);
    };

    try {
      const wrapper = mount(AIAgentAssistant, {
        global: {
          stubs: {
            ElIcon: { template: '<span class="el-icon"><slot /></span>' },
            ElTooltip: { template: '<div><slot /></div>' },
            ElAvatar: { template: '<div class="el-avatar"><slot /></div>' },
            ElDropdown: { template: '<div><slot /><slot name="dropdown" /></div>' },
            ElDropdownMenu: { template: '<div><slot /></div>' },
            ElDropdownItem: { template: '<div><slot /></div>' },
          },
        },
      });

      expect(wrapper.exists()).toBe(true);
      const linkWarn = warnings.find((w) => w.includes('Failed to resolve component: Link'));
      expect(linkWarn).toBeUndefined();
      const anyResolutionWarn = warnings.find((w) => w.includes('Failed to resolve component'));
      expect(anyResolutionWarn).toBeUndefined();
    } finally {
      console.warn = originalWarn;
    }
  });

  test('aiAgentPresentation unified mutation & receipt helpers cover all 8 write tools', () => {
    expect(MUTATION_TOOLS).toHaveLength(8);
    for (const tool of MUTATION_TOOLS) {
      expect(isMutationTool(tool)).toBe(true);
    }
    expect(isMutationTool('query_sales_orders')).toBe(false);

    const addReceipt = createReceiptLogEntry({
      toolUsed: 'add_bom_material',
      toolArgs: { productKeyword: '105224002', materialKeyword: '3002018010', quantity: 2 },
      toolResult: {
        success: true,
        executed: true,
        type: 'bom_material_added',
        data: {
          product: { code: '105224002', name: '脚踏开关', specs: 'HRF-HD62YB' },
          addedMaterial: { code: '3002018010', name: '标示条', quantity: 2, unit: '个' },
          finalQuantity: 2,
          actionMode: 'added',
        },
      },
      operatorName: '王晓敏',
    });
    expect(addReceipt.isMutation).toBe(true);
    expect(addReceipt.mutationDetail.action).toBe('BOM零部件新增');
    expect(addReceipt.summary).toContain('3002018010');

    const prReceipt = buildMutationDetail({
      toolUsed: 'create_purchase_requisition',
      toolArgs: { materialKeyword: '3001023022', quantity: 50 },
      toolResult: {
        success: true,
        executed: true,
        data: {
          requisitionNumber: 'PR202611040001',
          items: [
            { materialCode: '3001023022', materialName: '踏板嫩黄', quantity: 50, unit: '个' },
          ],
        },
      },
      operatorName: '王晓敏',
    });
    expect(prReceipt.action).toBe('采购申请创建');
    expect(prReceipt.target).toBe('PR202611040001');

    expect(resolveWebAiRoute('/quality/nonconformance')).toBe('/quality/nonconforming');
    expect(resolveWebAiRoute('/equipment/repair')).toBe('/equipment/maintenance');
  });
});
