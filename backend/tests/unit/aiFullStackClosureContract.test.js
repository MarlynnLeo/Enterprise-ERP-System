jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
/**
 * aiFullStackClosureContract.test.js
 * @description 全站 AI 覆盖率、三端字典统一、跨端路由闭环与代码去重自动化契约测试
 * 无需人工逐一点击测试，自动校验 Backend + Web Frontend + Mobile 全链路闭环
 */

const fs = require('fs');
const path = require('path');

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  attachRequestScope: jest.fn(),
}));
jest.mock('../../src/services/BomExplosionService', () => ({
  explodeBom: jest.fn(),
}));

const AIAgentService = require('../../src/services/ai/AIAgentService');
const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');

const ROOT_DIR = path.resolve(__dirname, '../../..');

describe('全站 AI 智能中枢三端统一与闭环契约审计 (Full-Stack Closure Contract)', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    PermissionService.getUserPermissions.mockResolvedValue(['*']);
    DataScopeService.attachRequestScope.mockImplementation(async (ctx) => {
      ctx.authzScope = { all: true };
    });
  });

  test('1. 全站 8 大核心业务模块工具覆盖率与元数据完整性契约', () => {
    const tools = AIAgentService.TOOLS;
    const toolNames = Object.keys(tools);

    // 至少包含 24 个标准全站工具
    expect(toolNames.length).toBeGreaterThanOrEqual(24);

    // 验证 8 大核心业务域（基础数据/BOM、生产、设备、库存、采购、销售、品质、财务）均有对应工具覆盖
    const requiredDomainTools = [
      // 基础数据与 BOM
      'query_materials',
      'query_product_bom_material',
      'query_material_where_used',
      'compare_product_boms',
      'clone_material_and_bom',
      'create_material',
      'replace_bom_material',
      'update_bom_material_quantity',
      'add_bom_material',
      'delete_bom_material',
      // 生产管理
      'query_production_tasks',
      'query_production_plans',
      'query_production_reporting',
      // 设备管理
      'query_equipment',
      // 库存管理
      'query_inventory_stock',
      'check_bom_stock_feasibility',
      // 采购管理
      'query_purchase_orders',
      'query_purchase_requisitions',
      'query_purchase_receipts',
      'create_purchase_requisition',
      'delete_purchase_requisition',
      // 销售管理
      'query_sales_orders',
      // 品质检验
      'query_quality_records',
      'query_quality_inspections',
      'query_nonconforming_actions',
      // 财务管理
      'query_finance_overview',
      'query_product_cost_analysis',
      // 全局导航
      'system_navigation',
    ];

    for (const name of requiredDomainTools) {
      expect(tools[name]).toBeDefined();
      expect(typeof tools[name].description).toBe('string');
      expect(tools[name].description.length).toBeGreaterThan(2);
      expect(Array.isArray(tools[name].permissions)).toBe(true);
      expect(typeof tools[name].fields).toBe('object');
      expect(typeof tools[name].execute).toBe('function');
    }
  });

  test('2. 后端 TOOLS、Web 端 aiAgentPresentation 与移动端 aiConstants 工具中文标签 100% 对齐', () => {
    const backendToolNames = Object.keys(AIAgentService.TOOLS);

    const webPresentationPath = path.join(ROOT_DIR, 'frontend/src/utils/aiAgentPresentation.js');
    const mobileConstantsPath = path.join(ROOT_DIR, 'mobile/src/constants/aiConstants.js');

    const webSource = fs.readFileSync(webPresentationPath, 'utf8');
    const mobileSource = fs.readFileSync(mobileConstantsPath, 'utf8');

    for (const toolName of backendToolNames) {
      const keyPattern = new RegExp(`\\b${toolName}\\s*:\\s*['"][^'"]+['"]`);
      expect(webSource).toMatch(keyPattern);
      expect(mobileSource).toMatch(keyPattern);
    }
  });

  test('3. 后端 PAGES 导航表与移动端真实路由表 (mobile/src/router/modules) 100% 闭环无死链', () => {
    const pages = AIAgentService.PAGES;
    const pageKeys = Object.keys(pages);
    expect(pageKeys.length).toBeGreaterThanOrEqual(20);

    // 读取移动端路由模块所有注册的 path
    const routerModulesDir = path.join(ROOT_DIR, 'mobile/src/router/modules');
    const moduleFiles = fs.readdirSync(routerModulesDir).filter((f) => f.endsWith('.js'));
    const allMobilePaths = new Set();

    for (const file of moduleFiles) {
      const content = fs.readFileSync(path.join(routerModulesDir, file), 'utf8');
      const matches = content.matchAll(/path:\s*['"]([^'"]+)['"]/g);
      for (const m of matches) {
        allMobilePaths.add(m[1]);
      }
    }

    // 读取移动端 AI_MOBILE_ROUTE_ALIASES 映射表
    const mobileConstantsSource = fs.readFileSync(
      path.join(ROOT_DIR, 'mobile/src/constants/aiConstants.js'),
      'utf8'
    );
    const aliasMap = {};
    const aliasBlockMatch = mobileConstantsSource.match(
      /AI_MOBILE_ROUTE_ALIASES\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/
    );
    if (aliasBlockMatch) {
      const pairs = aliasBlockMatch[1].matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g);
      for (const p of pairs) {
        aliasMap[p[1]] = p[2];
      }
    }

    for (const [, [routePath, permission]] of Object.entries(pages)) {
      expect(routePath.startsWith('/')).toBe(true);
      expect(typeof permission).toBe('string');
      const resolvedMobilePath = aliasMap[routePath] || routePath;
      expect(allMobilePaths.has(resolvedMobilePath)).toBe(true);
    }
  });

  test('4. 新增的 query_materials 与 query_equipment 工具端到端执行与兜底渲染闭环', async () => {
    // 4.1 测试 query_equipment 执行闭环
    pool.query
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([
        [
          {
            id: 1,
            code: 'EQ-CNC-001',
            name: '五轴加工中心',
            model: 'VMC-850',
            location: '一车间A区',
            status: 'running',
            responsible_person: '张工',
          },
        ],
      ]);

    const eqRes = await AIAgentService.executeTool(
      'query_equipment',
      { keyword: 'CNC' },
      { user: { id: 1 } }
    );
    expect(eqRes.success).toBe(true);
    expect(eqRes.type).toBe('equipment_list');
    expect(eqRes.data.list[0].code).toBe('EQ-CNC-001');

    // 4.2 测试所有工具类别的 renderBusinessResultFallback 均输出结构化 Markdown 报表
    const fallbackSamples = [
      {
        tool: 'query_equipment',
        result: eqRes,
        expectedText: '五轴加工中心',
      },
      {
        tool: 'query_materials',
        result: {
          success: true,
          data: [{ code: '3012001008', name: '微动开关', specs: 'KW11-3Z', unit_name: '个', safety_stock: 100, stock_quantity: 520 }],
        },
        expectedText: '3012001008',
      },
      {
        tool: 'check_bom_stock_feasibility',
        result: {
          success: true,
          data: {
            product: { code: '105224002', name: '脚踏开关', specs: 'HRF-HD62YB' },
            planQuantity: 50,
            maxProducibleSets: 20,
            totalItems: 8,
            shortageCount: 1,
            shortages: [{ materialCode: '3001023021', materialName: '踏板嫩蓝', specs: 'HRF-HD5', quantity: 1, required: 50, available: 20, shortage: 30 }],
          },
        },
        expectedText: '短缺物料缺口明细',
      },
      {
        tool: 'compare_product_boms',
        result: {
          success: true,
          data: {
            productA: { code: '105205043', name: '脚踏开关A', specs: 'HRF-M5' },
            productB: { code: '105205049', name: '脚踏开关B', specs: 'HRF-M5Y' },
            sameCount: 5,
            differenceCount: 1,
            differences: [{ materialCode: '3012001008', materialName: '微动开关', specs: 'KW11', quantityA: 1, quantityB: 2, difference: -1 }],
          },
        },
        expectedText: 'BOM 架构两两深度对比',
      },
      {
        tool: 'query_product_cost_analysis',
        result: {
          success: true,
          data: {
            product: { code: '105224002', name: '脚踏开关', specs: 'HRF-HD62YB' },
            knownMaterialCost: 18.5,
            missingPriceCount: 0,
            complete: true,
            items: [{ materialCode: '3001023021', materialName: '踏板嫩蓝', quantity: 1, unit: '个', unitCost: 3.5, subtotal: 3.5 }],
          },
        },
        expectedText: 'BOM 已维护物料成本核算',
      },
      {
        tool: 'query_material_where_used',
        result: {
          success: true,
          data: {
            material: { code: '3001023026', name: '灰色踏板', specs: 'HRF-HD5' },
            directParents: [{ product_code: '105224086', product_name: '脚踏开关', product_specs: 'HRF-HD62CCW', version: 'V1.0', quantity: 2, unit_name: '个' }],
          },
        },
        expectedText: 'BOM 逆向溯源反查结果',
      },
      {
        tool: 'query_finance_overview',
        result: {
          success: true,
          data: {
            receivables: { data: { list: [{ id: 1 }] } },
            payables: { data: { list: [{ id: 2 }, { id: 3 }] } },
          },
        },
        expectedText: '财务应收应付账款概览',
      },
      {
        tool: 'query_production_plans',
        result: {
          success: true,
          data: {
            list: [{ code: 'PP20261104', productName: '脚踏开关', specs: 'HRF-HD62YB', quantity: 100, status: 'in_progress' }],
          },
        },
        expectedText: 'PP20261104',
      },
    ];

    for (const sample of fallbackSamples) {
      const md = AIAgentService.renderBusinessResultFallback([sample]);
      expect(md).toContain(sample.expectedText);
      expect(md).not.toContain('已成功执行并检索到');
    }
  });

  test('5. Web AI 页面复用共享展示逻辑', () => {
    const drawerVue = fs.readFileSync(
      path.join(ROOT_DIR, 'frontend/src/components/common/GlobalAIAgentDrawer.vue'),
      'utf8'
    );
    const assistantVue = fs.readFileSync(
      path.join(ROOT_DIR, 'frontend/src/views/baseData/AIAgentAssistant.vue'),
      'utf8'
    );
    // Web 端两个 AI 主组件必须复用 @/utils/aiAgentPresentation，不得内联重复定义 const toolLabels = 或 mutationDetail 构建块
    expect(drawerVue).toContain("from '@/utils/aiAgentPresentation'");
    expect(drawerVue).not.toMatch(/const\s+toolLabels\s*=\s*\{/);
    expect(drawerVue).not.toContain("action: 'BOM零部件替换'");
    expect(drawerVue).not.toContain('.floating-copilot-trigger');
    expect(assistantVue).toContain("from '@/utils/aiAgentPresentation'");
    expect(assistantVue).not.toMatch(/const\s+toolLabels\s*=\s*\{/);
    expect(assistantVue).not.toContain("action: 'BOM零部件替换'");

  });

  test('6. Web 展示覆盖八类业务写入收据', async () => {
    // 6.2 验证 Web 端 aiAgentPresentation 包含全部 8 个写操作工具的 MUTATION_TOOLS 定义
    const webPresentationSource = fs.readFileSync(
      path.join(ROOT_DIR, 'frontend/src/utils/aiAgentPresentation.js'),
      'utf8'
    );
    const allMutationTools = [
      'update_bom_material_quantity',
      'delete_purchase_requisition',
      'clone_material_and_bom',
      'create_material',
      'replace_bom_material',
      'delete_bom_material',
      'add_bom_material',
      'create_purchase_requisition',
    ];
    for (const mTool of allMutationTools) {
      expect(webPresentationSource).toContain(`'${mTool}'`);
    }
  });
});
