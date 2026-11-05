const { getAuthenticatedUserId } = require('../../src/utils/authContext');

test.each([7, '7'])('authenticated IDs retain their complete integer identity: %s', (id) => {
  expect(getAuthenticatedUserId({ user: { id } })).toBe(7);
  expect(getAuthenticatedUserId({ user: { userId: id } })).toBe(7);
});

test.each(['7suffix', '', -1, NaN, Infinity, [], true, Number.MAX_SAFE_INTEGER + 1])(
  'invalid actor IDs cannot be truncated or coerced into another account: %s', (id) => {
    expect(() => getAuthenticatedUserId({ user: { id } })).toThrow('当前登录用户无效');
  }
);
