jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  pool: { getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/config/financeConfig', () => ({
  financeConfig: { get: jest.fn((_key, fallback) => fallback) },
}));
jest.mock('../../src/services/customerService', () => ({}));
jest.mock('../../src/services/InventoryReservationService', () => ({
  getAvailableStock: jest.fn(),
  reserveInventoryForOrder: jest.fn(),
}));
jest.mock('../../src/services/business/PackingListService', () => ({}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));
jest.mock('../../src/repositories/TaskRepository', () => ({
  resolveProductionGroup: jest.fn(async () => ({ departmentId: 1 })),
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generatePlanCode: jest.fn(), generatePurchaseRequisitionCode: jest.fn() },
}));
jest.mock('../../src/services/business/SalesReturnEligibilityService', () => ({
  validationError: (message) => new Error(message),
}));
jest.mock('../../src/services/business/SalesOutboundValuationService', () => ({}));
// Application teardown remains disconnected from database/Redis resources.
jest.mock('../../src/services/cache/CacheManager', () => ({ clear: jest.fn() }));
jest.mock('../../src/database/ConnectionPoolFactory', () => ({ closeAll: jest.fn() }));
jest.mock('../../src/config/redisClient', () => ({ closeRedis: jest.fn() }));

const db = require('../../src/config/db');
const reservation = require('../../src/services/InventoryReservationService');
const links = require('../../src/services/business/DocumentLinkService');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const SalesDao = require('../../src/database/salesDao');
const {
  buildWorkbenchRevision,
  assertWorkbenchRevision,
} = require('../../src/utils/workbenchRevision');
const {
  autoGenerateFollowUpDocuments,
} = require('../../src/controllers/business/sales/salesExchangeController');
const {
  SALES_ORDER_COLUMNS,
  SALES_ORDER_ITEMS_COLUMNS,
} = require('../../src/utils/sales/salesSqlColumns');

const ORDER_ID = 42;
const actor = { id: 8, username: 'seller', real_name: 'Seller' };
const copy = (value) => structuredClone(value);
let store;

function row(materialId, quantity, id = 101) {
  return {
    id,
    order_id: ORDER_ID,
    material_id: materialId,
    quantity,
    unit_price: 2,
    amount: Number(quantity) * 2,
    tax_percent: 0,
    remark: '已保存明细',
  };
}

