const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const purchaseValidation = require('../../src/utils/purchase/purchaseValidation');
const migration = require('../../migrations/20261030000001_add_purchase_arrival_requests');

const response = {
  success(res, data) {
    Object.assign(res, { status: 200, data });
    return res;
  },
  error(res, message, code, status) {
    Object.assign(res, { status, message, code });
    return res;
  },
};

// Exercise the actual arrival service and controller without importing the
// application's database or unrelated service initialization.
function load(file, replacements = {}) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
  const requireDependency = (name) => {
    for (const [suffix, value] of Object.entries(replacements)) {
      if (name.endsWith(suffix)) return value;
    }
    if (name === 'node:crypto') return require(name);
    if (name.endsWith('/purchaseValidation')) return purchaseValidation;
    if (name.endsWith('/dateUtils')) return { currentDateString: () => '2026-10-30' };
    if (name.endsWith('/responseHandler')) return { ResponseHandler: response };
    if (name.endsWith('/logger')) return { logger: { info() {}, error() {} } };
    if (name.endsWith('/db')) throw new Error('Unmocked database import');
    return {};
  };
  vm.runInNewContext(`(function(require,module,exports){${source}\n})`, { Date })(
    requireDependency,
    module,
    module.exports
  );
  return module.exports;
}

function fixture(options = {}) {
  const state = {
    order: {
      id: 7,
      order_no: 'PO-7',
      supplier_id: 12,
      supplier_name: 'Supplier 12',
      supplier_code: 'G012',
      status: 'approved',
    },
    item: {
      order_item_id: 71,
      material_id: 12,
      material_code: 'MAT-12',
      material_name: 'Material 12',
      unit_id: 3,
      unit_name: '个',
      quantity: options.quantity ?? 10,
      receivedQuantity: 0,
    },
    inspections: [],
    requests: [],
  };
  const connections = [];
  let orderLock = Promise.resolve();
  let failRequestWrite = options.failRequestWrite === true;
  let failAfterCommit = options.failAfterCommit === true;
  const finish = (connection) => {
    connection.active = false;
    connection.working = null;
    connection.lockHeld = false;
    connection.unlock?.();
    connection.unlock = null;
  };
  const getConnection = jest.fn(async () => {
    const connection = {
      active: false,
      lockHeld: false,
      working: null,
      beginTransaction: jest.fn(async () => { connection.active = true; }),
      commit: jest.fn(async () => {
        expect(connection.active && connection.lockHeld).toBe(true);
        Object.assign(state, structuredClone(connection.working));
        finish(connection);
        if (failAfterCommit) {
          failAfterCommit = false;
          throw new Error('Connection lost after commit');
        }
      }),
      rollback: jest.fn(async () => { finish(connection); }),
      release: jest.fn(),
      query: jest.fn(async (sql, params = []) => {
        expect(connection.active).toBe(true);
        if (/FROM purchase_orders po[\s\S]*FOR UPDATE/.test(sql)) {
          const previous = orderLock;
          let unlock;
          orderLock = new Promise((resolve) => { unlock = resolve; });
          await previous;
          connection.unlock = unlock;
          connection.lockHeld = true;
          connection.working = structuredClone(state);
          expect(params).toEqual([7]);
          return [[{ ...connection.working.order }]];
        }
        expect(connection.lockHeld).toBe(true);
        const working = connection.working;
        if (/SELECT payload_hash, result_json FROM purchase_arrival_requests/.test(sql)) {
          expect(sql).toContain('FOR UPDATE');
          return [working.requests.filter((row) =>
            row.order_id === params[0] && row.idempotency_key === params[1]
          )];
        }
        if (/INSERT INTO purchase_arrival_requests/.test(sql)) {
          if (failRequestWrite) {
            failRequestWrite = false;
            throw new Error('Replay record save failed');
          }
          if (working.requests.some((row) =>
            row.order_id === params[0] && row.idempotency_key === params[1]
          )) {
            throw Object.assign(new Error('Duplicate arrival key'), { code: 'ER_DUP_ENTRY' });
          }
          working.requests.push({
            order_id: params[0],
            idempotency_key: params[1],
            payload_hash: params[2],
            result_json: params[3],
          });
          return [{ affectedRows: 1 }];
        }
        if (/FROM purchase_order_items poi/.test(sql)) {
          const item = working.item;
          return [[item].filter((row) =>
            params[0] === 7 && params[1] === row.material_id &&
            (params[2] == null || Number(params[2]) === row.order_item_id)
          )];
        }
        if (/FROM coding_rules/.test(sql)) return [[{ sequence_length: 3 }]];
        if (/FROM quality_inspections/.test(sql)) {
          const prefix = params[2].slice(0, -1);
          const sequences = working.inspections
            .filter((row) => row.batch_no.startsWith(prefix))
            .map((row) => Number(row.batch_no.slice(params[0] - 1)));
          return [[{ max_seq: Math.max(0, ...sequences) }]];
        }
        throw new Error(`Unexpected arrival SQL: ${sql}`);
      }),
    };
    connections.push(connection);
    return connection;
  });
  const orderStatus = {
    updateOrderItemReceivedQuantity: jest.fn(async (orderId, materialId, quantity, connection, itemId) => {
      expect(connection.active && connection.lockHeld).toBe(true);
      const item = connection.working.item;
      expect([orderId, materialId, itemId]).toEqual([7, 12, 71]);
      if (item.receivedQuantity + quantity > item.quantity) {
        throw Object.assign(new Error('Arrival exceeds remaining quantity'), { statusCode: 400 });
      }
      item.receivedQuantity += quantity;
    }),
    updateOrderStatus: jest.fn(async (_orderId, connection) => {
      const working = connection.working;
      working.order.status = working.item.receivedQuantity === working.item.quantity
        ? 'received'
        : 'partial_received';
      return { status: working.order.status };
    }),
  };
  const inspection = {
    createInspection: jest.fn(async (payload, connection) => {
      expect(connection.active && connection.lockHeld).toBe(true);
      const row = {
        ...payload,
        id: 201 + connection.working.inspections.length,
        inspection_no: `QI-${201 + connection.working.inspections.length}`,
        is_exempt: options.exempt === true,
      };
      connection.working.inspections.push(row);
      return row;
    }),
  };
  const closure = { closeIfTerminal: jest.fn(async () => {}) };
  const service = load('services/business/PurchaseReceiveInspectionService.js', {
    '/db': { pool: { getConnection } },
    '/qualityInspection': inspection,
    '/PurchaseOrderStatusService': orderStatus,
    '/InspectionClosureService': closure,
  });
  const defaultItems = [{ orderItemId: 71, materialId: 12, receiveQuantity: 2 }];
  const receive = (items = defaultItems, key) => service.receiveWithIncomingInspection(7, items, key);
  return { state, connections, getConnection, service, receive, defaultItems, orderStatus, inspection, closure };
}

