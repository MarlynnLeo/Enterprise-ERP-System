jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
/**
 * materialSmartMatch.test.js
 * 验证 AI 业务中物料多维度加权打分、母件优先判定与多候选物料推荐逻辑
 */

jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
    execute: jest.fn().mockResolvedValue([[{ status: 1, token_version: 1 }]]),
  },
}));

jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn().mockResolvedValue(['basedata:boms:view']),
}));

jest.mock('../../src/services/DataScopeService', () => ({
  attachRequestScope: jest.fn().mockResolvedValue(),
}));

jest.mock('../../src/services/BomExplosionService', () => ({
  explodeBom: jest.fn(),
}));

const { pool } = require('../../src/config/db');
const BomExplosionService = require('../../src/services/BomExplosionService');
const AIAgentService = require('../../src/services/ai/AIAgentService');

describe('AI 业务物料智能匹配与母件消歧机制 (Material Smart Matching)', () => {
  const mockReq = {
    user: { id: 1, username: 'admin' },
    userPermissions: ['basedata:boms:view'],
    history: [],
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('当型号对应多个物料但存在压倒性优势的成品母件时，应当自动决策锁定该成品并成功展开BOM', async () => {
    // 模拟 HRF-HD62YB 命中了 1 个成品（有BOM）和 1 个零件（无BOM）
    pool.query.mockResolvedValueOnce([
      [
        { id: 7783, code: '105224002', name: '脚踏开关', specs: 'HRF-HD62YB', bom_count: 2 },
        { id: 10073, code: '3001007248', name: '双联底座', specs: 'HRF-HD62YB', bom_count: 0 },
      ],
    ]);

    // 模拟 BOM 展开返回踏板子件
    BomExplosionService.explodeBom.mockResolvedValueOnce([
      {
        material_id: 11310,
        material_code: '3001023021',
        material_name: '踏板嫩蓝',
        material_specs: 'HRF-M3 PANTONE 3105U',
        unit_name: '个',
        quantity_per: 1,
      },
      {
        material_id: 11311,
        material_code: '3001023022',
        material_name: '踏板嫩黄',
        material_specs: 'HRF-M3 PANTONE 101U',
        unit_name: '个',
        quantity_per: 1,
      },
    ]);

    const result = await AIAgentService.executeTool(
      'query_product_bom_material',
      { productKeyword: 'HRF-HD62YB', targetMaterialKeyword: '踏板' },
      mockReq
    );

    expect(result.success).toBe(true);
    expect(result.data.product.code).toBe('105224002');
    expect(result.data.product.name).toBe('脚踏开关');

    const pedalNames = result.data.items.map((it) => it.materialName);
    expect(pedalNames).toContain('踏板嫩蓝');
    expect(pedalNames).toContain('踏板嫩黄');
  });

  it('当输入型号对应多个同系列变体且询问特定子件时，若子件一致应当达成共识成功返回', async () => {
    // 模拟 HRF-HD62CC 对应 HRF-HD62CCW 和 HRF-HD62CC XY，踏板均为灰色踏板
    pool.query.mockResolvedValueOnce([
      [
        { id: 7867, code: '105224086', name: '脚踏开关', specs: 'HRF-HD62CCW', bom_count: 2 },
        { id: 7826, code: '105224045', name: '脚踏开关', specs: 'HRF-HD62CC XY', bom_count: 2 },
      ],
    ]);

    // 两个变体的 BOM 展开都返回灰色踏板
    BomExplosionService.explodeBom.mockResolvedValue([
      {
        material_id: 11328,
        material_code: '3001023026',
        material_name: '灰色踏板',
        material_specs: 'HRF-M3',
        unit_name: '个',
        quantity_per: 2,
      },
    ]);

    const result = await AIAgentService.executeTool(
      'query_product_bom_material',
      { productKeyword: 'HRF-HD62CC', targetMaterialKeyword: '踏板' },
      mockReq
    );

    expect(result.success).toBe(true);
    expect(result.isConsensus).toBe(true);
    expect(result.data.product.specs).toBe('HRF-HD62CCW');
    expect(result.data.items[0].materialName).toBe('灰色踏板');
    expect(result.data.items[0].quantity).toBe(2);
  });

  it('当输入宽泛前缀且无特定子件过滤时，应当返回候选清单而非空洞报错', async () => {
    pool.query.mockResolvedValueOnce([
      [
        { id: 7782, code: '105224001', name: '脚踏开关', specs: 'HRF-HD62YB2', bom_count: 2 },
        { id: 7783, code: '105224002', name: '脚踏开关', specs: 'HRF-HD62YB', bom_count: 2 },
      ],
    ]);

    const result = await AIAgentService.executeTool(
      'query_product_bom_material',
      { productKeyword: 'HRF-HD6' },
      mockReq
    );

    expect(result.success).toBe(false);
    expect(result.code).toBe('AMBIGUOUS_MATERIAL');
    expect(result.candidates).toBeDefined();
    expect(result.candidates.length).toBe(2);
    expect(result.message).toContain('匹配到多个高吻合度物料');
    expect(result.message).toContain('105224001');
    expect(result.message).toContain('105224002');
  });
});