function transactionStore() {
  let state = {
    head: {
      id: ORDER_ID,
      order_no: 'SO-42',
      customer_id: 10,
      contract_code: 'C42',
      status: 'draft',
      is_locked: 0,
      total_amount: 10,
      subtotal: 10,
      tax_amount: 0,
      tax_rate: 0,
      payment_terms: '现结',
      delivery_date: '2026-11-10',
      remarks: '已保存订单',
      created_by: actor.id,
      created_at: '2026-11-06T01:02:03Z',
      updated_at: '2026-11-06T01:02:03Z',
      deleted_at: null,
    },
    rows: [row(1, 5)],
    plans: [],
    requirements: [],
    requisitions: [],
    reqItems: [],
    links: [],
    reservations: [],
  };
  let committed = copy(state);
  let sequence = 1000;
  const savepoints = new Map();
  const materialInfo = new Map([
    [1, { id: 1, code: 'P1', name: '自产产品甲', source_type: 'internal', location_id: 1 }],
    [2, { id: 2, code: 'P2', name: '自产产品乙', source_type: 'internal', location_id: 1 }],
    [3, { id: 3, code: 'P3', name: '外购零件', source_type: 'external', location_id: 1 }],
  ]);
  const events = [];
  const faults = {};
  const missingBom = new Set();
  const stock = new Map();
  const execute = jest.fn(async (sql, params = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    events.push(normalized);
    const failure = faults.query?.(normalized, params);
    if (failure) throw failure;
    if (normalized.startsWith('SAVEPOINT ')) {
      savepoints.set(normalized.slice(10), copy(state));
      return [[]];
    }
    if (normalized.startsWith('ROLLBACK TO SAVEPOINT ')) {
      const saved = savepoints.get(normalized.slice(22));
      if (!saved) throw new Error('测试事务保存点已丢失');
      state = copy(saved);
      return [[]];
    }
    if (normalized.startsWith('RELEASE SAVEPOINT ')) {
      savepoints.delete(normalized.slice(18));
      return [[]];
    }
    if (
      normalized.startsWith('SELECT ') &&
      normalized.includes('FROM sales_orders') &&
      normalized.includes('customer_id')
    ) {
      const exists =
        state.head &&
        state.head.id === Number(params[0]) &&
        (!normalized.includes('deleted_at IS NULL') || !state.head.deleted_at);
      return [exists ? [copy(state.head)] : []];
    }
    if (
      normalized.startsWith('SELECT ') &&
      normalized.includes('FROM sales_order_items') &&
      normalized.includes('discount_percent')
    ) {
      return [
        copy(state.rows.filter((item) => item.order_id === Number(params[0]))).sort(
          (left, right) => left.id - right.id
        ),
      ];
    }
    if (normalized.startsWith('SELECT order_no')) {
      return [state.head && !state.head.deleted_at ? [copy(state.head)] : []];
    }
    if (normalized.includes('FROM materials m LEFT JOIN material_sources')) {
      const material = materialInfo.get(Number(params[0]));
      return [material ? [copy(material)] : []];
    }
    if (normalized.startsWith('SELECT COALESCE(SUM(quantity)')) {
      return [[{ current_stock: stock.get(Number(params[0])) || 0 }]];
    }
    if (normalized.startsWith('UPDATE sales_orders SET customer_id')) {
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
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('UPDATE sales_orders SET status')) {
      if (!state.head || state.head.deleted_at) return [{ affectedRows: 0 }];
      state.head.status = params[0];
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('DELETE FROM sales_order_items')) {
      state.rows = state.rows.filter((item) => item.order_id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('INSERT INTO sales_order_items')) {
      const id = ++sequence;
      state.rows.push({
        id,
        order_id: Number(params[0]),
        material_id: Number(params[1]),
        quantity: params[2],
        unit_price: params[3],
        amount: params[4],
        tax_percent: params[5],
        remark: params[6],
      });
      return [{ insertId: id }];
    }
    if (normalized.includes('FROM production_plans')) {
      return [copy(state.plans.filter((plan) => plan.productId === Number(params[0])))];
    }
    if (normalized.includes('FROM production_plan_materials')) {
      return [copy(state.requirements.filter((item) => item.planId === Number(params[0])))];
    }
    if (normalized.includes('FROM bom_masters')) {
      return [missingBom.has(Number(params[0])) ? [] : [{ id: Number(params[0]) + 100 }]];
    }
    if (normalized.startsWith('SELECT code, name FROM materials')) {
      const material = materialInfo.get(Number(params[0]));
      return [material ? [copy(material)] : []];
    }
    if (normalized.includes('FROM bom_details')) {
      return [[{ material_id: 99, quantity: 2, stock_quantity: 0 }]];
    }
    if (normalized.includes('FROM purchase_requisition_items')) return [[]];
    if (normalized.startsWith('SELECT m.specs')) {
      return [[{ specs: '真实物料规格', unit_id: 1, unit_name: '件' }]];
    }
    if (normalized.startsWith('INSERT INTO production_plans')) {
      const id = ++sequence;
      state.plans.push({
        id,
        code: params[0],
        productId: params[2],
        quantity: params[3],
        status: params[6],
      });
      return [{ insertId: id }];
    }
    if (normalized.startsWith('INSERT INTO production_plan_materials')) {
      state.requirements.push({
        id: ++sequence,
        planId: params[0],
        materialId: params[1],
        quantity: params[2],
      });
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('INSERT INTO purchase_requisitions')) {
      const id = ++sequence;
      state.requisitions.push({ id, number: params[0] });
      return [{ insertId: id }];
    }
    if (normalized.startsWith('INSERT INTO purchase_requisition_items')) {
      state.reqItems.push({ requisitionId: params[0], materialId: params[1], quantity: params[7] });
      return [{ affectedRows: 1 }];
    }
    throw new Error('Unexpected isolated query: ' + normalized);
  });
  const connection = {
    execute,
    query: execute,
    beginTransaction: jest.fn(async () => {
      events.push('BEGIN');
      if (faults.begin) throw faults.begin;
      state = copy(committed);
      savepoints.clear();
    }),
    commit: jest.fn(async () => {
      events.push('COMMIT');
      if (faults.commit) throw faults.commit;
      committed = copy(state);
    }),
    rollback: jest.fn(async () => {
      events.push('ROLLBACK');
      if (faults.rollback) throw faults.rollback;
      state = copy(committed);
    }),
    release: jest.fn(() => {
      events.push('RELEASE_CONNECTION');
    }),
  };
  return {
    connection,
    events,
    faults,
    missingBom,
    stock,
    materialInfo,
    get state() {
      return state;
    },
    get committed() {
      return committed;
    },
    seedRows(rows) {
      state.rows = copy(rows);
      committed = copy(state);
    },
    seedHead(changes) {
      state.head = changes === null ? null : { ...state.head, ...changes };
      committed = copy(state);
    },
  };
}

function revision() {
  return buildWorkbenchRevision('sales-order', store.committed.head, store.committed.rows);
}

async function guarded(expected = revision(), incomingItems = [{ material_id: 2, quantity: 999 }]) {
  const outcome = {};
  const status = await autoGenerateFollowUpDocuments(ORDER_ID, incomingItems, actor, outcome, {
    workbenchRevision: expected,
  });
  return { status, outcome };
}

function expectActualSnapshot(outcome) {
  expect(outcome.workbenchRevisionSnapshot).toEqual({
    record: store.committed.head,
    rows: store.committed.rows,
  });
  expect(Object.getOwnPropertyDescriptor(outcome, 'workbenchRevisionSnapshot').enumerable).toBe(
    false
  );
  expect(JSON.stringify(outcome)).not.toContain('workbenchRevisionSnapshot');
  const snapshot = outcome.workbenchRevisionSnapshot;
  if (snapshot.record) {
    expect(buildWorkbenchRevision('sales-order', snapshot.record, snapshot.rows)).toBe(revision());
  }
}

function expectNoBusinessEffects() {
  expect(store.committed.plans).toEqual([]);
  expect(store.committed.requirements).toEqual([]);
  expect(store.committed.requisitions).toEqual([]);
  expect(store.committed.reqItems).toEqual([]);
  expect(store.committed.links).toEqual([]);
  expect(store.committed.reservations).toEqual([]);
}

function expectSupersededWithoutWrites(before, outcome) {
  expect(outcome).toMatchObject({ status: 'superseded', code: 'FOLLOW_UP_SUPERSEDED' });
  expect(store.committed).toEqual(before);
  expect(
    store.events.filter((event) => /^(?:UPDATE|INSERT|DELETE|SAVEPOINT)\b/.test(event))
  ).toEqual([]);
  expect(reservation.getAvailableStock).not.toHaveBeenCalled();
  expect(reservation.reserveInventoryForOrder).not.toHaveBeenCalled();
  expect(CodeGenerators.generatePlanCode).not.toHaveBeenCalled();
  expect(CodeGenerators.generatePurchaseRequisitionCode).not.toHaveBeenCalled();
  expect(links.createLink).not.toHaveBeenCalled();
  expect(db.query).not.toHaveBeenCalled();
  expectActualSnapshot(outcome);
}

beforeEach(() => {
  jest.clearAllMocks();
  store = transactionStore();
  db.pool.getConnection.mockReset().mockResolvedValue(store.connection);
  db.query.mockReset().mockImplementation(async (sql, params) => {
    if (sql.includes('FROM materials')) {
      const material = store.materialInfo.get(Number(params[0]));
      return { rows: material ? [copy(material)] : [] };
    }
    return { rows: [{ current_stock: store.stock.get(Number(params[0])) || 0 }] };
  });
  reservation.getAvailableStock
    .mockReset()
    .mockImplementation(async (materialId, _locationId, connection) => {
      expect([store.connection, db.pool]).toContain(connection);
      return store.stock.get(Number(materialId)) || 0;
    });
  reservation.reserveInventoryForOrder
    .mockReset()
    .mockImplementation(async (_id, _number, items, _actor, connection) => {
      expect(connection).toBe(store.connection);
      store.events.push('SIDE:inventory-reserve');
      store.state.reservations.push(
        ...items.map((item) => ({ materialId: item.material_id, quantity: item.quantity }))
      );
      if (store.reserveError) throw store.reserveError;
      return { fullSuccess: !store.partialReservation };
    });
  CodeGenerators.generatePlanCode
    .mockReset()
    .mockImplementation(async () => 'PP-' + (store.state.plans.length + 1));
  CodeGenerators.generatePurchaseRequisitionCode.mockReset().mockResolvedValue('PR-1');
  links.createLink.mockReset().mockImplementation(async (link, connection) => {
    expect(connection).toBe(store.connection);
    if (link.target_type === store.failLinkType) throw new Error('来源链接写入失败');
    store.state.links.push(copy(link));
  });
});

describe('guarded sales follow-up serializes against the actual saved revision', () => {
  test('two valid committed DAO saves supersede the first follow-up with zero side effects', async () => {
    const save = async (items, expected) => {
      const connection = store.connection;
      await connection.beginTransaction();
      const [records] = await connection.execute(
        `SELECT ${SALES_ORDER_COLUMNS} FROM sales_orders WHERE id = ? FOR UPDATE`,
        [ORDER_ID]
      );
      const [rows] = await connection.execute(
        `SELECT ${SALES_ORDER_ITEMS_COLUMNS} FROM sales_order_items WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [ORDER_ID]
      );
      assertWorkbenchRevision('sales-order', expected, records[0], rows);
      const saved = await SalesDao.updateSalesOrder(ORDER_ID, { ...records[0] }, items, connection);
      await connection.commit();
      connection.release();
      return saved;
    };
    const firstItems = [{ material_id: 1, quantity: 10, unit_price: 2, tax_percent: 0 }];
    const first = await save(firstItems, revision());
    const second = await save(
      [{ material_id: 3, quantity: 1, unit_price: 2, tax_percent: 0 }],
      first.workbenchRevision
    );
    expect(first.workbenchRevision).not.toBe(second.workbenchRevision);
    const before = copy(store.committed);
    store.events.length = 0;
    const { status, outcome } = await guarded(first.workbenchRevision, firstItems);
    expect(status).toBe('draft');
    expectSupersededWithoutWrites(before, outcome);
    expect(outcome.workbenchRevisionSnapshot.rows[0]).toMatchObject({
      material_id: 3,
      quantity: 1,
    });
    expectActualSnapshot(outcome);
    expect(store.connection.commit).toHaveBeenCalledTimes(3);
  });

  test.each(['quantity', 'new line id', 'status', 'lock'])(
    'a same-second %s change invalidates an old follow-up before classification',
    async (kind) => {
      const expected = revision();
      if (kind === 'quantity') store.seedRows([{ ...store.committed.rows[0], quantity: 6 }]);
      if (kind === 'new line id') store.seedRows([{ ...store.committed.rows[0], id: 102 }]);
      if (kind === 'status') store.seedHead({ status: 'cancelled' });
      if (kind === 'lock') store.seedHead({ is_locked: 1, locked_by: 9 });
      const before = copy(store.committed);
      expect(before.head.updated_at).toBe('2026-11-06T01:02:03Z');
      const { status, outcome } = await guarded(expected);
      expect(status).toBe(before.head.status);
      expectSupersededWithoutWrites(before, outcome);
    }
  );

  test.each([null, '', 'invalid', '0'.repeat(64)])(
    'an explicit invalid revision %p cannot generate documents',
    async (expected) => {
      const before = copy(store.committed);
      const { outcome } = await guarded(expected);
      expectSupersededWithoutWrites(before, outcome);
    }
  );

  test.each(['missing', 'deleted'])(
    'a %s saved order is superseded without status fallback',
    async (kind) => {
      const expected = revision();
      store.seedHead(kind === 'missing' ? null : { deleted_at: '2026-11-06' });
      const before = copy(store.committed);
      const { status, outcome } = await guarded(expected);
      expect(status).toBeNull();
      expect(outcome.workbenchRevisionSnapshot).toEqual({ record: null, rows: before.rows });
      expect(outcome.status).toBe('superseded');
      expect(store.committed).toEqual(before);
      expect(store.events.filter((event) => /^(?:UPDATE|INSERT|DELETE)\b/.test(event))).toEqual([]);
      expect(reservation.reserveInventoryForOrder).not.toHaveBeenCalled();
    }
  );
});

describe('guarded follow-up derives demand from complete locked rows', () => {
  test('internal demand creates its plan, BOM requirements and link with one locked status', async () => {
    const { status, outcome } = await guarded();
    expect(status).toBe('in_production');
    expect(outcome).toEqual({ status: 'completed' });
    expect(store.committed.plans).toMatchObject([{ productId: 1, quantity: 5 }]);
    expect(store.committed.requirements).toMatchObject([{ quantity: 10 }]);
    expect(store.committed.links).toMatchObject([
      { source_id: ORDER_ID, target_type: 'production_plan' },
    ]);
    expect(store.committed.head.status).toBe(status);
    expectActualSnapshot(outcome);
    expect(db.pool.getConnection).toHaveBeenCalledTimes(1);
    expect(db.query).not.toHaveBeenCalled();
    expect(reservation.getAvailableStock).toHaveBeenCalledWith(1, 1, store.connection);
    const firstWrite = store.events.findIndex((event) => /^(?:INSERT|UPDATE|DELETE)\b/.test(event));
    expect(store.events.slice(0, firstWrite)).toContain(
      `SELECT ${SALES_ORDER_COLUMNS} FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE`
    );
    expect(store.events.slice(0, firstWrite)).toContain(
      `SELECT ${SALES_ORDER_ITEMS_COLUMNS} FROM sales_order_items WHERE order_id = ? ORDER BY id FOR UPDATE`
    );
    expect(store.events.slice(0, firstWrite)).toContain('SAVEPOINT sales_workbench_follow_up');
  });

  test('external demand creates a real purchase line and in-procurement status', async () => {
    store.seedRows([row(3, 3)]);
    const { status, outcome } = await guarded();
    expect(status).toBe('in_procurement');
    expect(store.committed.plans).toEqual([]);
    expect(store.committed.reqItems).toMatchObject([{ materialId: 3, quantity: 3 }]);
    expect(store.committed.links).toMatchObject([
      { source_id: ORDER_ID, target_type: 'purchase_requisition' },
    ]);
    expectActualSnapshot(outcome);
  });

  test('mixed demand commits both downstream kinds with the original production priority', async () => {
    store.seedRows([row(1, 5), row(3, 3, 102)]);
    const { status, outcome } = await guarded();
    expect(status).toBe('in_production');
    expect(store.committed.plans).toHaveLength(1);
    expect(store.committed.reqItems).toHaveLength(1);
    expect(store.committed.links.map((link) => link.target_type).sort()).toEqual([
      'production_plan',
      'purchase_requisition',
    ]);
    expectActualSnapshot(outcome);
  });

  test('sufficient stock reserves raw persisted rows rather than the caller stale item list', async () => {
    store.stock.set(1, 100);
    const input = Object.freeze([{ material_id: 2, quantity: 999 }]);
    const beforeRows = copy(store.committed.rows);
    const { status, outcome } = await guarded(revision(), input);
    expect(status).toBe('ready_to_ship');
    expect(reservation.reserveInventoryForOrder).toHaveBeenCalledWith(
      ORDER_ID,
      'SO-42',
      beforeRows,
      actor.id,
      store.connection
    );
    expect(store.committed.reservations).toEqual([{ materialId: 1, quantity: 5 }]);
    expect(store.committed.rows).toEqual(beforeRows);
    expect(store.committed.plans).toEqual([]);
    expect(store.committed.reqItems).toEqual([]);
    expectActualSnapshot(outcome);
  });

  test.each([1, 3])(
    'repeated material %s rows 8+8 with available 10 produce one shortage of 6',
    async (materialId) => {
      store.seedRows([row(materialId, 8), row(String(materialId), '8.0000', 102)]);
      store.stock.set(materialId, 10);
      const beforeRows = copy(store.committed.rows);
      const { status, outcome } = await guarded();
      if (materialId === 1) {
        expect(status).toBe('in_production');
        expect(store.committed.plans).toMatchObject([{ productId: 1, quantity: 6 }]);
        expect(store.committed.requirements).toMatchObject([{ quantity: 12 }]);
        expect(store.committed.plans).toHaveLength(1);
      } else {
        expect(status).toBe('in_procurement');
        expect(store.committed.reqItems).toEqual([
          { requisitionId: store.committed.requisitions[0].id, materialId: 3, quantity: 6 },
        ]);
      }
      expect(reservation.getAvailableStock).toHaveBeenCalledTimes(1);
      expect(reservation.reserveInventoryForOrder).not.toHaveBeenCalled();
      expect(store.committed.rows).toEqual(beforeRows);
      expectActualSnapshot(outcome);
    }
  );

  test('fractional duplicate rows retain the exact 0.2 shortage', async () => {
    store.seedRows([row(1, '0.10'), row(1, '0.20', 102)]);
    store.stock.set(1, 0.1);
    const { outcome } = await guarded();
    expect(store.committed.plans[0].quantity).toBe(0.2);
    expect(store.committed.requirements[0].quantity).toBe(0.4);
    expectActualSnapshot(outcome);
  });

  test('a partial reservation keeps a genuine shortage outcome without claiming readiness', async () => {
    store.stock.set(1, 100);
    store.partialReservation = true;
    const { status, outcome } = await guarded();
    expect(status).toBe('shortage');
    expect(outcome.status).toBe('completed');
    expect(store.committed.head.status).toBe('shortage');
    expectActualSnapshot(outcome);
  });
});

describe('guarded failure recovery retains head locks across a business rollback', () => {
  test('a later missing BOM rolls back earlier plans/links and writes shortage under the retained lock', async () => {
    store.seedRows([row(1, 5), row(2, 5, 102), row(3, 3, 103)]);
    const beforeRows = copy(store.committed.rows);
    store.missingBom.add(2);
    const { status, outcome } = await guarded();
    expect(status).toBe('shortage');
    expect(outcome).toMatchObject({ status: 'failed', code: 'FOLLOW_UP_GENERATION_FAILED' });
    expect(outcome.message).toContain('BOM');
    expectNoBusinessEffects();
    expect(store.committed.rows).toEqual(beforeRows);
    expect(store.committed.head).toMatchObject({ status: 'shortage', remarks: '已保存订单' });
    const rollbackIndex = store.events.indexOf('ROLLBACK TO SAVEPOINT sales_workbench_follow_up');
    const statusIndex = store.events.findIndex((event) =>
      event.startsWith('UPDATE sales_orders SET status')
    );
    expect(rollbackIndex).toBeGreaterThan(-1);
    expect(statusIndex).toBeGreaterThan(rollbackIndex);
    expect(store.events.slice(0, statusIndex)).not.toContain('COMMIT');
    expect(store.connection.rollback).not.toHaveBeenCalled();
    expect(store.connection.commit).toHaveBeenCalledTimes(1);
    expectActualSnapshot(outcome);
  });

  test('a late procurement link failure discards the earlier production chain as well', async () => {
    store.seedRows([row(1, 5), row(3, 3, 102)]);
    store.failLinkType = 'purchase_requisition';
    const { status, outcome } = await guarded();
    expect(status).toBe('shortage');
    expect(outcome.message).toContain('来源链接');
    expectNoBusinessEffects();
    expectActualSnapshot(outcome);
  });

  test('a reservation exception removes its partial rows before committing shortage', async () => {
    store.stock.set(1, 100);
    store.reserveError = new Error('库存预留中断');
    const { status, outcome } = await guarded();
    expect(status).toBe('shortage');
    expect(outcome.message).toContain('库存预留');
    expectNoBusinessEffects();
    expectActualSnapshot(outcome);
  });

  test.each(['empty', 'zero quantity', 'missing material'])(
    'invalid persisted %s demand cannot become ready to ship',
    async (kind) => {
      if (kind === 'empty') store.seedRows([]);
      if (kind === 'zero quantity') store.seedRows([row(1, 0)]);
      if (kind === 'missing material') store.seedRows([row(999, 1)]);
      const { status, outcome } = await guarded();
      expect(status).toBe('shortage');
      expect(outcome.status).toBe('failed');
      expectNoBusinessEffects();
      expectActualSnapshot(outcome);
    }
  );
});

describe('infrastructure errors cannot fall back to an unconditional status write', () => {
  test('connection acquisition failure is explicit and has no guessed snapshot', async () => {
    db.pool.getConnection.mockRejectedValueOnce(new Error('连接不可用'));
    const before = copy(store.committed);
    const { status, outcome } = await guarded();
    expect(status).toBeNull();
    expect(outcome).toMatchObject({ status: 'failed', code: 'FOLLOW_UP_GENERATION_FAILED' });
    expect(outcome.workbenchRevisionSnapshot).toBeUndefined();
    expect(store.committed).toEqual(before);
    expect(store.connection.release).not.toHaveBeenCalled();
  });

  test.each(['begin', 'head read', 'status write', 'final read', 'commit'])(
    '%s failure rolls back only the follow-up transaction and keeps the first saved order',
    async (kind) => {
      const before = copy(store.committed);
      if (kind === 'begin') store.faults.begin = new Error('启动事务失败');
      if (kind === 'commit') store.faults.commit = new Error('提交失败');
      let headReads = 0;
      store.faults.query = (sql) => {
        if (sql.startsWith(`SELECT ${SALES_ORDER_COLUMNS} FROM sales_orders`)) {
          headReads += 1;
          if (kind === 'head read' || (kind === 'final read' && headReads === 2))
            return new Error('锁内读取失败');
        }
        if (kind === 'status write' && sql.startsWith('UPDATE sales_orders SET status'))
          return new Error('状态写入失败');
        return null;
      };
      const { status, outcome } = await guarded();
      expect(status).toBeNull();
      expect(outcome.status).toBe('failed');
      expect(outcome.workbenchRevisionSnapshot).toBeUndefined();
      expect(store.committed).toEqual(before);
      expect(store.connection.release).toHaveBeenCalledTimes(1);
      expect(db.pool.getConnection).toHaveBeenCalledTimes(1);
      expect(db.query).not.toHaveBeenCalled();
      if (kind === 'begin') expect(store.connection.rollback).not.toHaveBeenCalled();
      else expect(store.connection.rollback).toHaveBeenCalledTimes(1);
    }
  );

  test('losing the savepoint prevents a later shortage write after the head lock is lost', async () => {
    const before = copy(store.committed);
    store.faults.query = (sql) =>
      sql.includes('FROM materials m LEFT JOIN material_sources') ||
      sql.startsWith('ROLLBACK TO SAVEPOINT')
        ? new Error('连接已断开，保存点不可用')
        : null;
    const { status, outcome } = await guarded();
    expect(status).toBeNull();
    expect(outcome.status).toBe('failed');
    expect(outcome.workbenchRevisionSnapshot).toBeUndefined();
    expect(
      store.events.filter((event) => event.startsWith('UPDATE sales_orders SET status'))
    ).toEqual([]);
    expect(store.committed).toEqual(before);
    expect(store.connection.rollback).toHaveBeenCalledTimes(1);
  });
});

test.each([{}, { workbenchRevision: undefined }])(
  'legacy callers without a revision retain their four-argument workflow (%j)',
  async (options) => {
    const outcome = {};
    const status = await autoGenerateFollowUpDocuments(
      ORDER_ID,
      [row(1, 5)],
      actor,
      outcome,
      options
    );
    expect(status).toBe('in_production');
    expect(outcome).toEqual({ status: 'completed' });
    expect(outcome.workbenchRevisionSnapshot).toBeUndefined();
    expect(db.query).toHaveBeenCalled();
    expect(
      store.events.some((event) => event.startsWith(`SELECT ${SALES_ORDER_COLUMNS} FROM sales_orders`))
    ).toBe(false);
    expect(store.events.some((event) => event.startsWith('UPDATE sales_orders SET status'))).toBe(
      false
    );
    expect(store.committed.head.status).toBe('draft');
  }
);