describe('purchase arrival request replay', () => {
  test('an unchanged retry returns the original inspections without adding arrival quantity', async () => {
    const f = fixture({ exempt: true });
    const original = await f.receive(undefined, 'arrival-7-first');
    const replay = await f.receive(undefined, 'arrival-7-first');

    expect(replay).toEqual({ ...original, idempotentReplay: true });
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.requests).toHaveLength(1);
    expect(f.orderStatus.updateOrderItemReceivedQuantity).toHaveBeenCalledTimes(1);
    expect(f.inspection.createInspection).toHaveBeenCalledTimes(1);
    expect(f.closure.closeIfTerminal).toHaveBeenCalledTimes(1);
    expect(f.connections[0].commit).toHaveBeenCalledTimes(1);
    expect(f.connections[1].commit).not.toHaveBeenCalled();
    expect(f.connections[1].rollback).toHaveBeenCalledTimes(1);
    expect(f.connections.every((connection) => connection.release.mock.calls.length === 1)).toBe(true);
  });

  test('a fully received arrival replays after the order becomes completed', async () => {
    const f = fixture({ quantity: 2 });
    const original = await f.receive(undefined, 'arrival-7-full');
    f.state.order.status = 'completed';
    f.state.order.order_no = 'UPDATED-PO-7';
    // mysql2 can return JSON columns as objects rather than strings.
    f.state.requests[0].result_json = JSON.parse(f.state.requests[0].result_json);

    expect(await f.receive(undefined, 'arrival-7-full')).toEqual({
      ...original,
      idempotentReplay: true,
    });
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.order.status).toBe('completed');
  });

  test.each([
    ['quantity', { receiveQuantity: 3 }],
    ['source order item', { orderItemId: 72 }],
    ['batch', { batchNo: 'CHANGED-BATCH' }],
    ['inspection template', { templateId: 99 }],
  ])('the same key with a changed %s conflicts before any new arrival write', async (_label, change) => {
    const f = fixture();
    await f.receive(undefined, 'arrival-7-conflict');
    const changed = [{ ...f.defaultItems[0], ...change }];

    await expect(f.receive(changed, 'arrival-7-conflict')).rejects.toMatchObject({
      statusCode: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.requests).toHaveLength(1);
    expect(f.inspection.createInspection).toHaveBeenCalledTimes(1);
    expect(f.connections[1].rollback).toHaveBeenCalledTimes(1);
  });

  test('numeric strings, quantity aliases and property order normalize to the same request', async () => {
    const f = fixture();
    const original = await f.receive([{
      materialId: '12', orderItemId: '71', receiveQuantity: '2.00',
      unitId: '3', templateId: '6', unitName: '个', batchNo: 'LOT-1', selected: true,
    }], ' arrival-7-normalized ');

    expect(await f.receive([{
      selected: false, batchNo: 'LOT-1', unit: '个', templateId: 6, unitId: 3,
      quantity: 2, orderItemId: 71, materialId: 12,
    }], 'arrival-7-normalized')).toEqual({ ...original, idempotentReplay: true });
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
  });

  test('distinct caller keys allow intentional identical partial arrivals', async () => {
    const f = fixture();
    await f.receive(undefined, 'arrival-7-one');
    const second = await f.receive(undefined, 'arrival-7-two');

    expect(second.idempotentReplay).toBeUndefined();
    expect(f.state.item.receivedQuantity).toBe(4);
    expect(f.state.inspections).toHaveLength(2);
    expect(f.state.requests).toHaveLength(2);
  });

  test('legacy calls without a key retain behavior and never access the replay table', async () => {
    const f = fixture();
    await f.receive();
    await f.receive(undefined, null);

    expect(f.state.item.receivedQuantity).toBe(4);
    expect(f.state.inspections).toHaveLength(2);
    expect(f.state.requests).toEqual([]);
    expect(f.connections.flatMap((connection) => connection.query.mock.calls)
      .some(([sql]) => sql.includes('purchase_arrival_requests'))).toBe(false);
  });

  test('failure to persist replay evidence rolls back arrival quantity and generated inspections', async () => {
    const f = fixture({ failRequestWrite: true });
    await expect(f.receive(undefined, 'arrival-7-rollback')).rejects.toThrow('Replay record save failed');

    expect(f.state.item.receivedQuantity).toBe(0);
    expect(f.state.inspections).toEqual([]);
    expect(f.state.requests).toEqual([]);
    expect(f.connections[0].commit).not.toHaveBeenCalled();
    expect(f.connections[0].rollback).toHaveBeenCalledTimes(1);

    await f.receive(undefined, 'arrival-7-rollback');
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.requests).toHaveLength(1);
  });

  test('a connection error reported after commit can replay the committed result', async () => {
    const f = fixture({ failAfterCommit: true });
    await expect(f.receive(undefined, 'arrival-7-unknown')).rejects.toThrow('Connection lost after commit');
    const saved = JSON.parse(f.state.requests[0].result_json);

    expect(await f.receive(undefined, 'arrival-7-unknown')).toEqual({ ...saved, idempotentReplay: true });
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.requests).toHaveLength(1);
  });

  test('concurrent unchanged requests serialize on the source order and create one arrival', async () => {
    const f = fixture();
    const results = await Promise.all([
      f.receive(undefined, 'arrival-7-concurrent'),
      f.receive(undefined, 'arrival-7-concurrent'),
    ]);

    expect(results.filter((result) => result.idempotentReplay)).toHaveLength(1);
    expect(f.state.item.receivedQuantity).toBe(2);
    expect(f.state.inspections).toHaveLength(1);
    expect(f.state.requests).toHaveLength(1);
    expect(f.inspection.createInspection).toHaveBeenCalledTimes(1);
  });

  test.each(['', '   ', 'x'.repeat(192), 123, ['arrival-key']])(
    'rejects invalid supplied key %j before opening a transaction', async (key) => {
      const f = fixture();
      await expect(f.receive(undefined, key)).rejects.toMatchObject({ statusCode: 400 });
      expect(f.getConnection).not.toHaveBeenCalled();
    }
  );
});

