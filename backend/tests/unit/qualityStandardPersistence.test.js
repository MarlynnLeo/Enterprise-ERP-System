jest.mock('../../src/config/db', () => ({ getConnection: jest.fn(), query: jest.fn() }));
const db = require('../../src/config/db');
const QualityStandard = require('../../src/models/qualityStandard');

let connection;
beforeEach(() => {
  jest.clearAllMocks();
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    query: jest.fn(async (sql, values) => {
      // Never allow unsafe SET ? object interpolation
      expect(sql).not.toMatch(/\bSET\s+\?/i);
      if (sql.startsWith('INSERT') || sql.startsWith('UPDATE')) {
        expect(Array.isArray(values)).toBe(true);
        for (const v of values) {
          expect(v === null || ['string', 'number'].includes(typeof v)).toBe(true);
        }
      }
      return [{ insertId: 7 }];
    }),
  };
  db.getConnection.mockResolvedValue(connection);
  db.query.mockResolvedValue({ rows: [] });
});

test('creates the quality standard and its ordered items with explicit whitelisted scalar columns', async () => {
  await expect(
    QualityStandard.createStandard({
      standard_no: 'QS-AUDIT',
      injected_col: 'DROP TABLE',
      items: [{ item_name: '尺寸', item_standard: '10±0.1mm', evil: 'ignored' }],
    })
  ).resolves.toEqual({ id: 7, standard_no: 'QS-AUDIT' });
  expect(connection.query).toHaveBeenCalledWith(
    'INSERT INTO quality_standards (standard_no) VALUES (?)',
    ['QS-AUDIT']
  );
  expect(connection.query).toHaveBeenCalledWith(
    'INSERT INTO quality_standard_items (standard_id, item_name, item_standard, sequence) VALUES (?, ?, ?, ?)',
    [7, '尺寸', '10±0.1mm', 1]
  );
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('updates the header and replaces standard items in one transaction using explicit column placeholders', async () => {
  await QualityStandard.updateStandard(7, {
    version: 'V2',
    items: [{ item_name: '外观', item_standard: '无损伤' }],
  });
  expect(connection.query).toHaveBeenCalledWith(
    'UPDATE quality_standards SET version = ? WHERE id = ?',
    ['V2', 7]
  );
  expect(connection.query).toHaveBeenCalledWith(
    'INSERT INTO quality_standard_items (standard_id, item_name, item_standard, sequence) VALUES (?, ?, ?, ?)',
    [7, '外观', '无损伤', 1]
  );
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('clears all items when an explicit empty list is saved, and preserves them when omitted', async () => {
  await QualityStandard.updateStandard(7, { items: [] });
  expect(connection.query).toHaveBeenCalledWith(
    'DELETE FROM quality_standard_items WHERE standard_id = ?',
    [7]
  );
  connection.query.mockClear();
  await QualityStandard.updateStandard(7, { version: 'V3' });
  expect(connection.query).not.toHaveBeenCalledWith(
    'DELETE FROM quality_standard_items WHERE standard_id = ?',
    expect.anything()
  );
});

test('rejects non-scalar payloads on whitelisted columns and rolls back', async () => {
  await expect(QualityStandard.createStandard({ standard_no: { bad: 1 } })).rejects.toMatchObject({
    httpStatus: 400,
    errorCode: 'VALIDATION_ERROR',
  });
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('getTargetOptions joins units instead of referencing non-existent materials.unit column and caps LIMIT', async () => {
  await QualityStandard.getTargetOptions('material');
  const [sql] = db.query.mock.calls[0];
  expect(sql).toContain('LEFT JOIN units u ON m.unit_id = u.id');
  expect(sql).toContain('u.name AS unit');
  expect(sql).toContain('LIMIT 500');
  expect(sql).not.toContain('m.unit ');
  expect(sql).not.toMatch(/,\s*unit\s+FROM\s+materials/i);
});

test('rolls back the header when a standard item cannot be persisted', async () => {
  connection.query.mockImplementation(async (sql) => {
    if (sql.includes('quality_standard_items')) throw new Error('item write failed');
    return [{ insertId: 7 }];
  });
  await expect(
    QualityStandard.createStandard({ standard_no: 'QS-FAIL', items: [{ item_name: '尺寸' }] })
  ).rejects.toThrow('item write failed');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
