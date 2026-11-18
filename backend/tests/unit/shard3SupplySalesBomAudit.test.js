/* global beforeEach, describe, expect, jest, test */

const mockConnection = {
  beginTransaction: jest.fn(),
  query: jest.fn(),
  execute: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
  release: jest.fn(),
  destroy: jest.fn(),
};

jest.mock('../../src/config/db', () => ({
  getConnection: jest.fn(async () => mockConnection),
  pool: {
    getConnection: jest.fn(async () => mockConnection),
    query: jest.fn(),
    execute: jest.fn(),
  },
}));

jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAccess: jest.fn(),
  assertAccess: jest.fn(),
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
  tryStampOwner: jest.fn(() => ({ created_by: 1 })),
}));

jest.mock('../../src/services/InventoryPostingService', () => ({
  requireApprovedForTransaction: jest.fn(),
  requestReversal: jest.fn(),
  actorFromRequest: jest.fn(() => ({ id: 1, label: '管理员' })),
}));

jest.mock('../../src/services/InventoryService', () => ({
  updateStock: jest.fn(),
  getBatchMaterialInfo: jest.fn(),
  getCurrentStock: jest.fn(),
  _lockStockLocation: jest.fn(),
}));

jest.mock('../../src/services/InventoryReservationService', () => ({
  reserveInventoryForOrder: jest.fn(),
  releaseInventoryReservation: jest.fn(),
}));

jest.mock('../../src/services/business/PurchaseOrderStatusService', () => ({
  updateOrderStatus: jest.fn(),
}));

jest.mock('../../src/services/business/DomainEventService', () => ({
  enqueue: jest.fn(async () => 1),
  dispatchSoon: jest.fn(),
}));

jest.mock('../../src/utils/softDelete', () => ({
  softDelete: jest.fn(async () => 1),
}));

jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: {
    generateSalesOrderCode: jest.fn(async () => 'SO-IMP-001'),
    generatePackingListCode: jest.fn(async () => 'PK-001'),
  },
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const InventoryPostingService = require('../../src/services/InventoryPostingService');
const InventoryService = require('../../src/services/InventoryService');
const InventoryReservationService = require('../../src/services/InventoryReservationService');
const { softDelete } = require('../../src/utils/softDelete');

const salesOutboundController = require('../../src/controllers/business/sales/salesOutboundController');
const salesOrderController = require('../../src/controllers/business/sales/salesOrderController');
const salesQuotationController = require('../../src/controllers/business/sales/salesQuotationController');
const purchaseReturnController = require('../../src/controllers/business/purchase/purchaseReturnController');
const PackingListService = require('../../src/services/business/PackingListService');
const PurchasePriceService = require('../../src/services/business/PurchasePriceService');
const supplierService = require('../../src/services/supplierService');
const unitService = require('../../src/services/unitService');
const locationService = require('../../src/services/locationService');

const createRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('Shard 3 audit regressions: sales, purchase, BOM & master data', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockConnection.query.mockReset();
    mockConnection.execute.mockReset();
    db.pool.query.mockReset();
    db.pool.execute.mockReset();
    ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
    ScopeGuard.assertAccess.mockResolvedValue(true);
  });

  describe('reverseSalesOutbound guards', () => {
    test('enforces ScopeGuard.denyUnlessAccess before opening reversal transaction', async () => {
      ScopeGuard.denyUnlessAccess.mockResolvedValueOnce(false);
      const req = { params: { id: '25' }, user: { id: 2 } };
      const res = createRes();

      await salesOutboundController.reverseSalesOutbound(req, res);

      expect(ScopeGuard.denyUnlessAccess).toHaveBeenCalledWith(
        res,
        mockConnection,
        req,
        'sales_outbound',
        '25',
        '无权冲销该销售出库单'
      );
      expect(mockConnection.beginTransaction).not.toHaveBeenCalled();
      expect(mockConnection.release).toHaveBeenCalledTimes(1);
    });

    test('blocks direct reversal when active downstream sales_returns exist', async () => {
      mockConnection.query
        .mockResolvedValueOnce([
          [
            {
              id: 25,
              outbound_no: 'SOU-25',
              order_id: 100,
              status: 'completed',
              is_multi_order: 0,
              related_orders: null,
            },
          ],
        ])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ id: 9, return_no: 'SR-009', status: 'confirmed' }]]);

      const req = { params: { id: '25' }, user: { id: 1 } };
      const res = createRes();

      await salesOutboundController.reverseSalesOutbound(req, res);

      expect(mockConnection.rollback).toHaveBeenCalledTimes(1);
      expect(InventoryPostingService.requestReversal).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: false,
          message: expect.stringContaining('SR-009'),
        })
      );
    });
  });

  describe('purchaseReturnController posting gate & batch deduction', () => {
    test('blocks createReturn when source purchase_receipt is not finance-approved', async () => {
      mockConnection.query.mockResolvedValueOnce([
        [
          {
            receipt_no: 'PRCV-01',
            supplier_id: 5,
            supplier_name: '供应商A',
            warehouse_id: 2,
            warehouse_name: '原料仓',
          },
        ],
      ]);
      const gateErr = Object.assign(new Error('采购收货单尚未财务过账审核'), {
        statusCode: 409,
        code: 'INVENTORY_POSTING_REQUIRED',
      });
      InventoryPostingService.requireApprovedForTransaction.mockRejectedValueOnce(gateErr);

      const req = {
        body: {
          receiptId: 10,
          returnDate: '2026-10-01',
          items: [{ receiptItemId: 1, returnQuantity: 2 }],
        },
        user: { id: 1 },
      };
      const res = createRes();

      await purchaseReturnController.createReturn(req, res);

      expect(InventoryPostingService.requireApprovedForTransaction).toHaveBeenCalledWith(
        mockConnection,
        {
          reference_no: 'PRCV-01',
          reference_type: 'purchase_receipt',
        }
      );
      expect(mockConnection.rollback).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(409);
    });

    test('updateReturnStatus enforces posting gate and passes source batch_number to InventoryService.updateStock', async () => {
      InventoryPostingService.requireApprovedForTransaction.mockResolvedValueOnce({
        id: 50,
        finance_status: 'approved',
      });
      InventoryService.updateStock.mockResolvedValueOnce({ success: true });

      mockConnection.query
        // 0. SELECT status, return_no FROM purchase_returns FOR UPDATE
        .mockResolvedValueOnce([[{ status: 'confirmed', return_no: 'PRET-01' }]])
        // 1. SELECT return_no, return_date, warehouse_id, receipt_id... FROM purchase_returns
        .mockResolvedValueOnce([
          [
            {
              status: 'confirmed',
              return_no: 'PRET-01',
              warehouse_id: 2,
              receipt_id: 10,
              supplier_id: 5,
              supplier_name: '供应商A',
              return_date: '2026-10-02',
            },
          ],
        ])
        // 2. SELECT order_id, receipt_no FROM purchase_receipts FOR UPDATE
        .mockResolvedValueOnce([[{ order_id: 88, receipt_no: 'PRCV-01' }]])
        // 3. SELECT return items + source.batch_number
        .mockResolvedValueOnce([
          [
            {
              id: 301,
              return_id: 7,
              receipt_item_id: 201,
              material_id: 99,
              material_code: 'MAT-99',
              material_name: '铜带',
              return_quantity: 3,
              price: 12.5,
              unit_price: 12.5,
              batch_number: 'BATCH-20261001-A',
              order_item_id: 401,
            },
          ],
        ])
        // 4. validateReturnItemsAgainstReceipt -> receipt item lookup
        .mockResolvedValueOnce([
          [
            {
              id: 201,
              receipt_id: 10,
              material_id: 99,
              material_code: 'MAT-99',
              material_name: '铜带',
              qualified_quantity: 10,
              received_quantity: 10,
              quantity: 10,
              price: 12.5,
            },
          ],
        ])
        // 5. validateReturnItemsAgainstReceipt -> already returned sum
        .mockResolvedValueOnce([[{ returned_qty: 0 }]])
        // 6. inventory_ledger batch stock check FOR UPDATE
        .mockResolvedValueOnce([[{ current_quantity: 8 }]])
        // 7. materials unit lookup
        .mockResolvedValueOnce([[{ unit_id: 1 }]])
        // 8. purchase_order_items FOR UPDATE
        .mockResolvedValueOnce([[{ received_quantity: 10, warehoused_quantity: 10 }]])
        // 9. UPDATE purchase_order_items
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        // 10. UPDATE purchase_returns status
        .mockResolvedValueOnce([{ affectedRows: 1 }]);

      db.pool.query.mockResolvedValueOnce([[]]);

      const req = {
        params: { id: '7' },
        body: { newStatus: 'completed' },
        user: { id: 1, username: 'admin' },
      };
      const res = createRes();

      await purchaseReturnController.updateReturnStatus(req, res);

      expect(InventoryPostingService.requireApprovedForTransaction).toHaveBeenCalledWith(
        mockConnection,
        {
          reference_no: 'PRCV-01',
          reference_type: 'purchase_receipt',
        }
      );
      expect(InventoryService.updateStock).toHaveBeenCalledWith(
        expect.objectContaining({
          materialId: 99,
          locationId: 2,
          quantity: -3,
          batchNumber: 'BATCH-20261001-A',
        }),
        mockConnection
      );
      expect(mockConnection.commit).toHaveBeenCalledTimes(1);
    });
  });

  describe('deleteSalesOrder & convertQuotationToOrder linkage', () => {
    test('deleteSalesOrder blocks deletion when active packing_lists exist, and reverts quotation status when last draft order is deleted', async () => {
      // Case 1: Blocked by packing_list
      mockConnection.query
        .mockResolvedValueOnce([[{ id: 15, order_no: 'SO-15', status: 'draft', quotation_id: 6 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 1 }]]);

      const resBlocked = createRes();
      await salesOrderController.deleteSalesOrder(
        { params: { id: '15' }, user: { id: 1 } },
        resBlocked
      );
      expect(resBlocked.status).toHaveBeenCalledWith(400);
      expect(softDelete).not.toHaveBeenCalled();

      // Case 2: Clean deletion reverts quotation from converted -> accepted
      mockConnection.query.mockReset();
      mockConnection.query
        .mockResolvedValueOnce([[{ id: 15, order_no: 'SO-15', status: 'draft', quotation_id: 6 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[{ id: 6, status: 'converted' }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]);

      const resOk = createRes();
      await salesOrderController.deleteSalesOrder({ params: { id: '15' }, user: { id: 1 } }, resOk);

      expect(
        mockConnection.query.mock.calls.some(
          ([sql, params]) =>
            String(sql).includes("UPDATE sales_quotations SET status = 'accepted'") &&
            params?.[0] === 6
        )
      ).toBe(true);
      expect(mockConnection.commit).toHaveBeenCalled();
    });

    test('convertQuotationToOrder filters deleted_at IS NULL when checking existing sales_orders', async () => {
      mockConnection.query
        .mockResolvedValueOnce([[{ id: 6, status: 'accepted', customer_id: 2 }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[]]);

      const res = createRes();
      await salesQuotationController.convertQuotationToOrder(
        { params: { id: '6' }, user: { id: 1 } },
        res
      );

      expect(mockConnection.query.mock.calls[1][0]).toContain(
        'FROM sales_orders WHERE quotation_id = ? AND deleted_at IS NULL'
      );
    });

    test('importOrders rejects unknown material without implicit INSERT INTO materials and reserves stock for ready_to_ship', async () => {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sheet1');
      ws.addRow(['客户编码', '合同编码', '产品编码', '数量', '单价', '交货日期']);
      ws.addRow(['CUST-01', 'HT-01', 'UNKNOWN-MAT', 5, 10, '2026-10-20']);
      ws.addRow(['CUST-02', 'HT-02', 'VALID-MAT', 5, 10, '2026-10-20']);
      const buffer = await wb.xlsx.writeBuffer();

      mockConnection.query.mockImplementation(async (sql, params) => {
        const text = String(sql);
        if (
          text.startsWith('SAVEPOINT') ||
          text.startsWith('ROLLBACK TO SAVEPOINT') ||
          text.startsWith('RELEASE SAVEPOINT')
        ) {
          return [{}];
        }
        if (text.includes('FROM customers WHERE code = ?')) {
          return [[{ id: params[0] === 'CUST-01' ? 11 : 12 }]];
        }
        if (text.includes('FROM materials WHERE code = ?')) {
          if (params[0] === 'UNKNOWN-MAT') return [[]];
          return [
            [
              {
                id: 500,
                code: 'VALID-MAT',
                name: '有效物料',
                specs: 'S1',
                category_id: 1,
                unit_id: 1,
                material_source_id: 1,
              },
            ],
          ];
        }
        if (text.includes('SELECT order_no FROM sales_orders')) {
          return [[]];
        }
        if (text.includes('INSERT INTO sales_orders')) {
          return [{ insertId: 901 }];
        }
        if (text.includes('INSERT INTO sales_order_items')) {
          return [{ insertId: 902 }];
        }
        return [[]];
      });

      mockConnection.execute.mockImplementation(async (sql) => {
        const text = String(sql);
        if (text.includes('FROM sales_order_items soi')) {
          return [
            [
              {
                id: 902,
                order_id: 901,
                material_id: 500,
                quantity: 5,
                material_name: '有效物料',
                material_code: 'VALID-MAT',
                category_id: 1,
                unit_id: 1,
                material_source_id: 1,
                source_type: 'external',
              },
            ],
          ];
        }
        return [{ affectedRows: 1 }];
      });

      InventoryReservationService.reserveInventoryForOrder.mockResolvedValueOnce({
        fullSuccess: true,
        reservations: [{ id: 1 }],
        insufficientItems: [],
      });

      const req = { file: { buffer }, user: { id: 1, username: 'admin' } };
      const res = createRes();

      await salesOrderController.importOrders(req, res);

      expect(
        mockConnection.query.mock.calls.some(([sql]) =>
          String(sql).includes('INSERT INTO materials')
        )
      ).toBe(false);
      expect(
        mockConnection.query.mock.calls.some(([sql]) =>
          String(sql).includes('ROLLBACK TO SAVEPOINT sp_import_sales_order_1')
        )
      ).toBe(true);
      expect(InventoryReservationService.reserveInventoryForOrder).toHaveBeenCalledTimes(1);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          data: expect.objectContaining({
            successCount: 1,
            errorCount: 1,
          }),
        })
      );
    });
  });

  describe('PackingListService, PurchasePriceService & master data references', () => {
    test('PackingListService rejects creating packing list for draft or cancelled sales orders', async () => {
      mockConnection.query
        .mockResolvedValueOnce([[{ id: 2, name: '客户A' }]])
        .mockResolvedValueOnce([[{ id: 18, order_no: 'SO-18', customer_id: 2, status: 'draft' }]]);

      await expect(
        PackingListService.create(
          {
            customerId: 2,
            salesOrderId: 18,
            packingDate: '2026-10-05',
            details: [{ productId: 9, quantity: 5 }],
          },
          1
        )
      ).rejects.toThrow('不允许创建或关联装箱单');
    });

    test('PurchasePriceService uses ROW_NUMBER() window function to fetch only latest price rows', async () => {
      const conn = {
        execute: jest.fn().mockResolvedValueOnce([
          [
            {
              material_id: 10,
              material_code: 'M-10',
              supplier_id: 5,
              price: 18.6,
              tax_rate: 0.13,
              order_no: 'PO-100',
              order_date: '2026-10-01',
            },
          ],
        ]),
      };
      const SupplierMetalRangePriceService = require('../../src/services/business/SupplierMetalRangePriceService');
      jest
        .spyOn(SupplierMetalRangePriceService, 'resolveRangePrices')
        .mockResolvedValueOnce([null]);

      const res = await PurchasePriceService.resolvePurchasePrice(conn, {
        materialId: 10,
        materialCode: 'M-10',
        supplierId: 5,
      });

      expect(res).toMatchObject({ price: 18.6, source: 'supplier_history' });
      expect(conn.execute.mock.calls[0][0]).toContain('ROW_NUMBER() OVER');
      expect(conn.execute.mock.calls[0][0]).toContain('WHERE ranked.rn = 1');
    });

    test('supplierService preserves explicit providedCode and blocks deleting referenced suppliers, units, and locations', async () => {
      mockConnection.query
        .mockResolvedValueOnce([[{ acquired: 1 }]])
        .mockResolvedValueOnce([{ insertId: 77 }])
        .mockResolvedValueOnce([[{ released: 1 }]]);

      const created = await supplierService.createSupplier({
        code: 'SUP-CUSTOM-01',
        name: '指定编码供应商',
      });
      expect(created.code).toBe('SUP-CUSTOM-01');

      db.pool.query
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([[{ count: 0 }]])
        .mockResolvedValueOnce([
          [
            {
              ap_count: 0,
              has_purchase_return: 0,
              has_outsourced_processing: 1,
              has_outsourced_receipt: 0,
              has_material: 0,
              has_inspection: 0,
            },
          ],
        ]);
      await expect(supplierService.deleteSupplier(77)).rejects.toThrow('委外加工');

      db.pool.query.mockResolvedValueOnce([
        [
          {
            count: 0,
            has_bom: 1,
            has_outsourced_mat: 0,
            has_outsourced_prod: 0,
            has_packing: 0,
            has_purchase_order: 0,
          },
        ],
      ]);
      await expect(unitService.deleteUnit(3)).rejects.toThrow('BOM明细');

      mockConnection.query.mockReset();
      mockConnection.query.mockResolvedValueOnce([[{ id: 9 }]]).mockResolvedValueOnce([
        [
          {
            ledger_count: 0,
            child_count: 0,
            has_purchase_receipt: 1,
            has_purchase_return: 0,
            has_outsourced_processing: 0,
            has_outsourced_receipt: 0,
            has_inbound: 0,
            has_transfer: 0,
            has_reservation: 0,
          },
        ],
      ]);
      await expect(locationService.deleteLocation(9)).rejects.toThrow('业务单据');
    });
  });
});
