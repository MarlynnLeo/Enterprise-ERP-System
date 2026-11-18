/* global describe, test, expect, jest, beforeEach */
'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-shard4-1234567890';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || 'test-jwt-refresh-secret-shard4-1234567890';

jest.mock('../../src/config/db', () => ({
  pool: {
    getConnection: jest.fn(),
    query: jest.fn(),
    execute: jest.fn(),
  },
  getConnection: jest.fn(),
  query: jest.fn(),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('../../src/services/cache/CacheManager', () => ({
  get: jest.fn(async () => null),
  set: jest.fn(async () => undefined),
  del: jest.fn(async () => undefined),
  delPattern: jest.fn(async () => undefined),
}));

const db = require('../../src/config/db');
const InventoryService = require('../../src/services/InventoryService');
const QualityIntegrationService = require('../../src/services/business/QualityIntegrationService');
const InventoryYearEndService = require('../../src/services/business/InventoryYearEndService');
const InventoryConsistencyService = require('../../src/services/business/InventoryConsistencyService');
const ProductionQualityHoldService = require('../../src/services/business/ProductionQualityHoldService');
const ProductionReportQuantityService = require('../../src/services/business/ProductionReportQuantityService');
const ProductProcessExecutionService = require('../../src/services/business/ProductProcessExecutionService');
const NonconformingProduct = require('../../src/models/nonconformingProduct');
const concessionMethods = require('../../src/services/business/nonconformingProduct/concessionMethods');
const PurchaseReceiptReleaseService = require('../../src/services/business/PurchaseReceiptReleaseService');
const scrapController = require('../../src/controllers/business/quality/scrapRecordController');
const { EightDNcpLinkService } = require('../../src/services/business/EightDNcpLinkService');
const WorkStationService = require('../../src/services/business/WorkStationService');
const QualityInspection = require('../../src/models/qualityInspection');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const planController = require('../../src/controllers/business/production/planController');
const TraceabilityCore = require('../../src/models/traceability/Core');
const TaskRepository = require('../../src/repositories/TaskRepository');

describe('Shard 4 Security & Business Integrity Audit Repairs', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    db.pool.execute.mockResolvedValue([[{ id: 1, real_name: '管理员', username: 'admin' }]]);
    db.pool.query.mockResolvedValue([[]]);
  });

  test('Item 1: batchTraceabilityRoutes removes all 5 legacy unguarded stock write endpoints while keeping read routes', () => {
    const router = require('../../src/routes/business/traceability/batchTraceabilityRoutes');
    const registeredPaths = router.stack
      .filter((layer) => layer.route)
      .map((layer) => layer.route.path);

    const removedPaths = [
      '/outbound/production',
      '/outbound/sales',
      '/inbound/purchase',
      '/inbound/production',
      '/batch/reserve',
    ];
    for (const forbidden of removedPaths) {
      expect(registeredPaths).not.toContain(forbidden);
    }
    expect(registeredPaths).toContain('/unified');
    expect(registeredPaths).toContain('/chain');
    expect(registeredPaths).toContain('/export/report');
  });

  test('Item 2a: QualityIntegrationService.handleScrapInventory skips stock deduction for unwarehoused IQC/WIP/FQC defects and passes batch/SoD for warehoused defective stock', async () => {
    jest.spyOn(InventoryService, 'getMaterialLocation').mockResolvedValue(10);
    const updateStock = jest
      .spyOn(InventoryService, 'updateStock')
      .mockResolvedValue({ success: true });

    // Case 1: WIP process inspection defect (never warehoused) -> must NOT deduct stock
    const wipConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM materials')) return [[{ id: 5, location_id: 10, unit_id: 1 }]];
        if (sql.includes('FROM nonconforming_products')) {
          return [
            [
              {
                id: 88,
                inspection_id: 77,
                batch_no: 'WIP-B1',
                inspection_type: 'process',
              },
            ],
          ];
        }
        if (sql.includes('FROM inventory_inbound')) return [[]];
        return [[]];
      }),
    };
    const wipRes = await QualityIntegrationService.handleScrapInventory(
      { id: 1, scrap_no: 'SCR-WIP', ncp_id: 88, material_code: 'M5', quantity: 6 },
      wipConn,
      { businessApprovedById: 9, businessApprovedBy: '质检主管' }
    );
    expect(wipRes).toEqual({ deducted: false, reason: 'unwarehoused_inspection_defect' });
    expect(updateStock).not.toHaveBeenCalled();

    // Case 2: Warehoused defective_return stock -> deducts defective location with batchNumber & businessApprovedById
    const warehousedConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM materials')) return [[{ id: 5, location_id: 10, unit_id: 1 }]];
        if (sql.includes('FROM nonconforming_products')) {
          return [
            [
              {
                id: 89,
                inspection_id: 78,
                batch_no: 'IQC-B2',
                inspection_type: 'incoming',
              },
            ],
          ];
        }
        if (sql.includes('FROM inventory_inbound')) {
          return [[{ location_id: 99, batch_number: 'IQC-B2' }]];
        }
        return [[]];
      }),
    };
    const okRes = await QualityIntegrationService.handleScrapInventory(
      { id: 2, scrap_no: 'SCR-DEF', ncp_id: 89, material_code: 'M5', quantity: 4 },
      warehousedConn,
      { businessApprovedById: 9, businessApprovedBy: '质检主管' }
    );
    expect(okRes).toEqual({ deducted: true, locationId: 99, batchNumber: 'IQC-B2' });
    expect(updateStock).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: 5,
        locationId: 99,
        quantity: -4,
        batchNumber: 'IQC-B2',
        businessApprovedById: 9,
        businessApprovedBy: '质检主管',
      }),
      warehousedConn
    );
  });

  test('Item 2b & 2c: dispositionMethods.handleUseAsIs releases WIP without inserting inventory_inbound, and handleReturn joins PO & handles IQC unwarehoused rejection', async () => {
    const TaskLifecycleService = require('../../src/services/business/TaskLifecycleService');
    const promoteSpy = jest
      .spyOn(TaskLifecycleService, 'promoteTaskToInProgress')
      .mockResolvedValue({ status: 'in_progress' });
    const syncSpy = jest.spyOn(TaskLifecycleService, 'syncPlanStatus').mockResolvedValue(undefined);
    const NotificationService = require('../../src/services/NotificationService');
    jest.spyOn(NotificationService, 'notifyByPermissions').mockResolvedValue(undefined);
    jest.spyOn(QualityIntegrationService, 'linkNcpToDocument').mockResolvedValue(undefined);

    const disposition = require('../../src/services/business/nonconformingProduct/dispositionMethods');

    // 2b: WIP process concession
    const wipQueries = [];
    const wipConn = {
      query: jest.fn(async (sql) => {
        wipQueries.push(sql);
        if (sql.includes('FROM quality_inspections')) {
          return [
            [
              {
                id: 31,
                inspection_type: 'process',
                task_id: 55,
                status: 'failed',
                production_can_continue: 0,
              },
            ],
          ];
        }
        if (sql.includes('FROM production_tasks')) {
          return [
            [
              {
                id: 55,
                plan_id: 70,
                status: 'paused',
                pause_reason: '过程检验不合格，自动暂停生产',
              },
            ],
          ];
        }
        if (sql.includes('FROM users')) return [[{ real_name: '质检员' }]];
        return [{ affectedRows: 1 }];
      }),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM users')) return [[{ id: 3, real_name: '质检员', username: 'qc' }]];
        return [[]];
      }),
    };
    const wipOut = await disposition.handleUseAsIs(
      {
        id: 12,
        ncp_no: 'NCP-WIP-12',
        inspection_id: 31,
        material_id: 8,
        concession_approver_id: 3,
      },
      5,
      wipConn,
      3
    );
    expect(wipOut).toMatchObject({
      released: true,
      path: 'wip_release',
      task_resumed: true,
    });
    expect(wipConn.execute.mock.calls.some(([sql]) => /inventory_inbound/i.test(sql))).toBe(false);
    expect(wipQueries.some((sql) => /inventory_inbound/i.test(sql))).toBe(false);
    expect(
      wipQueries.some((sql) =>
        /UPDATE quality_inspections[\s\S]*production_can_continue = 1/.test(sql)
      )
    ).toBe(true);
    expect(promoteSpy).toHaveBeenCalledWith(wipConn, 55);
    expect(syncSpy).toHaveBeenCalledWith(70, wipConn);

    // 2c: IQC unwarehoused rejection return
    let insertedReturnArgs = null;
    const returnConn = {
      query: jest.fn(async (sql, args) => {
        if (sql.includes('MAX(CAST(SUBSTRING(return_no')) return [[{ max_seq: 0 }]];
        if (sql.includes('FROM materials')) return [[{ code: 'MAT-01', name: '外壳' }]];
        if (
          sql.includes('FROM quality_inspections qi') &&
          sql.includes('LEFT JOIN purchase_orders po')
        ) {
          expect(sql).toContain(
            "LEFT JOIN purchase_orders po ON qi.reference_id = po.id AND qi.inspection_type = 'incoming'"
          );
          return [
            [
              {
                id: 91,
                inspection_type: 'incoming',
                purchase_order_id: 201,
                order_no: 'PO-201',
                supplier_id: 40,
                supplier_name: '华强供应商',
                receipt_id: null,
                receipt_no: null,
                inspector_id: 6,
              },
            ],
          ];
        }
        if (sql.includes("inbound_type = 'defective_return'")) return [[]];
        if (sql.includes("transaction_type = 'defective_return'")) return [[]];
        if (sql.includes('FROM users')) return [[{ real_name: '检验员' }]];
        if (sql.includes('INSERT INTO purchase_returns')) {
          insertedReturnArgs = args;
          return [{ insertId: 501 }];
        }
        return [{ affectedRows: 1 }];
      }),
      execute: jest.fn(async () => [[{ id: 6, real_name: '检验员', username: 'iqc' }]]),
    };
    const retOut = await disposition.handleReturn(
      {
        id: 19,
        ncp_no: 'NCP-IQC-19',
        inspection_id: 91,
        material_id: 8,
        created_by: 6,
        disposition_reason: '来料尺寸超差拒收',
      },
      10,
      returnConn
    );
    expect(retOut.returnId).toBe(501);
    expect(insertedReturnArgs[6]).toBeNull();
    expect(insertedReturnArgs[7]).toContain('IQC待检区');
    expect(insertedReturnArgs[13]).toBe('completed');
  });

  test('Item 3: transferStock blocks reserved stock & forwards businessApprovedById; YearEnd blocks pending postings & locks unfreeze; Consistency detects balance drift', async () => {
    jest.spyOn(InventoryService, '_lockStockLocation').mockResolvedValue(true);
    jest.spyOn(InventoryService, 'getCurrentStock').mockResolvedValue(20);
    const updateSpy = jest.spyOn(InventoryService, 'updateStock').mockResolvedValue({
      stagedLines: [{ batchNumber: 'B1', quantity: 10, unitCost: 5 }],
    });

    const transferConn = {
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM inventory_reservations')) {
          return [[{ reserved_qty: 15 }]];
        }
        return [[]];
      }),
    };
    await expect(
      InventoryService.transferStock(
        {
          materialId: 1,
          fromLocationId: 2,
          toLocationId: 3,
          quantity: 10,
          referenceNo: 'TR-1',
          referenceType: 'transfer',
          operator: '仓管A',
          businessApprovedById: 11,
          businessApprovedBy: '仓管A',
        },
        transferConn
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_STOCK' });
    expect(updateSpy).not.toHaveBeenCalled();

    transferConn.execute.mockResolvedValueOnce([[{ reserved_qty: 5 }]]);
    await InventoryService.transferStock(
      {
        materialId: 1,
        fromLocationId: 2,
        toLocationId: 3,
        quantity: 10,
        referenceNo: 'TR-2',
        referenceType: 'transfer',
        operator: '仓管A',
        businessApprovedById: 11,
        businessApprovedBy: '仓管A',
      },
      transferConn
    );
    expect(updateSpy).toHaveBeenCalledTimes(2);
    expect(updateSpy.mock.calls[0][0]).toMatchObject({
      transactionType: 'transfer_out',
      businessApprovedById: 11,
      businessApprovedBy: '仓管A',
    });
    expect(updateSpy.mock.calls[1][0]).toMatchObject({
      transactionType: 'transfer_in',
      businessApprovedById: 11,
      businessApprovedBy: '仓管A',
    });

    // Year-end pending posting guard & unfreeze FOR UPDATE lock
    const yearEndConn = {
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM inventory_posting_documents')) {
          return [[{ id: 9, posting_no: 'POST-2026-01' }]];
        }
        if (sql.includes('FROM inventory_year_end_balances') && sql.includes('FOR UPDATE')) {
          return [[{ id: 1, year: 2026, is_frozen: 1 }]];
        }
        return [[]];
      }),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(yearEndConn);
    await expect(
      InventoryYearEndService.executeYearEndClosing({ year: 2026, operator: 'admin' })
    ).rejects.toMatchObject({ errorCode: 'PENDING_INVENTORY_APPROVAL', httpStatus: 409 });

    await InventoryYearEndService.unfreezeYearEndBalance({ year: 2026, operator: 'admin' });
    expect(
      yearEndConn.execute.mock.calls.some(
        ([sql]) => sql.includes('FROM inventory_year_end_balances') && sql.includes('FOR UPDATE')
      )
    ).toBe(true);

    // Consistency balance drift check
    db.pool.execute.mockImplementation(async (sql) => {
      if (sql.includes('HAVING SUM(il.quantity) < 0')) return [[]];
      if (sql.includes('expected_after')) return [[]];
      if (sql.includes('drift_quantity')) {
        return [
          [
            {
              material_id: 7,
              location_id: 1,
              balance_quantity: 50,
              ledger_quantity: 40,
              drift_quantity: 10,
            },
          ],
        ];
      }
      return [[]];
    });
    const report = await InventoryConsistencyService.runFullConsistencyCheck();
    expect(report.balanceDrift.driftCount).toBe(1);
    expect(report.overallStatus).toBe('ISSUES_FOUND');
  });

  test('Item 4: IPQC process hold blocks task/report & multi-process reporting enforces predecessor qualified ceiling & zero-report completion guard', async () => {
    const holdConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM quality_inspections')) {
          return [
            [
              {
                id: 21,
                inspection_type: 'process',
                status: 'failed',
                production_can_continue: 0,
                quantity: 10,
                unqualified_quantity: 10,
              },
            ],
          ];
        }
        return [[]];
      }),
    };
    await expect(
      ProductionQualityHoldService.assertTaskQualityReleased(holdConn, { id: 42 })
    ).rejects.toMatchObject({ code: 'QUALITY_RELEASE_REQUIRED', statusCode: 400 });

    const releasedIpqcConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM quality_inspections')) {
          return [
            [
              {
                id: 21,
                inspection_type: 'process',
                status: 'completed',
                production_can_continue: 1,
                quantity: 10,
                unqualified_quantity: 2,
              },
            ],
          ];
        }
        return [[]];
      }),
    };
    await expect(
      ProductionQualityHoldService.assertTaskQualityReleased(releasedIpqcConn, { id: 42 })
    ).resolves.toBeUndefined();

    const context = {
      processes: [
        { id: 1, sequence: 1, quantity: 100, status: 'in_progress' },
        { id: 2, sequence: 2, quantity: 100, status: 'in_progress' },
      ],
      scopes: new Map([
        [1, { process_id: 1, total_reported: 80, qualified_quantity: 70, defective_quantity: 10 }],
        [2, { process_id: 2, total_reported: 60, qualified_quantity: 60, defective_quantity: 0 }],
      ]),
      hasTaskReports: false,
      hasProcessReports: true,
      reworkQualifiedByProcess: new Map([[1, 5]]),
    };
    expect(() =>
      ProductionReportQuantityService.assertCanReport(context, { quantity: 100 }, 2, 20)
    ).toThrow('前序工序合格数量(75)');
    expect(() =>
      ProductionReportQuantityService.assertCanReport(context, { quantity: 100 }, 2, 15)
    ).not.toThrow();

    const zeroReportConn = {
      query: jest.fn(async (sql) => {
        if (sql.includes('SELECT task_id FROM production_processes')) return [[{ task_id: 42 }]];
        if (sql.includes('FROM production_tasks'))
          return [[{ id: 42, status: 'in_progress', pause_reason: null }]];
        if (sql.includes('FROM production_processes WHERE id =')) {
          return [
            [
              {
                id: 1,
                task_id: 42,
                sequence: 1,
                status: 'in_progress',
                actual_start_time: '2026-11-18 08:00:00',
              },
            ],
          ];
        }
        if (sql.includes('FROM quality_inspections')) return [[]];
        if (sql.includes('SUM(completed_quantity)')) return [[{ total_reported: 0 }]];
        return [[]];
      }),
    };
    await expect(
      ProductProcessExecutionService.update(zeroReportConn, 1, { status: 'completed' })
    ).rejects.toMatchObject({ errorCode: 'PROCESS_REPORT_REQUIRED', httpStatus: 400 });
  });

  test('Item 5: NonconformingProduct.update whitelist/pending lock, scrapRecord updateStatus approval block, concession SoD, and EightDNcpLinkService FOR UPDATE + inventory_inbound downstream', async () => {
    const ncpConn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      query: jest.fn(async (sql) => {
        if (sql.includes('FOR UPDATE')) return [[{ id: 5, status: 'pending' }]];
        return [{ affectedRows: 1 }];
      }),
    };
    db.pool.getConnection.mockResolvedValue(ncpConn);

    await expect(
      NonconformingProduct.update(5, {
        status: 'completed',
        disposition: 'use_as_is',
        handled_quantity: 100,
      })
    ).rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR', httpStatus: 400 });

    ncpConn.query.mockResolvedValueOnce([[{ id: 5, status: 'processing' }]]);
    await expect(
      NonconformingProduct.update(5, { defect_description: '篡改描述' })
    ).rejects.toMatchObject({ errorCode: 'CONFLICT', httpStatus: 409 });

    // Concession SoD blocks creator self-approval unless superAdmin
    const sodConn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM nonconforming_products') && sql.includes('FOR UPDATE')) {
          return [
            [
              {
                id: 9,
                ncp_no: 'NCP-SOD',
                status: 'processing',
                concession_status: 'pending',
                created_by: 7,
                disposition_by: '张三',
                quantity: 5,
                handled_quantity: 0,
              },
            ],
          ];
        }
        return [[]];
      }),
    };
    db.pool.getConnection.mockResolvedValue(sodConn);
    jest.spyOn(PurchaseReceiptReleaseService, 'lockConcessionOrder').mockResolvedValue(undefined);
    await expect(
      concessionMethods._approveConcessionTransaction(9, {
        status: 'approved',
        approverId: 7,
        approverName: '张三',
        isSuperAdmin: false,
      })
    ).rejects.toMatchObject({ errorCode: 'SEPARATION_OF_DUTIES', httpStatus: 403 });

    // scrapRecordController.updateStatus blocks 'approved' and 'rejected'
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await scrapController.updateStatus(
      { params: { id: '1' }, body: { status: 'approved' }, user: { id: 2 } },
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toContain('/approve');

    // EightDNcpLinkService prepareCreate locks parent NCP FOR UPDATE & checks inventory_inbound downstream
    const linkQueries = [];
    const linkConn = {
      query: jest.fn(async (sql) => {
        linkQueries.push(sql);
        if (sql.includes('FROM nonconforming_products ncp')) {
          return [
            [
              {
                id: 15,
                ncp_no: 'NCP-15',
                status: 'completed',
                disposition: 'use_as_is',
                inspection_type: 'final',
              },
            ],
          ];
        }
        if (sql.includes('FROM eight_d_reports')) return [[]];
        if (sql.includes('FROM inventory_inbound')) return [[{ total: 1, open_count: 0 }]];
        return [[]];
      }),
    };
    await EightDNcpLinkService.prepareCreate(linkConn, { ncp_id: 15 });
    expect(linkQueries[0]).toContain('FOR UPDATE');
    await expect(
      EightDNcpLinkService.assertDownstreamClosed(linkConn, {
        id: 15,
        ncp_no: 'NCP-15',
        disposition: 'use_as_is',
        inspection_type: 'final',
      })
    ).resolves.toBeUndefined();
  });

  test('Item 6: WorkStationService & QualityInspection scope guards, plan pushed_quantity floor guard, TraceabilityCore transaction/pagination/params, and TaskRepository index-friendly dates', async () => {
    db.pool.query.mockResolvedValue([[]]);
    db.query.mockResolvedValue({ rows: [] });

    await WorkStationService.getStationStatus();
    expect(db.pool.query.mock.calls[0][0]).toContain('AND 1 = 0');

    jest.spyOn(ScopeGuard, 'applyListScope').mockResolvedValue({
      join: ' JOIN departments d ON d.name = pt.manager',
      where: ' AND d.id = ?',
      params: [18],
    });
    await QualityInspection.getReferenceData('process', { user: { id: 5 } });
    expect(db.query.mock.calls[0][0]).toContain('pt.deleted_at IS NULL');
    expect(db.query.mock.calls[0][0]).toContain('AND d.id = ?');
    expect(db.query.mock.calls[0][1]).toEqual([18]);

    // planController rejects overwriting pushed_quantity below SUM(active tasks.quantity)
    const planConn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM production_plans')) {
          return [[{ id: 10, quantity: 100, pushed_quantity: 60, status: 'allocated' }]];
        }
        if (sql.includes('SUM(quantity)') && sql.includes('FROM production_tasks')) {
          return [[{ active_pushed: 60 }]];
        }
        return [{ affectedRows: 1 }];
      }),
    };
    db.pool.getConnection.mockResolvedValue(planConn);
    jest.spyOn(ScopeGuard, 'assertAccess').mockResolvedValue(true);
    const planRes = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await planController.updateProductionPlan(
      { params: { id: '10' }, body: { pushed_quantity: 20 }, user: { id: 1 } },
      planRes
    );
    expect(planRes.status).toHaveBeenCalledWith(400);
    expect(planRes.json.mock.calls[0][0].message).toContain('60');
    expect(planConn.rollback).toHaveBeenCalledTimes(1);
    expect(planConn.commit).not.toHaveBeenCalled();

    // TraceabilityCore parameterized queries & transactional deleteTraceability
    const traceConn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      query: jest.fn(async (sql) => {
        if (sql.includes('DELETE FROM traceability_material')) {
          throw new Error('simulated delete failure');
        }
        return [{ affectedRows: 1 }];
      }),
    };
    db.getConnection.mockResolvedValue(traceConn);
    db.query.mockClear();
    await expect(TraceabilityCore.deleteTraceability(99)).rejects.toThrow(
      'simulated delete failure'
    );
    expect(traceConn.beginTransaction).toHaveBeenCalledTimes(1);
    expect(traceConn.rollback).toHaveBeenCalledTimes(1);
    expect(traceConn.commit).not.toHaveBeenCalled();

    await TraceabilityCore.getProcessRecords(45);
    expect(db.query.mock.calls[0][0]).toContain('traceability_id = ?');
    expect(db.query.mock.calls[0][1]).toEqual([45]);

    await TraceabilityCore.getMaterialRecords(45);
    expect(db.query.mock.calls[1][0]).toContain('tm.traceability_id = ?');
    expect(db.query.mock.calls[1][1]).toEqual([45]);

    // TaskRepository index-friendly date range
    const { whereClause, queryParams } = TaskRepository.buildFilterConditions({
      startDate: '2026-10-01',
      endDate: '2026-10-31',
    });
    expect(whereClause).not.toContain('DATE(pt.created_at)');
    expect(whereClause).toContain('pt.created_at >= ?');
    expect(whereClause).toContain('pt.created_at <= ?');
    expect(queryParams).toEqual(['2026-10-01 00:00:00', '2026-10-31 23:59:59']);
  });
});
