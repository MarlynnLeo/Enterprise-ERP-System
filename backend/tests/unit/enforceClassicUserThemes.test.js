const { enforceClassicThemes, parseArguments, buildPlan } = require('../../scripts/enforce-classic-user-themes');

const classic = fontSize => ({ theme: 'light', preset: 'workspace', primaryColor: '#2563EB', fontSize });
const initialRows = () => [
  { id: 1, theme_settings: JSON.stringify({ theme: 'dark', preset: 'tech', primaryColor: '#00C3FF', fontSize: 16 }) },
  { id: 2, theme_settings: null },
  { id: 3, theme_settings: JSON.stringify(classic(12)) },
];
function database(rows = initialRows()) {
  const state = rows.map(row => ({ ...row }));
  let snapshot;
  return {
    state,
    beginTransaction: jest.fn(async () => { snapshot = state.map(row => ({ ...row })); }),
    commit: jest.fn(async () => {}),
    rollback: jest.fn(async () => { state.splice(0, state.length, ...snapshot); }),
    query: jest.fn(async () => [state.map(row => ({ ...row }))]),
    execute: jest.fn(async (_sql, [theme, id]) => { state.find(row => row.id === id).theme_settings = theme; return [{ affectedRows: 1 }]; }),
  };
}

test('defaults to dry run and never opens a transaction, writes a backup or updates a user', async () => {
  expect(parseArguments([]).apply).toBe(false);
  const connection = database(), backup = jest.fn();
  const report = await enforceClassicThemes(connection, {}, backup);
  expect(report).toMatchObject({ mode: 'dry-run', totalUsers: 3, usersToUpdate: 2, alreadyClassic: 1, updatedUsers: 0 });
  expect(connection.beginTransaction).not.toHaveBeenCalled();
  expect(connection.execute).not.toHaveBeenCalled();
  expect(backup).not.toHaveBeenCalled();
});

test('apply backs up all original theme values before its first write and verifies within the transaction', async () => {
  const connection = database();
  const backup = jest.fn(async (_file, payload) => {
    expect(connection.execute).not.toHaveBeenCalled();
    expect(payload.users).toEqual(initialRows());
  });
  const report = await enforceClassicThemes(connection, { apply: true, backupFile: 'theme-backup.json', database: 'erp' }, backup);
  expect(connection.query.mock.calls[0][0]).toContain('FOR UPDATE');
  expect(report).toMatchObject({ updatedUsers: 2, verifiedUsers: 3, backupFile: 'theme-backup.json' });
  expect(connection.execute).toHaveBeenCalledTimes(2);
  expect(connection.execute.mock.calls.every(([sql]) => sql === 'UPDATE users SET theme_settings = ?, updated_at = updated_at WHERE id = ?')).toBe(true);
  expect(connection.state.map(row => JSON.parse(row.theme_settings))).toEqual([classic(16), classic(14), classic(12)]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
});

test('a second apply is a verified no-op and does not overwrite the original backup', async () => {
  const connection = database(initialRows().map(row => ({ id: row.id, theme_settings: JSON.stringify(classic(14)) })));
  const backup = jest.fn();
  const report = await enforceClassicThemes(connection, { apply: true }, backup);
  expect(report).toMatchObject({ usersToUpdate: 0, updatedUsers: 0, verifiedUsers: 3, backupFile: null });
  expect(backup).not.toHaveBeenCalled();
  expect(connection.execute).not.toHaveBeenCalled();
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('a failed backup rolls back without performing any write', async () => {
  const connection = database();
  await expect(enforceClassicThemes(connection, { apply: true }, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
  expect(connection.execute).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('a verification mismatch rolls back all theme updates', async () => {
  const connection = database();
  connection.query.mockResolvedValueOnce([initialRows()]).mockResolvedValueOnce([initialRows().slice(1)]);
  await expect(enforceClassicThemes(connection, { apply: true }, async () => {})).rejects.toThrow('校验失败');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.state).toEqual(initialRows());
});

test('a missing updated user rolls back instead of reporting a completed batch', async () => {
  const connection = database();
  connection.execute.mockResolvedValueOnce([{ affectedRows: 0 }]);
  await expect(enforceClassicThemes(connection, { apply: true }, async () => {})).rejects.toThrow('计数异常');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('invalid, obsolete and font-only settings produce bounded classic replacements', () => {
  const plan = buildPlan([
    { id: 1, theme_settings: '{broken' }, { id: 2, theme_settings: JSON.stringify({ fontSize: 30 }) },
    { id: 3, theme_settings: JSON.stringify({ fontSize: 8 }) }, { id: 4, theme_settings: JSON.stringify({ ...classic(16), custom: true }) },
  ]);
  expect(plan.map(row => row.target)).toEqual([classic(14), classic(18), classic(12), classic(16)]);
  expect(plan.every(row => row.changed)).toBe(true);
});

test('conflicting or misspelled apply flags fail closed', () => {
  expect(() => parseArguments(['--apply', '--dry-run'])).toThrow();
  expect(() => parseArguments(['--aply'])).toThrow();
  expect(() => parseArguments(['--backup'])).toThrow();
  expect(parseArguments(['--apply', '--backup', 'themes.json'])).toMatchObject({ apply: true });
});
