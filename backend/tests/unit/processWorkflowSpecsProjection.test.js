const mockConnection = {
  query: jest.fn(),
  execute: jest.fn(),
  beginTransaction: jest.fn(async () => {}),
  commit: jest.fn(async () => {}),
  rollback: jest.fn(async () => {}),
  release: jest.fn(),
};

const mockPool = {
  query: jest.fn(),
  execute: jest.fn(),
  getConnection: jest.fn(async () => mockConnection),
};

jest.mock('../../src/config/db', () => ({
  pool: mockPool,
  query: jest.fn(),
  execute: jest.fn(),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const DataScopeService = require('../../src/services/DataScopeService');
const QualityInspection = require('../../src/models/qualityInspection');
const NonconformingProduct = require('../../src/models/nonconformingProduct');
const firstArticleController = require('../../src/controllers/business/quality/firstArticleController');
const processInspectionController = require('../../src/controllers/business/quality/processInspectionController');
const inspectionSourceController = require('../../src/controllers/business/quality/inspectionSourceController');
const reportController = require('../../src/controllers/business/production/reportController');
const reworkTaskController = require('../../src/controllers/business/quality/reworkTaskController');
const scrapRecordController = require('../../src/controllers/business/quality/scrapRecordController');
const replacementOrderController = require('../../src/controllers/business/quality/replacementOrderController');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status: jest.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    setHeader: jest.fn((name, value) => {
      res.headers[name] = value;
    }),
    json: jest.fn((payload) => {
      res.body = payload;
      return res;
    }),
    send: jest.fn((payload) => {
      res.body = payload;
      return res;
    }),
  };
  return res;
}

function createAuthReq(query = {}, params = {}, body = {}) {
  return {
    user: { id: 1, userId: 1, username: 'admin', realName: '管理员', role: 'admin' },
    query,
    params,
    body,
    headers: {},
  };
}

describe('production -> quality -> disposal workflow specs projection', () => {
  beforeEach(() => {
    mockConnection.query.mockReset();
    mockPool.query.mockReset();
    db.query.mockReset();
    mockPool.getConnection.mockResolvedValue(mockConnection);
    jest.spyOn(ScopeGuard, 'applyListScope').mockResolvedValue({ join: '', where: '', params: [] });
    jest.spyOn(ScopeGuard, 'assertAccess').mockResolvedValue(true);
    jest.spyOn(ScopeGuard, 'denyUnlessAccess').mockResolvedValue(true);
    jest.spyOn(ScopeGuard, 'assertAllAccess').mockResolvedValue(true);
    jest
      .spyOn(DataScopeService, 'buildRequestOwnerScopeClause')
      .mockResolvedValue({ join: '', where: '', params: [] });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('QualityInspection.getInspections and getInspectionById resolve item_specs for first_article/process/final with odm guard', async () => {
    mockConnection.query.mockImplementation(async (sql) => {
      if (sql.includes('COUNT(*) as total')) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes('FROM quality_inspections qi')) {
        return [[{ id: 11, inspection_type: 'first_article', item_specs: 'MODEL-FA-100' }], []];
      }
      return [[], []];
    });
    mockPool.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM quality_inspections qi')) {
        return [[{ id: 11, inspection_type: 'first_article', item_specs: 'MODEL-FA-100' }], []];
      }
      return [[], []];
    });

    const listResult = await QualityInspection.getInspections('first_article', { keyword: 'MODEL' }, 1, 20);
    expect(listResult.rows[0].item_specs).toBe('MODEL-FA-100');

    const listDataSql = mockConnection.query.mock.calls
      .map((c) => c[0])
      .find((s) => s.includes('COALESCE(proc_m.specs, task_m.specs)'));
    expect(listDataSql).toBeTruthy();
    expect(listDataSql).toContain("'first_article'");
    expect(listDataSql).toContain("COALESCE(qi.source_type, '') <> 'odm'");

    const detail = await QualityInspection.getInspectionById(11);
    expect(detail.item_specs).toBe('MODEL-FA-100');

    const allDetailSqls = [...mockConnection.query.mock.calls, ...mockPool.query.mock.calls]
      .map((c) => c[0])
      .filter((s) => s.includes('COALESCE(proc_m.specs, task_m.specs)'));
    expect(allDetailSqls.length).toBeGreaterThanOrEqual(2);
    expect(allDetailSqls[allDetailSqls.length - 1]).toContain("COALESCE(qi.source_type, '') <> 'odm'");
  });

  test('firstArticleController list & rules project product_specs and search m.specs', async () => {
    db.query.mockImplementation(async (sql) => {
      if (sql.includes('COUNT(*)')) {
        return { rows: [{ total: 1 }] };
      }
      if (sql.includes('FROM first_article_rules')) {
        return {
          rows: [
            {
              id: 5,
              product_id: 9,
              product_code: 'P-CODE-21',
              product_name: '壳体组件',
              product_specs: 'SPEC-X200',
            },
          ],
        };
      }
      return {
        rows: [
          {
            id: 21,
            inspection_no: 'QI-FA-21',
            product_code: 'P-CODE-21',
            product_name: '壳体组件',
            product_specs: 'SPEC-X200',
          },
        ],
      };
    });

    const listRes = createMockRes();
    await firstArticleController.getFirstArticleInspections(
      createAuthReq({ keyword: 'SPEC-X200', page: '1', pageSize: '10' }),
      listRes
    );
    expect(listRes.statusCode).toBe(200);
    const executedSqls = db.query.mock.calls.map((c) => c[0]);
    expect(executedSqls.some((s) => s.includes('m.specs LIKE ?'))).toBe(true);
    expect(executedSqls.some((s) => s.includes('m.specs as product_specs'))).toBe(true);
    const listRows = listRes.body.data.list || listRes.body.data.items || listRes.body.data;
    expect(listRows[0].productSpecs).toBe('SPEC-X200');

    const rulesRes = createMockRes();
    await firstArticleController.getFirstArticleRules(createAuthReq(), rulesRes);
    expect(rulesRes.statusCode).toBe(200);
    expect(db.query.mock.calls[db.query.mock.calls.length - 1][0]).toContain('m.specs as product_specs');
    expect(rulesRes.body.data[0].productSpecs).toBe('SPEC-X200');
  });

  test('processInspectionController.getProcessInspectionRules projects product_specs', async () => {
    db.query.mockResolvedValueOnce({
      rows: [
        {
          id: 7,
          product_id: 9,
          product_code: 'P-CODE-21',
          product_name: '壳体组件',
          product_specs: 'SPEC-PROC-7',
        },
      ],
    });

    const res = createMockRes();
    await processInspectionController.getProcessInspectionRules(createAuthReq(), res);
    expect(res.statusCode).toBe(200);
    expect(db.query.mock.calls[0][0]).toContain('m.specs as product_specs');
    expect(res.body.data[0].productSpecs).toBe('SPEC-PROC-7');
  });

  test('inspectionSourceController.getProductionSources maps specification and productSpecs', async () => {
    mockPool.query.mockImplementation(async (sql) => {
      if (sql.includes('COUNT(*)')) {
        return [[{ total: 1 }], []];
      }
      return [
        [
          {
            task_id: 31,
            task_no: 'PT-31',
            product_id: 9,
            product_code: 'P-CODE-31',
            product_name: '壳体组件',
            specification: 'SPEC-SRC-31',
            batch_no: 'B-31',
            planned_quantity: 200,
            actual_quantity: 198,
            workshop_name: '一车间',
            status: 'in_progress',
          },
        ],
        [],
      ];
    });

    const res = createMockRes();
    await inspectionSourceController.getProductionSources(
      createAuthReq({ inspectionType: 'process' }),
      res
    );
    expect(res.statusCode).toBe(200);
    const dataSql = mockPool.query.mock.calls.map((c) => c[0]).find((s) => s.includes('m.specs AS specification'));
    expect(dataSql).toBeTruthy();
    const list = res.body.data.list || res.body.data.items || res.body.data;
    expect(list[0].specification).toBe('SPEC-SRC-31');
    expect(list[0].productSpecs).toBe('SPEC-SRC-31');
  });

  test('reportController summary, detail, and byId project m.specs as specification', async () => {
    mockPool.query.mockImplementation(async (sql) => {
      if (sql.includes('COUNT(*)')) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes('GROUP BY')) {
        return [
          [
            {
              task_id: 40,
              task_code: 'PT-40',
              product_name: '支架',
              specification: 'SPEC-RPT-9',
              planned_quantity: 100,
              total_quantity: 100,
              total_qualified: 98,
              total_defective: 2,
              operator_count: 1,
            },
          ],
          [],
        ];
      }
      return [
        [
          {
            id: 41,
            report_no: 'PR-41',
            product_name: '支架',
            specification: 'SPEC-RPT-9',
          },
        ],
        [],
      ];
    });

    const summaryRes = createMockRes();
    await reportController.getReportSummary(createAuthReq(), summaryRes);
    expect(summaryRes.statusCode).toBe(200);
    expect(mockPool.query.mock.calls[0][0]).toContain('m.specs as specification');
    expect(mockPool.query.mock.calls[0][0]).toContain('m.specs');
    expect(summaryRes.body.data[0].specification).toBe('SPEC-RPT-9');

    const detailRes = createMockRes();
    await reportController.getReportDetail(createAuthReq({ page: '1', pageSize: '10' }), detailRes);
    expect(detailRes.statusCode).toBe(200);
    expect(
      mockPool.query.mock.calls.some((c) => c[0].includes('m.specs as specification') && !c[0].includes('GROUP BY'))
    ).toBe(true);
    const detailRows = detailRes.body.data.list || detailRes.body.data.items || detailRes.body.data;
    expect(detailRows[0].specification).toBe('SPEC-RPT-9');

    const byIdRes = createMockRes();
    await reportController.getReportById(createAuthReq({}, { id: '41' }), byIdRes);
    expect(byIdRes.statusCode).toBe(200);
    expect(mockPool.query.mock.calls[mockPool.query.mock.calls.length - 1][0]).toContain('m.specs as specification');
    expect(byIdRes.body.data.specification).toBe('SPEC-RPT-9');
  });

  test('NonconformingProduct getList/getById/getByInspectionId select material_specs', async () => {
    mockPool.query.mockImplementation(async (sql) => {
      if (sql.includes('m.specs AS material_specs')) {
        return [[{ id: 51, ncp_no: 'NCP-51', material_specs: 'SPEC-NCP-51' }], []];
      }
      return [[{ total: 1 }], []];
    });

    const list = await NonconformingProduct.getList({ keyword: 'SPEC-NCP', page: 1, pageSize: 10 });
    const sqls = mockPool.query.mock.calls.map((c) => c[0]);
    expect(sqls.some((s) => s.includes('m.specs LIKE ?'))).toBe(true);
    expect(sqls.some((s) => s.includes('m.specs AS material_specs'))).toBe(true);
    expect(list.items[0].material_specs).toBe('SPEC-NCP-51');

    const byId = await NonconformingProduct.getById(51);
    expect(mockPool.query.mock.calls[mockPool.query.mock.calls.length - 1][0]).toContain('m.specs AS material_specs');
    expect(byId.material_specs).toBe('SPEC-NCP-51');

    const byInsp = await NonconformingProduct.getByInspectionId(11);
    expect(mockPool.query.mock.calls[mockPool.query.mock.calls.length - 1][0]).toContain('m.specs AS material_specs');
    expect(byInsp[0].material_specs).toBe('SPEC-NCP-51');
  });

  test('reworkTaskController, scrapRecordController, and replacementOrderController project materialSpecs', async () => {
    mockPool.query.mockImplementation(async (sql) => {
      if (sql.includes('COUNT(*)')) {
        return [[{ total: 1 }], []];
      }
      if (sql.includes('FROM rework_tasks')) {
        return [[{ id: 61, task_no: 'RW-61', material_specs: 'SPEC-RW-61' }], []];
      }
      if (sql.includes('FROM scrap_records')) {
        return [[{ id: 71, scrap_no: 'SCR-71', material_specs: 'SPEC-SCR-71' }], []];
      }
      if (sql.includes('FROM replacement_orders')) {
        return [[{ id: 81, replacement_no: 'RO-81', material_specs: 'SPEC-RO-81' }], []];
      }
      return [[], []];
    });

    const rwListRes = createMockRes();
    await reworkTaskController.getReworkTasks(createAuthReq({ page: '1', pageSize: '10' }), rwListRes);
    expect(rwListRes.statusCode).toBe(200);
    expect(rwListRes.body.data.data[0].materialSpecs).toBe('SPEC-RW-61');

    const rwDetailRes = createMockRes();
    await reworkTaskController.getReworkTaskById(createAuthReq({}, { id: '61' }), rwDetailRes);
    expect(rwDetailRes.statusCode).toBe(200);
    expect(rwDetailRes.body.data.materialSpecs).toBe('SPEC-RW-61');

    const scrListRes = createMockRes();
    await scrapRecordController.getScrapRecords(createAuthReq({ page: '1', pageSize: '10' }), scrListRes);
    expect(scrListRes.statusCode).toBe(200);
    expect(scrListRes.body.data.data[0].materialSpecs).toBe('SPEC-SCR-71');

    const scrDetailRes = createMockRes();
    await scrapRecordController.getScrapRecordById(createAuthReq({}, { id: '71' }), scrDetailRes);
    expect(scrDetailRes.statusCode).toBe(200);
    expect(scrDetailRes.body.data.materialSpecs).toBe('SPEC-SCR-71');

    const roListRes = createMockRes();
    await replacementOrderController.getReplacementOrders(
      createAuthReq({ page: '1', pageSize: '10' }),
      roListRes
    );
    expect(roListRes.statusCode).toBe(200);
    expect(roListRes.body.data.data[0].materialSpecs).toBe('SPEC-RO-81');

    const roDetailRes = createMockRes();
    await replacementOrderController.getReplacementOrderById(createAuthReq({}, { id: '81' }), roDetailRes);
    expect(roDetailRes.statusCode).toBe(200);
    expect(roDetailRes.body.data.materialSpecs).toBe('SPEC-RO-81');
  });
});
