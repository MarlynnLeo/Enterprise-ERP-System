const {
  LEGACY_DUPLICATE_PREFIX_COUNTS,
  findDuplicatePrefixCollisions,
} = require('../../scripts/verify-migration-integrity');

describe('verify-migration-integrity duplicate timestamp guard', () => {
  test('allows grandfathered legacy duplicates within exact historical counts', () => {
    const files = [
      '20260312000007_first.js',
      '20260312000007_second.js',
      '20260506000001_a.js',
      '20260506000001_b.js',
      '20260506000001_c.js',
      '20261113000001_unique.js',
    ];

    expect(LEGACY_DUPLICATE_PREFIX_COUNTS['20260506000001']).toBe(3);
    expect(findDuplicatePrefixCollisions(files)).toEqual([]);
  });

  test('rejects any new duplicate timestamp prefix', () => {
    const collisions = findDuplicatePrefixCollisions([
      '20261113000001_add_a.js',
      '20261113000001_add_b.js',
    ]);

    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toContain('20261113000001');
  });

  test('rejects adding another migration onto a grandfathered prefix', () => {
    const collisions = findDuplicatePrefixCollisions([
      '20260312000007_first.js',
      '20260312000007_second.js',
      '20260312000007_third.js',
    ]);

    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toContain('20260312000007 (3 > allowed 2');
  });
});
