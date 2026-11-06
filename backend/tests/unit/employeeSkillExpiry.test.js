jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/dateUtils', () => ({
  ...jest.requireActual('../../src/utils/dateUtils'),
  currentDateString: () => '2026-11-06',
}));
const { pool } = require('../../src/config/db');
const SkillService = require('../../src/services/business/EmployeeSkillService');
const controller = require('../../src/controllers/business/employeeSkillController');

beforeEach(() => {
  jest.clearAllMocks();
});

test('today remains valid throughout the business day, while yesterday is expired', async () => {
  pool.query.mockResolvedValue([
    [
      { user_id: 1, skill_name: 'yesterday', expiry_date: '2026-11-05', level: 'expert' },
      { user_id: 1, skill_name: 'today', expiry_date: '2026-11-06', level: 'expert' },
      { user_id: 1, skill_name: 'tomorrow', expiry_date: '2026-11-07', level: 'expert' },
      { user_id: 1, skill_name: 'no-expiry', expiry_date: null, level: 'expert' },
    ],
  ]);
  jest.useFakeTimers().setSystemTime(new Date('2026-11-06T15:30:00.000Z'));
  try {
    const result = await SkillService.getMatrix();
    expect(result.employees[0].skills).toMatchObject({
      yesterday: { expired: true },
      today: { expired: false },
      tomorrow: { expired: false },
      'no-expiry': { expired: false },
    });
  } finally {
    jest.useRealTimers();
  }
});

test('expiring reminder uses the same business calendar dates rather than the DB server clock', async () => {
  pool.query.mockResolvedValue([[]]);
  await SkillService.getExpiringSkills(30);
  const [sql, values] = pool.query.mock.calls[0];
  expect(sql).toContain('es.expiry_date BETWEEN ? AND ?');
  expect(sql).not.toContain('CURDATE()');
  expect(values).toEqual(['2026-11-06', '2026-12-06']);
});

test('a zero-day HTTP reminder includes only today instead of silently becoming 30 days', async () => {
  pool.query.mockResolvedValue([[]]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.getExpiring({ query: { days: '0' } }, res);
  expect(pool.query.mock.calls[0][1]).toEqual(['2026-11-06', '2026-11-06']);
  expect(res.status).toHaveBeenCalledWith(200);
});

test.each([-1, 1.5, 'fake', '', true, ['30']])(
  'invalid reminder days %j are rejected before SQL',
  async (days) => {
    await expect(SkillService.getExpiringSkills(days)).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.query).not.toHaveBeenCalled();
  }
);
