/* global beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), query: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/models/purchase', () => ({}));
jest.mock('../../src/services/customerService', () => ({}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(async () => true),
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));
jest.mock('../../src/config/financeConfig', () => ({
  financeConfig: { get: jest.fn((_key, fallback) => fallback) },
}));
jest.mock('../../src/services/business/PurchaseOrderStatusService', () => ({}));
jest.mock('../../src/services/business/PurchaseReceiveInspectionService', () => ({}));
jest.mock('../../src/services/business/PurchasePriceService', () => ({}));
jest.mock('../../src/services/business/SupplierMetalRangePriceService', () => ({
  getCurrentMetalPrice: jest.fn(async () => null),
}));
jest.mock('../../src/services/PurchaseOrderService', () => {
  const actual = jest.requireActual('../../src/services/PurchaseOrderService');
  return {
    validateOrderEditable: jest.fn(actual.validateOrderEditable),
    validateSupplier: jest.fn(async () => '原供应商'),
    validateRequisitionAllocation: jest.fn(async (_connection, id) =>
      id ? { id, requisition_number: 'PR-SOURCE' } : null
    ),
    syncRequisitionQuantitiesForOrderEdit: jest.fn(async (connection) => {
      connection.events.push('SIDE:requisition-quantity');
    }),
    insertOrderItems: jest.fn(async (connection, _id, items) => connection.replaceItems(items)),
    syncRequisitionStatusFromOrders: jest.fn(),
  };
});
jest.mock('../../src/services/InventoryReservationService', () => ({
  releaseInventoryReservation: jest.fn(async (_id, _actor, connection) => {
    connection.events.push('SIDE:inventory-release');
  }),
}));
jest.mock('../../src/controllers/business/sales/salesShared', () => ({
  STATUS: {},
  getConnection: jest.fn(async () => require('../../src/config/db').pool.getConnection()),
  generateSalesOrderNo: jest.fn(),
}));
jest.mock('../../src/controllers/business/sales/salesExchangeController', () => ({
  autoGenerateFollowUpDocuments: jest.fn(async (_id, _items, _user, outcome, options) => {
    if (!options) return 'ready_to_ship';
    const store = require('../../src/config/db').pool.workbenchTestStore;
    store.events.push('SIDE:follow-up');
    store.change((state) => {
      state.head.status = 'ready_to_ship';
    });
    outcome.status = 'completed';
    Object.defineProperty(outcome, 'workbenchRevisionSnapshot', {
      value: JSON.parse(JSON.stringify({ record: store.state.head, rows: store.state.rows })),
    });
    return 'ready_to_ship';
  }),
}));
jest.mock('../../src/controllers/business/sales/salesPackingController', () => ({
  generateProductionAndPurchasePlans: jest.fn(),
}));
// The standard Jest teardown must also stay disconnected from real resources.
jest.mock('../../src/services/cache/CacheManager', () => ({ clear: jest.fn() }));
jest.mock('../../src/database/ConnectionPoolFactory', () => ({ closeAll: jest.fn() }));
jest.mock('../../src/config/redisClient', () => ({ closeRedis: jest.fn() }));

const db = require('../../src/config/db');
const PurchaseOrderService = require('../../src/services/PurchaseOrderService');
const reservation = require('../../src/services/InventoryReservationService');
const SalesDao = require('../../src/database/salesDao');
const {
  autoGenerateFollowUpDocuments,
} = require('../../src/controllers/business/sales/salesExchangeController');
const { buildWorkbenchRevision } = require('../../src/utils/workbenchRevision');
const purchaseRequisitions = require('../../src/controllers/business/purchase/purchaseRequisitionController');
const purchaseOrders = require('../../src/controllers/business/purchase/purchaseOrderController');
const salesOrders = require('../../src/controllers/business/sales/salesOrderController');

const kinds = ['purchase-requisition', 'purchase-order', 'sales-order'];
const copy = (value) => JSON.parse(JSON.stringify(value));
const definitions = {
  'purchase-requisition': {
    head: 'purchase_requisitions',
    lines: 'purchase_requisition_items',
    rows: 'materials',
    get: purchaseRequisitions.getRequisition,
    put: purchaseRequisitions.updateRequisition,
  },
  'purchase-order': {
    head: 'purchase_orders',
    lines: 'purchase_order_items',
    rows: 'items',
    get: purchaseOrders.getOrder,
    put: purchaseOrders.updateOrder,
  },
  'sales-order': {
    head: 'sales_orders',
    lines: 'sales_order_items',
    rows: 'items',
    get: salesOrders.getSalesOrder,
    put: salesOrders.updateSalesOrder,
  },
};

function fixture(kind) {
  const head = {
    id: 9,
    contract_code: '原合同',
    remarks: '原备注',
    status: kind === 'sales-order' ? 'pending' : 'draft',
    created_by: 8,
    created_at: '2026-11-06T01:02:03.000Z',
    updated_at: '2026-11-06T01:02:03.000Z',
  };
  const row = {
    id: 90,
    material_id: 1,
    quantity: 2,
  };
  if (kind === 'purchase-requisition') {
    Object.assign(head, {
      requisition_number: 'PR-9',
      request_date: '2026-11-06',
      requester: 'tester',
      real_name: '测试用户',
      source_type: null,
      source_id: null,
      source_material_id: null,
    });
    Object.assign(row, {
      requisition_id: 9,
      material_code: 'M-1',
      material_name: '原物料',
      specification: '持久规格',
      unit: '个',
      unit_id: 2,
    });
  } else {
    Object.assign(head, {
      order_no: kind === 'purchase-order' ? 'PO-9' : 'SO-9',
      total_amount: 4.52,
      subtotal: 4,
      tax_amount: 0.52,
      tax_rate: 0.13,
    });
    Object.assign(row, { order_id: 9 });
    if (kind === 'purchase-order') {
      Object.assign(head, {
        order_date: '2026-11-06',
        supplier_id: 5,
        supplier_name: '原供应商',
        expected_delivery_date: '2026-11-20',
        contact_person: '联系人',
        contact_phone: '123',
        requisition_id: null,
        requisition_number: null,
      });
      Object.assign(row, {
        material_code: 'M-1',
        material_name: '原物料',
        specification: '持久规格',
        unit: '个',
        unit_id: 2,
        price: 2,
        total: 4,
        amount_excluding_tax: 4,
        tax_rate: 0.13,
        tax_amount: 0.52,
        remarks: '原行备注',
        received_quantity: null,
        warehoused_quantity: 0,
        inspected_quantity: 0,
        qualified_quantity: 0,
        unqualified_quantity: 0,
      });
    } else {
      Object.assign(head, {
        customer_id: 5,
        quotation_id: null,
        payment_terms: '原账期',
        delivery_date: '2026-11-20',
        invoice_status: 'uninvoiced',
        is_locked: 0,
      });
      Object.assign(row, {
        unit_price: 2,
        amount: 4,
        tax_percent: 0.13,
        remark: '原行备注',
        product_code: null,
        product_specs: null,
      });
    }
  }
  return { head, rows: [row], nextId: 100 };
}

function createStore(kind) {
  const config = definitions[kind];
  let committed = fixture(kind);
  let current = copy(committed);
  let inTransaction = false;
  let pendingWriter = null;
  const events = [];
  const store = {
    linked: false,
    outbound: false,
    missing: false,
    interleave: false,
    get state() {
      return committed;
    },
    change(mutator) {
      mutator(committed);
      current = copy(committed);
    },
  };
  const connection = {
    events,
    beginTransaction: jest.fn(async () => {
      inTransaction = true;
      current = copy(committed);
      events.push('BEGIN');
    }),
    commit: jest.fn(async () => {
      committed = copy(current);
      inTransaction = false;
      events.push('COMMIT');
      if (pendingWriter) {
        pendingWriter();
        pendingWriter = null;
        current = copy(committed);
        events.push('CONCURRENT:committed');
      }
    }),
    rollback: jest.fn(async () => {
      current = copy(committed);
      inTransaction = false;
      events.push('ROLLBACK');
    }),
    release: jest.fn(),
    replaceItems(items) {
      events.push('WRITE:' + config.lines);
      current.rows = items.map((item) => ({
        ...item,
        id: ++current.nextId,
        order_id: current.head.id,
        material_id: item.material_id ?? item.materialId,
        quantity: Number(item.quantity),
      }));
    },
  };
  const query = jest.fn(async (sql, params = []) => {
    const text = sql.replace(/\s+/g, ' ').trim();
    const state = inTransaction ? current : committed;
    const isRead = text.startsWith('SELECT');
    if (isRead && text.includes('FROM ' + config.lines)) {
      events.push(text.includes('FOR SHARE') ? 'SHARE:lines' : 'READ:lines');
      if (text.includes('FOR UPDATE')) events.push('LOCK:lines');
      const rows = copy(state.rows);
      if (kind === 'purchase-requisition' && text.includes('JOIN materials')) {
        return [
          rows.map((row) => ({
            ...row,
            material_specs: '查询规格',
            resolved_supplier_id: 5,
            resolved_supplier_name: '查询供应商',
            resolved_unit_name: '个',
          })),
        ];
      }
      if (kind === 'purchase-order' && text.includes('GROUP BY')) {
        return [
          rows.map((row) => ({
            ...row,
            resolved_material_code: '查询编码',
            resolved_material_name: '查询名称',
            resolved_specification: '查询规格',
            resolved_unit_name: '个',
            effective_unit_id: 2,
            computed_unqualified_quantity: 999,
            computed_received_percentage: 0,
            computed_warehoused_percentage: 0,
            computed_pending_quantity: row.quantity,
          })),
        ];
      }
      if (kind === 'sales-order' && text.includes('JOIN materials')) {
        return [
          rows.map((row) => ({
            ...row,
            resolved_material_code: '查询编码',
            resolved_material_name: '查询名称',
            resolved_specification: '查询规格',
            resolved_unit_name: '个',
            resolved_stock_quantity: 999,
          })),
        ];
      }
      return [rows];
    }
    if (isRead && text.includes('FROM ' + config.head)) {
      events.push(text.includes('FOR SHARE') ? 'SHARE:head' : 'READ:head');
      if (text.includes('FOR UPDATE')) events.push('LOCK:head');
      if (store.missing) return [[]];
      const head = copy(state.head);
      if (store.interleave) {
        store.interleave = false;
        const edit = () => {
          committed.head.contract_code = '并发合同';
          committed.rows[0].quantity = 7;
        };
        if (inTransaction && text.includes('FOR SHARE')) {
          pendingWriter = edit;
          events.push('CONCURRENT:blocked');
        } else {
          edit();
          current = copy(committed);
        }
      }
      return [[head]];
    }
    if (isRead && (text.includes('FROM materials') || text.includes('FROM materials m'))) {
      return [[{ id: 1, code: 'M-1', name: '原物料', specs: '查询规格', unit_id: 2, unit: '个' }]];
    }
    if (isRead && text.includes('FROM sales_outbound')) {
      return [store.outbound ? [{ id: 77, outbound_no: 'OUT-77', status: 'draft' }] : []];
    }
    if (isRead && text.includes('FROM purchase_orders')) {
      return [store.linked ? [{ id: 77, status: 'draft' }] : []];
    }
    if (isRead) return [[]];

    events.push('WRITE:' + text.split(' ').slice(0, 3).join(' '));
    if (text.startsWith('UPDATE purchase_requisitions')) {
      Object.assign(state.head, {
        request_date: params[0],
        contract_code: params[1],
        remarks: params[2],
        real_name: params[3],
        status: 'draft',
      });
    } else if (text.startsWith('UPDATE purchase_orders')) {
      Object.assign(state.head, {
        order_date: params[0],
        supplier_id: params[1],
        supplier_name: params[2],
        contract_code: params[3],
        metal_symbol: params[4],
        metal_price: params[5],
        metal_price_source: params[6],
        metal_price_date: params[7],
        metal_price_scheme_id: params[8],
        expected_delivery_date: params[9],
        contact_person: params[10],
        contact_phone: params[11],
        total_amount: params[12],
        tax_rate: params[13],
        tax_amount: params[14],
        subtotal: params[15],
        remarks: params[16],
        requisition_id: params[17],
        requisition_number: params[18],
      });
    } else if (text.startsWith('UPDATE sales_orders SET status')) {
      state.head.status = params[0];
    } else if (text.startsWith('UPDATE sales_orders')) {
      Object.assign(state.head, {
        customer_id: params[0],
        contract_code: params[1],
        total_amount: params[2],
        tax_rate: params[3],
        tax_amount: params[4],
        subtotal: params[5],
        payment_terms: params[6],
        delivery_date: params[7],
        status: params[8],
        remarks: params[9],
      });
    } else if (text.startsWith('DELETE FROM ' + config.lines)) {
      state.rows = [];
    } else if (text.startsWith('INSERT INTO purchase_requisition_items')) {
      state.rows.push({
        id: ++state.nextId,
        requisition_id: params[0],
        material_id: params[1],
        material_code: params[2],
        material_name: params[3],
        specification: params[4],
        unit: params[5],
        unit_id: params[6],
        quantity: params[7],
      });
    } else if (text.startsWith('INSERT INTO sales_order_items')) {
      state.rows.push({
        id: ++state.nextId,
        order_id: params[0],
        material_id: params[1],
        quantity: params[2],
        unit_price: params[3],
        amount: params[4],
        tax_percent: params[5],
        remark: params[6],
        product_code: null,
        product_specs: null,
      });
    } else {
      throw new Error('Unexpected mutation: ' + text);
    }
    return [{ affectedRows: 1, insertId: state.nextId }];
  });
  connection.query = query;
  connection.execute = query;
  store.connection = connection;
  store.events = events;
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.query.mockImplementation(query);
  db.pool.execute.mockImplementation(query);
  db.pool.workbenchTestStore = store;
  return store;
}

const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const request = (body) => ({
  params: { id: '9' },
  body,
  user: { id: 8, username: 'tester', real_name: '测试用户' },
  userPermissions: ['purchase:orders:update', 'purchase:price:update', 'sales:orders:update'],
});
const data = (res) => res.json.mock.calls.at(-1)[0].data;
const status = (res) => res.status.mock.calls.at(-1)[0];
async function load(kind) {
  const res = response();
  await definitions[kind].get(request(), res);
  expect(status(res)).toBe(200);
  return copy(data(res));
}
async function save(kind, body) {
  const res = response();
  await definitions[kind].put(request(body), res);
  return res;
}
const writes = (events) => events.filter((event) => /^(WRITE|SIDE):/.test(event));
const setFollowUpSnapshot = (outcome, store) => {
  Object.defineProperty(outcome, 'workbenchRevisionSnapshot', {
    value: copy({ record: store.state.head, rows: store.state.rows }),
  });
};

beforeEach(() => jest.clearAllMocks());

describe('AI workbench order revisions use complete persistent snapshots', () => {
  test.each(kinds)(
    '%s GET hashes its raw persisted content before display lookups',
    async (kind) => {
      const store = createStore(kind);
      if (kind === 'purchase-order')
        store.change((state) => {
          state.rows[0].unqualified_quantity = 3;
        });
      const record = await load(kind);
      expect(record.workbenchRevision).toMatch(/^[0-9a-f]{64}$/);
      expect(record.workbenchRevision).toBe(
        buildWorkbenchRevision(kind, store.state.head, store.state.rows)
      );
      expect(store.events).toEqual(
        expect.arrayContaining(['BEGIN', 'SHARE:head', 'SHARE:lines', 'COMMIT'])
      );
      if (kind === 'purchase-requisition')
        expect(record.materials[0].specification).toBe('查询规格');
      if (kind === 'purchase-order') expect(record.items[0].unqualifiedQuantity).toBe(999);
    }
  );

  test.each(kinds)(
    '%s holds the same read snapshot when another writer arrives between SQL reads',
    async (kind) => {
      const store = createStore(kind);
      const original = copy(store.state);
      store.interleave = true;
      const record = await load(kind);
      expect(record.contractCode).toBe('原合同');
      expect(record[definitions[kind].rows][0].quantity).toBe(2);
      expect(record.workbenchRevision).toBe(
        buildWorkbenchRevision(kind, original.head, original.rows)
      );
      expect(store.events.indexOf('CONCURRENT:blocked')).toBeLessThan(
        store.events.indexOf('SHARE:lines')
      );
      expect(store.events.indexOf('COMMIT')).toBeLessThan(
        store.events.indexOf('CONCURRENT:committed')
      );
      expect(store.state.head.contract_code).toBe('并发合同');
      expect(store.state.rows[0].quantity).toBe(7);
    }
  );
});

describe('AI workbench order saves reject stale baselines atomically', () => {
  test.each(kinds.flatMap((kind) => [null, '', 'bad'].map((revision) => [kind, revision])))(
    '%s canonical invalid revision %p wins over a later valid snake alias',
    async (kind, revision) => {
      const store = createStore(kind);
      const record = await load(kind);
      const valid = record.workbenchRevision;
      record.workbenchRevision = revision;
      record.workbench_revision = valid;
      const before = store.events.length;
      const saved = await save(kind, record);
      expect(status(saved)).toBe(409);
      expect(writes(store.events.slice(before))).toEqual([]);
      expect(store.events.slice(before)).toContain('ROLLBACK');
    }
  );

  test.each(kinds.flatMap((kind) => ['status', 'missing'].map((change) => [kind, change])))(
    '%s stale %s is a conflict before any business mutation',
    async (kind, change) => {
      const store = createStore(kind);
      const record = await load(kind);
      if (change === 'missing') store.missing = true;
      else
        store.change((state) => {
          state.head.status =
            kind === 'purchase-requisition'
              ? 'completed'
              : kind === 'purchase-order'
                ? 'approved'
                : 'shipped';
        });
      const before = store.events.length;
      const saved = await save(kind, record);
      expect(status(saved)).toBe(409);
      expect(saved.json.mock.calls.at(-1)[0]).toMatchObject({ code: 'WORKBENCH_EDIT_CONFLICT' });
      expect(writes(store.events.slice(before))).toEqual([]);
      expect(store.events.slice(before)).toContain('ROLLBACK');
    }
  );

  test.each(kinds)('%s missing records retain legacy 404 without a revision', async (kind) => {
    const store = createStore(kind);
    const record = await load(kind);
    delete record.workbenchRevision;
    store.missing = true;
    const before = store.events.length;
    const saved = await save(kind, record);
    expect(status(saved)).toBe(404);
    expect(writes(store.events.slice(before))).toEqual([]);
    expect(store.events.slice(before)).toContain('ROLLBACK');
  });

  test.each(kinds.flatMap((kind) => ['quantity', 'header'].map((change) => [kind, change])))(
    '%s keeps the first client %s edit and rejects the second client old snapshot',
    async (kind, change) => {
      const store = createStore(kind);
      const first = await load(kind);
      const second = await load(kind);
      expect(first.workbenchRevision).toBe(second.workbenchRevision);
      if (change === 'quantity') first[definitions[kind].rows][0].quantity = 3;
      else first.contractCode = '先保存的合同';
      expect(status(await save(kind, first))).toBe(200);
      const committed = copy(store.state);
      const before = store.events.length;
      const old = await save(kind, second);
      expect(status(old)).toBe(409);
      expect(old.json.mock.calls.at(-1)[0]).toMatchObject({ code: 'WORKBENCH_EDIT_CONFLICT' });
      expect(writes(store.events.slice(before))).toEqual([]);
      expect(store.events.slice(before)).toContain('ROLLBACK');
      expect(store.state).toEqual(committed);
    }
  );

  test.each(kinds)(
    '%s normal update returns new persisted row IDs and a reusable current revision',
    async (kind) => {
      const store = createStore(kind);
      const record = await load(kind);
      const originalId = record[definitions[kind].rows][0].id;
      record[definitions[kind].rows][0].quantity = 3;
      const saved = await save(kind, record);
      expect(status(saved)).toBe(200);
      expect(data(saved).workbenchRevision).toBe(
        buildWorkbenchRevision(kind, store.state.head, store.state.rows)
      );
      const fresh = await load(kind);
      expect(fresh[definitions[kind].rows][0].id).not.toBe(originalId);
      expect(fresh.workbenchRevision).toBe(data(saved).workbenchRevision);
      fresh[definitions[kind].rows][0].quantity = 4;
      expect(status(await save(kind, fresh))).toBe(200);
      expect(store.state.rows[0].quantity).toBe(4);
    }
  );

  test.each(kinds)(
    '%s legacy clients without a revision retain their original edit rules',
    async (kind) => {
      const store = createStore(kind);
      const record = await load(kind);
      delete record.workbenchRevision;
      record[definitions[kind].rows][0].quantity = 5;
      const saved = await save(kind, record);
      expect(status(saved)).toBe(200);
      expect(store.state.rows[0].quantity).toBe(5);
    }
  );

  test.each(kinds)('%s accepts the snake_case revision alias', async (kind) => {
    createStore(kind);
    const record = await load(kind);
    record.workbench_revision = record.workbenchRevision;
    delete record.workbenchRevision;
    expect(status(await save(kind, record))).toBe(200);
  });

  test.each(
    kinds.flatMap((kind) => [null, '', 'bad', 'g'.repeat(64)].map((revision) => [kind, revision]))
  )('%s rejects an explicitly invalid revision %p without writes', async (kind, revision) => {
    const store = createStore(kind);
    const record = await load(kind);
    record.workbenchRevision = revision;
    const before = store.events.length;
    const saved = await save(kind, record);
    expect(status(saved)).toBe(409);
    expect(writes(store.events.slice(before))).toEqual([]);
    expect(store.events.slice(before)).toContain('ROLLBACK');
  });

  test('the direct purchase service guard checks the locked content before source quantity synchronization', async () => {
    const store = createStore('purchase-order');
    const record = await load('purchase-order');
    store.change((state) => {
      state.rows[0].quantity = 8;
    });
    await store.connection.beginTransaction();
    const before = store.events.length;
    await expect(
      PurchaseOrderService.validateOrderEditable(store.connection, '9', record.workbenchRevision)
    ).rejects.toMatchObject({ statusCode: 409, code: 'WORKBENCH_EDIT_CONFLICT' });
    expect(writes(store.events.slice(before))).toEqual([]);
    await store.connection.rollback();
  });

  test('an expired purchase baseline cannot synchronize source requisition quantities', async () => {
    const store = createStore('purchase-order');
    store.change((state) => {
      state.head.requisition_id = 4;
      state.head.requisition_number = 'PR-SOURCE';
    });
    const record = await load('purchase-order');
    store.change((state) => {
      state.head.remarks = '另一个客户的新备注';
    });
    const before = store.events.length;
    expect(status(await save('purchase-order', record))).toBe(409);
    expect(PurchaseOrderService.syncRequisitionQuantitiesForOrderEdit).not.toHaveBeenCalled();
    expect(writes(store.events.slice(before))).toEqual([]);
  });

  test('an expired inventory-backed sales baseline cannot release inventory or rebuild downstream documents', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    store.change((state) => {
      state.rows[0].quantity = 8;
    });
    const before = store.events.length;
    expect(status(await save('sales-order', record))).toBe(409);
    expect(reservation.releaseInventoryReservation).not.toHaveBeenCalled();
    expect(writes(store.events.slice(before))).toEqual([]);
  });
});

describe('AI workbench revisions preserve existing business guards and truthful saved snapshots', () => {
  test.each([
    ['purchase-requisition', 'linked'],
    ['purchase-order', 'approved'],
    ['sales-order', 'locked'],
    ['sales-order', 'outbound'],
    ['sales-order', 'shipped'],
  ])('%s keeps its existing %s business guard', async (kind, guard) => {
    const store = createStore(kind);
    if (guard === 'linked') store.linked = true;
    else if (guard === 'outbound') store.outbound = true;
    else
      store.change((state) => {
        if (guard === 'locked') state.head.is_locked = 1;
        else state.head.status = guard;
      });
    const record = await load(kind);
    const before = store.events.length;
    expect(status(await save(kind, record))).toBe(400);
    expect(writes(store.events.slice(before))).toEqual([]);
  });

  test.each([
    ['purchase-order', 0],
    ['sales-order', null],
    ['sales-order', '   '],
    ['sales-order', '\t\n'],
    ['sales-order', -1],
  ])('%s still rejects invalid price %p without writes', async (kind, price) => {
    const store = createStore(kind);
    const record = await load(kind);
    Object.assign(record.items[0], { price, unitPrice: price });
    const before = store.events.length;
    expect(status(await save(kind, record))).toBe(400);
    expect(writes(store.events.slice(before))).toEqual([]);
  });

  test('sales explicitly accepts a zero price through the real controller and DAO', async () => {
    const store = createStore('sales-order');
    const record = await load('sales-order');
    Object.assign(record.items[0], { price: 0, unitPrice: 0 });
    const saved = await save('sales-order', record);
    expect(status(saved)).toBe(200);
    expect(store.state.rows[0]).toMatchObject({ unit_price: 0, amount: 0 });
    expect(store.state.head.total_amount).toBe(0);
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
  });

  test('sales success revision uses persisted dates and workflow status, not unpersisted form aliases', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    record.orderDate = '2020-01-01';
    record.items[0].quantity = 3;
    const saved = await save('sales-order', record);
    expect(status(saved)).toBe(200);
    expect(data(saved).status).toBe('ready_to_ship');
    expect(data(saved).orderDate).toBe('2026-11-06');
    expect(data(saved)).not.toHaveProperty('workbenchRevisionSnapshot');
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
    expect((await load('sales-order')).workbenchRevision).toBe(data(saved).workbenchRevision);
  });
});

describe('sales order follow-up guards preserve the saved revision and final response content', () => {
  test('passes the newly saved DAO revision to fulfillment and returns its final committed snapshot', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    const requestRevision = record.workbenchRevision;
    record.items[0].quantity = 10;
    const statusWriter = jest.spyOn(SalesDao, 'updateSalesOrderStatus');
    let savedSnapshot;
    autoGenerateFollowUpDocuments.mockImplementationOnce(async (_id, _items, _user, outcome) => {
      savedSnapshot = copy(store.state);
      store.change((state) => {
        state.head.status = 'ready_to_ship';
      });
      outcome.status = 'completed';
      setFollowUpSnapshot(outcome, store);
      return 'ready_to_ship';
    });

    const saved = await save('sales-order', record);
    const persistedRevision = buildWorkbenchRevision(
      'sales-order',
      savedSnapshot.head,
      savedSnapshot.rows
    );
    expect(status(saved)).toBe(200);
    expect(persistedRevision).not.toBe(requestRevision);
    expect(autoGenerateFollowUpDocuments.mock.calls.at(-1)[4]).toEqual({
      workbenchRevision: persistedRevision,
    });
    expect(statusWriter).not.toHaveBeenCalled();
    expect(data(saved)).toMatchObject({
      status: 'ready_to_ship',
      followUp: { status: 'completed' },
    });
    expect(data(saved).items[0]).toMatchObject({ id: savedSnapshot.rows[0].id, quantity: 10 });
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
    expect(data(saved).followUp).not.toHaveProperty('workbenchRevisionSnapshot');
  });

  test('superseded fulfillment returns the concurrent current head and rows with their own revision', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    record.items[0].quantity = 10;
    const statusWriter = jest.spyOn(SalesDao, 'updateSalesOrderStatus');
    autoGenerateFollowUpDocuments.mockImplementationOnce(async (_id, _items, _user, outcome) => {
      store.change((state) => {
        Object.assign(state.head, {
          customer_id: 6,
          contract_code: '并发保存的新合同',
          remarks: '并发保存的新备注',
          status: 'partially_shipped',
          total_amount: 7,
          subtotal: 7,
          tax_amount: 0,
          tax_rate: 0,
        });
        state.rows = [
          {
            id: 902,
            order_id: 9,
            material_id: 2,
            product_code: 'CURRENT-2',
            product_specs: '并发新规格',
            quantity: 1,
            unit_price: 7,
            amount: 7,
            tax_percent: 0,
            remark: '并发新行备注',
          },
        ];
      });
      Object.assign(outcome, {
        status: 'superseded',
        code: 'FOLLOW_UP_SUPERSEDED',
        message: '订单已被再次修改，本次旧内容的备货已跳过。',
      });
      setFollowUpSnapshot(outcome, store);
      return store.state.head.status;
    });

    const saved = await save('sales-order', record);
    expect(status(saved)).toBe(200);
    expect(statusWriter).not.toHaveBeenCalled();
    expect(data(saved)).toMatchObject({
      customerId: 6,
      contractCode: '并发保存的新合同',
      remarks: '并发保存的新备注',
      status: 'partially_shipped',
      totalAmount: 7,
      followUp: { status: 'superseded', code: 'FOLLOW_UP_SUPERSEDED' },
    });
    expect(data(saved).items).toHaveLength(1);
    expect(data(saved).items[0]).toMatchObject({
      id: 902,
      materialId: 2,
      productCode: 'CURRENT-2',
      productSpecs: '并发新规格',
      quantity: 1,
      unitPrice: 7,
      amount: 7,
      remarks: '并发新行备注',
    });
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
    expect((await load('sales-order')).workbenchRevision).toBe(data(saved).workbenchRevision);
    expect(saved.json.mock.calls.at(-1)[0].message).toBe(data(saved).followUp.message);
  });

  test('a failed business follow-up returns the shortage state committed by the guarded service', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    record.items[0].quantity = 3;
    const statusWriter = jest.spyOn(SalesDao, 'updateSalesOrderStatus');
    autoGenerateFollowUpDocuments.mockImplementationOnce(async (_id, _items, _user, outcome) => {
      store.change((state) => {
        state.head.status = 'shortage';
      });
      Object.assign(outcome, {
        status: 'failed',
        code: 'FOLLOW_UP_GENERATION_FAILED',
        message: '订单已保存，但备货处理失败：缺少 BOM。',
      });
      setFollowUpSnapshot(outcome, store);
      return 'shortage';
    });

    const saved = await save('sales-order', record);
    expect(status(saved)).toBe(200);
    expect(statusWriter).not.toHaveBeenCalled();
    expect(data(saved)).toMatchObject({
      status: 'shortage',
      followUp: { status: 'failed', code: 'FOLLOW_UP_GENERATION_FAILED' },
    });
    expect(data(saved).items[0].quantity).toBe(3);
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
    expect(saved.json.mock.calls.at(-1)[0].message).toBe(data(saved).followUp.message);
  });

  test.each(['failed-return', 'throw', 'completed-without-snapshot'])(
    '%s without a committed follow-up snapshot preserves the first saved state and token',
    async (failure) => {
      const store = createStore('sales-order');
      store.change((state) => {
        state.head.status = 'confirmed';
      });
      const record = await load('sales-order');
      record.items[0].quantity = 3;
      const statusWriter = jest.spyOn(SalesDao, 'updateSalesOrderStatus');
      autoGenerateFollowUpDocuments.mockImplementationOnce(async (_id, _items, _user, outcome) => {
        if (failure === 'throw') throw new Error('备货事务连接失败');
        Object.assign(
          outcome,
          failure === 'failed-return'
            ? {
                status: 'failed',
                code: 'FOLLOW_UP_GENERATION_FAILED',
                message: '订单已保存，但备货事务未能完成。',
              }
            : { status: 'completed' }
        );
        return failure === 'failed-return' ? null : 'ready_to_ship';
      });

      const saved = await save('sales-order', record);
      expect(status(saved)).toBe(200);
      expect(statusWriter).not.toHaveBeenCalled();
      expect(data(saved)).toMatchObject({
        status: 'confirmed',
        followUp: { status: 'failed', code: 'FOLLOW_UP_GENERATION_FAILED' },
      });
      expect(data(saved).items[0].quantity).toBe(3);
      expect(store.state.head.status).toBe('confirmed');
      expect(data(saved).workbenchRevision).toBe(
        buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
      );
      expect(saved.json.mock.calls.at(-1)[0].message).toBe(data(saved).followUp.message);
    }
  );

  test('superseded fulfillment with a deleted current order does not overwrite the saved state outside its lock', async () => {
    const store = createStore('sales-order');
    store.change((state) => {
      state.head.status = 'confirmed';
    });
    const record = await load('sales-order');
    const statusWriter = jest.spyOn(SalesDao, 'updateSalesOrderStatus');
    autoGenerateFollowUpDocuments.mockImplementationOnce(async (_id, _items, _user, outcome) => {
      store.missing = true;
      Object.assign(outcome, {
        status: 'superseded',
        code: 'FOLLOW_UP_SUPERSEDED',
        message: '订单已不存在，本次旧内容的备货已跳过。',
      });
      Object.defineProperty(outcome, 'workbenchRevisionSnapshot', {
        value: { record: null, rows: [] },
      });
      return null;
    });

    const saved = await save('sales-order', record);
    expect(status(saved)).toBe(200);
    expect(statusWriter).not.toHaveBeenCalled();
    expect(data(saved)).toMatchObject({ status: 'confirmed', followUp: { status: 'superseded' } });
    expect(data(saved).workbenchRevision).toBe(
      buildWorkbenchRevision('sales-order', store.state.head, store.state.rows)
    );
    expect(saved.json.mock.calls.at(-1)[0].message).toBe(data(saved).followUp.message);
  });
});

describe('sales order revision aliases preserve original property precedence', () => {
  test('accepts a nested legacy order revision when neither top-level alias is present', async () => {
    createStore('sales-order');
    const record = await load('sales-order');
    const { items, ...order } = record;
    expect(status(await save('sales-order', { order, items }))).toBe(200);
  });

  test.each([null, '', 'bad'])(
    'invalid top-level canonical revision %p takes precedence over a valid nested revision',
    async (revision) => {
      const store = createStore('sales-order');
      const record = await load('sales-order');
      const { items, ...order } = record;
      const before = store.events.length;
      const saved = await save('sales-order', { workbenchRevision: revision, order, items });
      expect(status(saved)).toBe(409);
      expect(writes(store.events.slice(before))).toEqual([]);
    }
  );

  test('an explicitly invalid top-level snake alias takes precedence over a valid nested canonical revision', async () => {
    const store = createStore('sales-order');
    const record = await load('sales-order');
    const { items, ...order } = record;
    const before = store.events.length;
    const saved = await save('sales-order', { workbench_revision: null, order, items });
    expect(status(saved)).toBe(409);
    expect(writes(store.events.slice(before))).toEqual([]);
  });

  test('an explicitly invalid nested canonical revision takes precedence over a valid nested snake alias', async () => {
    const store = createStore('sales-order');
    const record = await load('sales-order');
    const { items, ...order } = record;
    order.workbench_revision = order.workbenchRevision;
    order.workbenchRevision = null;
    const before = store.events.length;
    const saved = await save('sales-order', { order, items });
    expect(status(saved)).toBe(409);
    expect(writes(store.events.slice(before))).toEqual([]);
  });
});
