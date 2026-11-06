import { expect, test } from 'vitest';
import { getWorkbenchRevision, requireWorkbenchRevision } from '@/utils/workbenchRevision';

const revision = 'a'.repeat(64);

test('accepts a server revision in either naming style and normalizes its representation', () => {
  expect(getWorkbenchRevision({ workbenchRevision: ` ${revision.toUpperCase()} ` })).toBe(revision);
  expect(requireWorkbenchRevision({ workbench_revision: revision })).toBe(revision);
});

test.each([undefined, null, '', 'a'.repeat(63), 'g'.repeat(64), 123, {}])(
  'rejects missing or malformed revision %s instead of opening an unprotected editor',
  (value) => {
    const record = { workbenchRevision: value };
    expect(getWorkbenchRevision(record)).toBe('');
    expect(() => requireWorkbenchRevision(record)).toThrowError(
      expect.objectContaining({ code: 'WORKBENCH_REVISION_UNAVAILABLE' })
    );
  }
);

test('an explicit invalid canonical field cannot borrow a different alias revision', () => {
  expect(() =>
    requireWorkbenchRevision({ workbenchRevision: null, workbench_revision: revision })
  ).toThrow('重新读取');
  expect(getWorkbenchRevision(null)).toBe('');
});