describe('purchase arrival controller aliases', () => {
  const aliases = ['updateOrderItemsReceived', 'receiveWithIncomingInspection'];
  const tokenSources = [
    ['X-Idempotency-Key header', { 'x-idempotency-key': 'header-key', 'idempotency-key': 'other-key' }, { idempotencyKey: 'body-key' }, 'header-key'],
    ['Idempotency-Key header', { 'idempotency-key': 'standard-key' }, {}, 'standard-key'],
    ['camel body key', {}, { idempotencyKey: 'body-key' }, 'body-key'],
    ['legacy body key', {}, { idempotency_key: 'legacy-key' }, 'legacy-key'],
  ];
  const controllerWith = (receiveWithIncomingInspection) => load(
    'controllers/business/purchase/purchaseOrderController.js',
    {
      '/db': { pool: {} },
      '/PurchaseReceiveInspectionService': { receiveWithIncomingInspection },
    }
  );

  test.each(aliases.flatMap((alias) => tokenSources.map((source) => [alias, ...source])))(
    '%s forwards the %s to the arrival service', async (alias, _label, headers, body, key) => {
      const receive = jest.fn(async () => ({ successCount: 1 }));
      const controller = controllerWith(receive);
      const items = [{ materialId: 12, receiveQuantity: 2 }];
      const res = {};

      await controller[alias]({ params: { id: '7' }, headers, body: { items, ...body } }, res);

      expect(receive).toHaveBeenCalledWith('7', items, key);
      expect(res.status).toBe(200);
    }
  );

  test.each(aliases)('%s remains compatible with callers that supply no key', async (alias) => {
    const receive = jest.fn(async () => ({ successCount: 1 }));
    const controller = controllerWith(receive);
    const items = [{ materialId: 12, receiveQuantity: 2 }];
    const res = {};
    await controller[alias]({ params: { id: '7' }, body: { items } }, res);

    expect(receive).toHaveBeenCalledWith('7', items, undefined);
    expect(res.status).toBe(200);
  });

  test.each(aliases)('%s preserves the service conflict status and code', async (alias) => {
    const receive = jest.fn(async () => {
      throw Object.assign(new Error('Arrival request content changed'), {
        statusCode: 409, code: 'IDEMPOTENCY_CONFLICT',
      });
    });
    const controller = controllerWith(receive);
    const res = {};
    await controller[alias]({
      params: { id: '7' },
      headers: { 'idempotency-key': 'used-key' },
      body: { items: [{ materialId: 12, receiveQuantity: 3 }] },
    }, res);

    expect(res).toMatchObject({
      status: 409, code: 'IDEMPOTENCY_CONFLICT', message: 'Arrival request content changed',
    });
  });
});

test('the forward migration preserves an existing replay table and refuses destructive rollback', async () => {
  const knex = {
    schema: { hasTable: jest.fn(async () => true), createTable: jest.fn(), dropTable: jest.fn() },
  };
  await migration.up(knex);
  expect(knex.schema.createTable).not.toHaveBeenCalled();
  await expect(migration.down(knex)).rejects.toThrow('replay records must be preserved');
  expect(knex.schema.dropTable).not.toHaveBeenCalled();
});
