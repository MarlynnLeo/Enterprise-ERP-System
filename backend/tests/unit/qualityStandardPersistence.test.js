jest.mock('../../src/config/db', () => ({ getConnection: jest.fn() }));
const db = require('../../src/config/db');
const QualityStandard = require('../../src/models/qualityStandard');

let connection;
beforeEach(() => {
  connection = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    query: jest.fn(async (sql, values) => {
      // mysql2 namedPlaceholders interprets a raw object as named parameters.
      // SET ? needs a positional array containing the object.
      if (sql.startsWith('INSERT')) {
        expect(Array.isArray(values)).toBe(true);
        expect(values).toHaveLength(1);
        expect(values[0]).toEqual(expect.any(Object));
      }
      return [{ insertId: 7 }];
    }),
  };
  db.getConnection.mockResolvedValue(connection);
});

test('creates the quality standard and its ordered items with positional mysql bindings', async () => {
  await expect(QualityStandard.createStandard({ standard_no: 'QS-AUDIT', items: [{ item_name: '尺寸', item_standard: '10±0.1mm' }] })).resolves.toEqual({ id: 7, standard_no: 'QS-AUDIT' });
  expect(connection.query).toHaveBeenCalledWith('INSERT INTO quality_standard_items SET ?', [{ item_name: '尺寸', item_standard: '10±0.1mm', standard_id: 7, sequence: 1 }]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('updates the header and replaces standard items in one transaction', async () => {
  await QualityStandard.updateStandard(7, { version: 'V2', items: [{ item_name: '外观', item_standard: '无损伤' }] });
  expect(connection.query).toHaveBeenCalledWith('UPDATE quality_standards SET ? WHERE id = ?', [{ version: 'V2' }, 7]);
  expect(connection.query).toHaveBeenCalledWith('INSERT INTO quality_standard_items SET ?', [{ item_name: '外观', item_standard: '无损伤', standard_id: 7, sequence: 1 }]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('clears all items when an explicit empty list is saved, and preserves them when omitted', async () => {
  await QualityStandard.updateStandard(7, { items: [] });
  expect(connection.query).toHaveBeenCalledWith('DELETE FROM quality_standard_items WHERE standard_id = ?', [7]);
  connection.query.mockClear();
  await QualityStandard.updateStandard(7, { version: 'V3' });
  expect(connection.query).not.toHaveBeenCalledWith('DELETE FROM quality_standard_items WHERE standard_id = ?', expect.anything());
});

test('rolls back the header when a standard item cannot be persisted', async () => {
  connection.query.mockImplementation(async sql => {
    if (sql.includes('quality_standard_items')) throw new Error('item write failed');
    return [{ insertId: 7 }];
  });
  await expect(QualityStandard.createStandard({ standard_no: 'QS-FAIL', items: [{ item_name: '尺寸' }] })).rejects.toThrow('item write failed');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
