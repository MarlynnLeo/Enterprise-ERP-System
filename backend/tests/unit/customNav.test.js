jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
const { pool } = require('../../src/config/db');
const CustomNavService = require('../../src/services/auth/CustomNavService');
const controller = require('../../src/controllers/auth/customNavController');

beforeEach(() => pool.execute.mockReset());

test.each([null, [], '[]'])(
  'distinguishes unconfigured from explicitly empty navigation (%j)',
  async (value) => {
    pool.execute.mockResolvedValueOnce([[{ custom_nav: value }]]);
    await expect(CustomNavService.getUserCustomNav(7)).resolves.toEqual(value === null ? null : []);
  }
);

test('deduplicates paths and persists only to the authenticated user', async () => {
  pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
  await expect(
    CustomNavService.saveUserCustomNav(7, [' /purchase/orders ', '/purchase/orders', '/dashboard'])
  ).resolves.toEqual(['/purchase/orders', '/dashboard']);
  expect(pool.execute.mock.calls[0][1]).toEqual(['["/purchase/orders","/dashboard"]', 7]);
});

test.each([
  undefined,
  ['//evil.example/path'],
  ['/../secret'],
  ['/path?redirect=evil'],
  ['/bad\\path'],
  [4],
  Array.from({ length: 13 }, (_, i) => `/path${i}`),
  ['/' + 'x'.repeat(256)],
])('rejects malformed or excessive selections without a partial write: %j', async (paths) => {
  await expect(CustomNavService.saveUserCustomNav(7, paths)).rejects.toMatchObject({
    code: 'CUSTOM_NAV_INVALID',
  });
  expect(pool.execute).not.toHaveBeenCalled();
});

test('reset persists and returns null', async () => {
  pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.resetUserCustomNav({ user: { id: 7 } }, res);
  expect(pool.execute.mock.calls[0][1]).toEqual([null, 7]);
  expect(res.json.mock.calls[0][0].data).toBeNull();
});

test('missing user cannot receive a false successful save', async () => {
  pool.execute.mockResolvedValueOnce([{ affectedRows: 0 }]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.saveUserCustomNav({ user: { id: 7 }, body: [] }, res);
  expect(res.status).toHaveBeenCalledWith(404);
});

test('invalid stored configuration reports failure rather than an empty successful response', async () => {
  pool.execute.mockResolvedValueOnce([[{ custom_nav: '{"invalid":true}' }]]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.getUserCustomNav({ user: { id: 7 } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
});
