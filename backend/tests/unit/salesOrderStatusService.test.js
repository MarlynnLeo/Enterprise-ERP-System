jest.mock('../../src/config/db', () => ({ getConnection: jest.fn() }));
jest.mock('../../src/services/InventoryReservationService', () => ({
  reserveInventoryForOrder: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

const SalesOrderStatusService = require('../../src/services/business/SalesOrderStatusService');
const { getConnection } = require('../../src/config/db');
const Reservation = require('../../src/services/InventoryReservationService');

describe('sales fulfillment state protection', () => {
  test('cancelled orders remain cancelled when a related outbound is edited', async () => {
    const connection = { query: jest.fn().mockResolvedValueOnce([[{ status: 'cancelled' }]]) };
    await expect(SalesOrderStatusService.updateOrderStatus(12, connection)).resolves.toMatchObject({
      status: 'cancelled',
      skipped: true,
    });
    expect(connection.query).toHaveBeenCalledTimes(1);
  });

  test('missing or soft-deleted orders are not updated', async () => {
    const connection = { query: jest.fn().mockResolvedValueOnce([[]]) };
    await expect(SalesOrderStatusService.updateOrderStatus(12, connection)).resolves.toBeNull();
    expect(connection.query).toHaveBeenCalledWith(
      expect.stringContaining('deleted_at IS NULL FOR UPDATE'),
      [12]
    );
    expect(connection.query).toHaveBeenCalledTimes(1);
  });

  test('completed returns reopen fulfillment using aggregated material quantities', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ status: 'shipped' }]])
        .mockResolvedValueOnce([
          [
            { material_id: 8, ordered_quantity: 6 },
            { material_id: 8, ordered_quantity: 4 },
          ],
        ])
        .mockResolvedValueOnce([[{ material_id: 8, shipped_quantity: 10 }]])
        .mockResolvedValueOnce([[{ material_id: 8, returned_quantity: 3 }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };
    await expect(SalesOrderStatusService.updateOrderStatus(12, connection)).resolves.toMatchObject({
      status: 'partial_shipped',
      totalOrdered: 10,
      totalShipped: 7,
      completionPercentage: 70,
    });
    expect(connection.query.mock.calls[4][1]).toEqual(['partial_shipped', 12]);
  });

  test('automatic fulfillment locks only active pending orders before reserving stock', async () => {
    const connection = {
      query: jest.fn().mockResolvedValueOnce([[]]),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    getConnection.mockResolvedValue(connection);
    await SalesOrderStatusService.checkAndReleasePendingOrders();
    expect(connection.query).toHaveBeenCalledWith(
      expect.stringMatching(/deleted_at IS NULL.*ORDER BY id FOR UPDATE/)
    );
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  function availableOrderConnection() {
    return {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          [{ id: 12, order_no: 'SO-12', status: 'in_production', created_by: 7 }],
        ])
        .mockResolvedValueOnce([[{ order_id: 12, material_id: 8, quantity: 5 }]])
        .mockResolvedValueOnce([[{ material_id: 8, current_stock: 5 }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
  }

  test('approved stock is reserved before changing a production order to ready to ship', async () => {
    const connection = availableOrderConnection();
    getConnection.mockResolvedValue(connection);
    Reservation.reserveInventoryForOrder.mockReset().mockResolvedValue({ fullSuccess: true });
    await SalesOrderStatusService.checkAndReleasePendingOrders(null, { throwOnError: true });
    expect(Reservation.reserveInventoryForOrder).toHaveBeenCalledWith(
      12,
      'SO-12',
      [{ material_id: 8, quantity: 5 }],
      7,
      connection
    );
    expect(connection.query.mock.calls[4][0]).toContain('SET status = "ready_to_ship"');
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  test('event-mode reservation failures roll back and propagate instead of losing the retry', async () => {
    const connection = availableOrderConnection();
    getConnection.mockResolvedValue(connection);
    Reservation.reserveInventoryForOrder
      .mockReset()
      .mockRejectedValue(new Error('reservation failed'));
    await expect(
      SalesOrderStatusService.checkAndReleasePendingOrders(null, { throwOnError: true })
    ).rejects.toThrow('reservation failed');
    expect(connection.query).toHaveBeenCalledTimes(4);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('a failed stock read remains retryable for event callers while legacy callers keep their contract', async () => {
    const connection = availableOrderConnection();
    connection.query.mockReset().mockRejectedValue(new Error('stock unavailable'));
    getConnection.mockResolvedValue(connection);
    await expect(
      SalesOrderStatusService.checkAndReleasePendingOrders(null, { throwOnError: true })
    ).rejects.toThrow('stock unavailable');
    await expect(SalesOrderStatusService.checkAndReleasePendingOrders()).resolves.toBeUndefined();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(2);
  });

  test('completed sales exchanges adjust net fulfillment across returned and replacement items', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ status: 'shipped' }]])
        .mockResolvedValueOnce([
          [
            { material_id: 8, ordered_quantity: 10 },
            { material_id: 9, ordered_quantity: 2 },
          ],
        ])
        .mockResolvedValueOnce([[{ material_id: 8, shipped_quantity: 10 }]])
        // Material 8 had 2 returned via exchange (+2), Material 9 had 2 shipped via exchange (-2)
        .mockResolvedValueOnce([
          [
            { material_id: 8, returned_quantity: 2 },
            { material_id: 9, returned_quantity: -2 },
          ],
        ])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };

    const result = await SalesOrderStatusService.updateOrderStatus(15, connection);
    expect(result).toMatchObject({
      status: 'partial_shipped',
      totalOrdered: 12,
      totalShipped: 10,
      fullyShippedItems: 1,
      partiallyShippedItems: 1,
    });
    expect(connection.query.mock.calls[3][0]).toContain('sales_exchange_items');
    expect(connection.query.mock.calls[3][1]).toEqual([15, 15]);
  });

  test('checkAndReleasePendingOrders deducts newly reserved stock in memory so subsequent orders do not over-allocate', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          [
            { id: 12, order_no: 'SO-12', status: 'in_procurement', created_by: 7 },
            { id: 13, order_no: 'SO-13', status: 'in_procurement', created_by: 8 },
          ],
        ])
        .mockResolvedValueOnce([
          [
            { order_id: 12, material_id: 8, quantity: 5 },
            { order_id: 13, material_id: 8, quantity: 5 },
          ],
        ])
        .mockResolvedValueOnce([[{ material_id: 8, current_stock: 6 }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    getConnection.mockResolvedValue(connection);
    Reservation.reserveInventoryForOrder.mockReset().mockResolvedValue({ fullSuccess: true });

    await SalesOrderStatusService.checkAndReleasePendingOrders(null, { throwOnError: true });

    expect(Reservation.reserveInventoryForOrder).toHaveBeenCalledTimes(1);
    expect(Reservation.reserveInventoryForOrder).toHaveBeenCalledWith(
      12,
      'SO-12',
      [{ material_id: 8, quantity: 5 }],
      7,
      connection
    );
  });

  test('shortage orders are included in auto-release using operational stock (including pending postings) and excluding NG-* legacy orders', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          [{ id: 21, order_no: 'SO261214001', status: 'shortage', created_by: 3 }],
        ])
        .mockResolvedValueOnce([[{ order_id: 21, material_id: 99, quantity: 10 }]])
        .mockResolvedValueOnce([[{ material_id: 99, current_stock: 10 }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    getConnection.mockResolvedValue(connection);
    Reservation.reserveInventoryForOrder.mockReset().mockResolvedValue({ fullSuccess: true });

    await SalesOrderStatusService.checkAndReleasePendingOrders(null, { throwOnError: true });

    const lockOrdersSql = connection.query.mock.calls[0][0];
    expect(lockOrdersSql).toContain('"shortage"');
    expect(lockOrdersSql).toContain('NOT LIKE "NG-%"');
    const stockQuerySql = connection.query.mock.calls[2][0];
    expect(stockQuerySql).toContain('inventory_stock_balances');
    expect(stockQuerySql).toContain('inventory_posting_lines');
    expect(Reservation.reserveInventoryForOrder).toHaveBeenCalledWith(
      21,
      'SO261214001',
      [{ material_id: 99, quantity: 10 }],
      3,
      connection
    );
    expect(connection.query.mock.calls[4][0]).toContain('SET status = "ready_to_ship"');
  });
});
