jest.mock('../../src/utils/imageStorage', () => ({
  saveBase64ImageToDisk: jest.fn(),
  cleanupDiskImage: jest.fn(),
}));
const { saveBase64ImageToDisk, cleanupDiskImage } = require('../../src/utils/imageStorage');
const migration = require('../../migrations/20261102000200_migrate_avatar_base64_to_disk');

function createKnex({ avatar = 'data:image/png;base64,legacy', oversized = undefined } = {}) {
  const batch = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    whereRaw: jest.fn().mockReturnThis(),
    limit: jest
      .fn()
      .mockResolvedValueOnce([{ id: 7 }])
      .mockResolvedValue([]),
    first: jest.fn().mockResolvedValue(oversized),
  };
  const row = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    forUpdate: jest.fn().mockReturnThis(),
    first: jest.fn().mockResolvedValue({ avatar }),
    update: jest.fn().mockResolvedValue(1),
  };
  const trx = jest.fn(() => row);
  const knex = jest.fn(() => batch);
  knex.transaction = jest.fn((callback) => callback(trx));
  knex.raw = jest.fn();
  return { knex, batch, row };
}

beforeEach(() => {
  cleanupDiskImage.mockReset();
  saveBase64ImageToDisk.mockReset();
  saveBase64ImageToDisk.mockResolvedValue('/uploads/avatars/migrated.png');
});

test('converts each locked user row before narrowing the column', async () => {
  const { knex, row } = createKnex();
  await migration.up(knex);
  expect(row.forUpdate).toHaveBeenCalled();
  expect(row.update).toHaveBeenCalledWith({ avatar: '/uploads/avatars/migrated.png' });
  expect(row.update.mock.invocationCallOrder[0]).toBeLessThan(knex.raw.mock.invocationCallOrder[0]);
  expect(knex.raw).toHaveBeenCalledWith(expect.stringContaining('VARCHAR(255)'));
});

test('invalid legacy data or a storage failure stops without narrowing the column', async () => {
  const { knex, row } = createKnex();
  saveBase64ImageToDisk.mockRejectedValueOnce(new Error('invalid or unwritable image'));
  await expect(migration.up(knex)).rejects.toThrow('invalid or unwritable image');
  expect(row.update).not.toHaveBeenCalled();
  expect(knex.raw).not.toHaveBeenCalled();
});

test('database failure stops the migration and preserves the wider source column', async () => {
  const { knex, row } = createKnex();
  row.update.mockRejectedValueOnce(new Error('database write failed'));
  await expect(migration.up(knex)).rejects.toThrow('database write failed');
  expect(cleanupDiskImage).toHaveBeenCalledWith('/uploads/avatars/migrated.png');
  expect(knex.raw).not.toHaveBeenCalled();
});

test('a remaining long non-base64 URL prevents data truncation', async () => {
  const { knex } = createKnex({ oversized: { id: 8 } });
  await expect(migration.up(knex)).rejects.toThrow('255');
  expect(knex.raw).not.toHaveBeenCalled();
});

test('a concurrent avatar replacement is preserved when the row lock is acquired', async () => {
  const { knex, row } = createKnex({ avatar: '/uploads/avatars/newer.png' });
  await migration.up(knex);
  expect(saveBase64ImageToDisk).not.toHaveBeenCalled();
  expect(row.update).not.toHaveBeenCalled();
});
