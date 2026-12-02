jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generatePurchaseRequisitionCode: jest.fn().mockResolvedValue('PR-AUDIT') },
}));
jest.mock('../../src/config/businessRulesConfig', () => ({
  getModuleRules: jest.fn().mockResolvedValue({
    autoCreatePROnIssueShortage: true,
    autoSubmitPROnIssueShortage: false,
  }),
}));

const { CodeGenerators } = require('../../src/utils/codeGenerator');
const {
  getPendingRequisitionQtyByMaterial,
} = require('../../src/services/business/PendingPurchaseCoverageService');
const {
  createRequisitionFromOutboundShortage,
} = require('../../src/services/business/ShortageRequisitionService');

function connection(failure) {
  return {
    beginTransaction: jest.fn().mockResolvedValue(),
    commit: jest.fn().mockResolvedValue(),
    rollback: jest.fn().mockResolvedValue(),
    release: jest.fn().mockResolvedValue(),
    destroy: jest.fn().mockResolvedValue(),
    execute: jest.fn(async (sql) => {
      if (sql.includes('FROM purchase_requisitions') && sql.includes('source_type')) return [[]];
      if (sql.includes('FROM purchase_requisition_items')) throw failure;
      if (sql.includes('FROM materials m') || sql.includes('FROM materials WHERE'))
        return [
          [
            {
              material_id: 7,
              code: 'RAW-7',
              name: '原料',
              specs: '标准',
              unit_id: 1,
            },
          ],
        ];
      return [{ insertId: 91, affectedRows: 1 }];
    }),
  };
}

beforeEach(() => jest.clearAllMocks());

test.each(['ER_LOCK_DEADLOCK', 'ER_TABLEACCESS_DENIED_ERROR', 'PROTOCOL_CONNECTION_LOST'])(
  'preserves a %s coverage-query error instead of declaring no pending purchase',
  async (code) => {
    const error = Object.assign(new Error('在途请购查询不可用'), { code });
    await expect(getPendingRequisitionQtyByMaterial(connection(error), [7])).rejects.toBe(error);
  }
);

test.each(['ER_LOCK_DEADLOCK', 'ER_TABLEACCESS_DENIED_ERROR', 'PROTOCOL_CONNECTION_LOST'])(
  'does not create a second purchase requisition when pending coverage fails with %s',
  async (code) => {
    const error = Object.assign(new Error('在途请购查询不可用'), { code });
    const conn = connection(error);

    await expect(
      createRequisitionFromOutboundShortage(conn, {
        outboundId: 88,
        outboundNo: 'OUT-AUDIT',
        operator: 'audit',
        shortageItems: [
          {
            material_id: 7,
            material_code: 'RAW-7',
            material_name: '原料',
            unit_id: 1,
            unit_name: '个',
            shortage_quantity: 10,
          },
        ],
      })
    ).rejects.toBe(error);

    expect(CodeGenerators.generatePurchaseRequisitionCode).not.toHaveBeenCalled();
    expect(conn.execute.mock.calls.some(([sql]) => /INSERT\s+INTO/i.test(sql))).toBe(false);
  }
);

test('does not issue a query for an empty material selection', async () => {
  const conn = connection(new Error('不应查询'));
  await expect(getPendingRequisitionQtyByMaterial(conn, [])).resolves.toEqual(new Map());
  expect(conn.execute).not.toHaveBeenCalled();
});
