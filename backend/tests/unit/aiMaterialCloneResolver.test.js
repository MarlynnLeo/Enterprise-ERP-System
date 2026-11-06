jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../../src/config/db');
const {
  findBestMotherProduct,
  resolveCloneReference,
  deriveCloneAdjustments,
  nextCloneCode,
  getCloneCodePattern,
  scoreMotherProduct,
} = require('../../src/services/ai/AIMaterialCloneResolver');

const mother = (extra = {}) => ({
  id: 10,
  code: '100302001',
  name: '温度控制器',
  specs: 'KTC-50',
  category_id: 126,
  unit_id: 2,
  unit_name: '个',
  location_id: 3,
  status: 1,
  bom_id: 100,
  ...extra,
});
const contextWith = (connection, authzScope = { type: 1 }) => ({
  connection,
  authzScope,
  user: { id: 900001 },
  userPermissions: ['basedata:materials:create', 'basedata:boms:create'],
});

beforeEach(() => jest.clearAllMocks());

describe('original agent mother discovery', () => {
  test('a plain KTC-50 mother wins over unrelated customer suffixes and unrelated catalogue rows', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValue([
          [
            mother({ id: 20, code: '100302003', specs: 'KTC-50 BSD' }),
            mother({ id: 21, code: '100302004', specs: 'KTC-50 MZ' }),
            mother({ id: 22, code: '100302002', specs: 'KTC-50(HQ)' }),
            mother({ id: 9999, code: '999999999', specs: 'XYZ-999', name: '开关成品' }),
            mother(),
          ],
        ]),
    };
    const result = await findBestMotherProduct('KTC-50 BF01', contextWith(connection));
    expect(result).toMatchObject({ code: '100302001', specs: 'KTC-50', bom_id: 100 });
    expect(scoreMotherProduct('KTC-50 BF01', mother())).toBeGreaterThan(
      scoreMotherProduct('KTC-50 BF01', mother({ specs: 'KTC-50 BSD' }))
    );
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('discovery does not use a globally recent unrelated product as a fallback', async () => {
    const connection = {
      query: jest.fn().mockResolvedValue([[mother({ specs: 'HRF-M5B', name: '脚踏开关' })]]),
    };
    expect(await findBestMotherProduct('XYZ-999 BF01', contextWith(connection))).toBeNull();
  });

  test.each(['KTC-51', 'KTC-500', 'KTC-5', 'KTC-50-100', 'KTD-50'])(
    'a nearby but different base model %s is never an automatic mother',
    async (specs) => {
      const candidate = mother({ specs });
      const connection = { query: jest.fn().mockResolvedValue([[candidate]]) };
      expect(scoreMotherProduct('KTC-50 BF01', candidate)).toBe(-1);
      expect(await findBestMotherProduct('KTC-50 BF01', contextWith(connection))).toBeNull();
      expect(pool.query).not.toHaveBeenCalled();
    }
  );

  test.each([
    'KTC-50-BF01',
    'KTC-50_BF01-5M',
    'KTC-50-BF01(HQ)',
    'KTC-50-HD800-5米',
    'KTC-50-JH10',
    'KTC-50-BSD',
    'KTC-50-MZ',
    'KTC-50A BF01',
  ])('customer and wire-length variant %s keeps its real base model', (specs) => {
    expect(scoreMotherProduct(specs, mother())).toBeGreaterThanOrEqual(0);
    expect(scoreMotherProduct(specs, mother({ specs: 'KTC-51' }))).toBe(-1);
  });

  test('a model with no numeric identity is not matched by a similar text prefix', () => {
    expect(scoreMotherProduct('ABCDE BF01', mother({ specs: 'ABCDEF' }))).toBe(-1);
  });

  test('equal references produce a real ambiguity instead of selecting the first database row', async () => {
    const connection = {
      query: jest.fn().mockResolvedValue([[mother(), mother({ id: 11, code: '100302007' })]]),
    };
    await expect(
      findBestMotherProduct('KTC-50 BF01', contextWith(connection))
    ).rejects.toMatchObject({
      code: 'AMBIGUOUS_MATERIAL',
      extra: {
        candidates: expect.arrayContaining([expect.objectContaining({ code: '100302007' })]),
      },
    });
  });

  test('automatic references use the latest approved BOM and honor custom warehouse constraints', async () => {
    const connection = { query: jest.fn().mockResolvedValue([[mother()]]) };
    await findBestMotherProduct(
      'KTC-50 BF01',
      contextWith(connection, { type: 5, locationIds: [3, 3, 4] })
    );
    const [sql, values] = connection.query.mock.calls[0];
    expect(sql).toContain('bm.approved_by IS NOT NULL');
    expect(sql).toContain('ORDER BY newer.approved_at DESC, newer.id DESC');
    expect(sql).not.toContain('bm.status = 1');
    expect(sql).toContain('m.location_id IN (?,?)');
    expect(values).toEqual([3, 4]);
  });

  test('automatic resolution keeps the complete requested model and returns locked mother/BOM facts', async () => {
    const bom = { id: 100, product_id: 10, status: 1, approved_by: '原审核人', version: 'A' };
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[{ id: 1 }]])
        .mockResolvedValueOnce([[{ id: 126 }]])
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[bom]]),
    };
    const result = await resolveCloneReference(
      { newSpecs: ' KTC-50   BF01 ' },
      contextWith(connection),
      { lock: true }
    );
    expect(result).toMatchObject({
      autoMatched: true,
      source: { code: '100302001' },
      bomId: 100,
      args: { newSpecs: 'KTC-50 BF01', sourceProductKeyword: '100302001' },
      snapshot: { sourceBom: bom },
    });
    expect(connection.query.mock.calls[1][0]).toContain('coding_rules');
    expect(connection.query.mock.calls[2][0]).toContain('categories');
    expect(connection.query.mock.calls[3][0]).toContain('FOR UPDATE');
    expect(connection.query.mock.calls[4][0]).toContain('FOR UPDATE');
  });

  test('an explicit source without a match does not trigger automatic replacement', async () => {
    const connection = { query: jest.fn().mockResolvedValueOnce([[]]) };
    await expect(
      resolveCloneReference(
        { sourceProductKeyword: '100302099', newSpecs: 'KTC-50 BF01' },
        contextWith(connection)
      )
    ).rejects.toThrow('100302099');
    expect(connection.query).toHaveBeenCalledTimes(1);
  });

  test('a requested exact code without a BOM is not replaced by a prefix variant that has one', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          [mother({ code: '100302099' }), mother({ id: 20, code: '100302099-X' })],
        ])
        .mockResolvedValueOnce([[mother({ code: '100302099' })]])
        .mockResolvedValueOnce([[]]),
    };
    await expect(
      resolveCloneReference(
        { sourceProductKeyword: '100302099', newSpecs: 'KTC-50 BF01' },
        contextWith(connection)
      )
    ).rejects.toThrow('100302099');
    expect(connection.query.mock.calls[1][1]).toEqual([10]);
  });

  test('explicit source keeps compatibility with an active draft BOM', async () => {
    const bom = { id: 101, product_id: 10, status: 1, approved_by: null };
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[bom]]),
    };
    const result = await resolveCloneReference(
      { sourceProductKeyword: '100302001', newSpecs: 'KTC-50 BF01' },
      contextWith(connection)
    );
    expect(result).toMatchObject({ autoMatched: false, bom });
    expect(connection.query.mock.calls[2][0]).toContain('(status = 1 OR approved_by IS NOT NULL)');
    expect(connection.query.mock.calls[2][0]).not.toContain('AND approved_by IS NOT NULL');
  });

  test('an explicit cross-model reference remains supported', async () => {
    const reference = mother({ specs: 'KTC-51', code: 'REF51' });
    const bom = { id: 100, product_id: 10, status: 1, approved_by: null };
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[reference]])
        .mockResolvedValueOnce([[reference]])
        .mockResolvedValueOnce([[bom]]),
    };
    const result = await resolveCloneReference(
      { sourceProductKeyword: 'REF51', newSpecs: 'KTC-50 BF01' },
      contextWith(connection)
    );
    expect(result).toMatchObject({ autoMatched: false, source: reference, bom });
  });

  test('recovered automatic reference stays on the originally approved BOM despite a newer draft', async () => {
    const approved = { id: 100, product_id: 10, status: 1, approved_by: '原审核人', version: 'A' };
    const draft = { id: 101, product_id: 10, status: 1, approved_by: null, version: 'B' };
    const connection = {
      query: jest.fn(async (sql, values) => {
        if (sql.includes('FROM coding_rules')) return [[{ id: 1 }]];
        if (sql.includes('FROM categories')) return [[{ id: 126 }]];
        if (sql.includes('FROM materials')) return [[mother()]];
        if (sql.includes('FROM bom_masters')) {
          const rows = [draft, approved].filter(
            (row) =>
              row.product_id === values[0] &&
              (values.length < 2 || row.id === values[1]) &&
              (!sql.includes('approved_by IS NOT NULL') || row.approved_by !== null)
          );
          return [rows.slice(0, 1)];
        }
        throw new Error(`unexpected mock query ${sql}`);
      }),
    };
    const context = {
      ...contextWith(connection),
      cloneReferenceHint: { sourceId: 10, bomId: 100, autoMatched: true },
    };
    const result = await resolveCloneReference(
      { sourceProductKeyword: '100302001', newSpecs: 'KTC-50 BF01' },
      context,
      { lock: true }
    );
    expect(result).toMatchObject({ autoMatched: true, bom: approved, bomId: 100 });
    expect(result.score).toBe(scoreMotherProduct('KTC-50 BF01', mother()));
    expect(result.snapshot).toEqual({ sourceMaterial: mother(), sourceBom: approved });
    const [sql, values] = connection.query.mock.calls.find(([query]) =>
      query.includes('FROM bom_masters')
    );
    expect(sql).toContain('FOR UPDATE');
    expect(values).toEqual([10, 100]);
  });

  test('a recovered source cannot silently switch to a different material ID', async () => {
    const connection = { query: jest.fn().mockResolvedValueOnce([[mother()]]) };
    const context = {
      ...contextWith(connection),
      cloneReferenceHint: { sourceId: 11, bomId: 100, autoMatched: true },
    };
    await expect(
      resolveCloneReference({ sourceProductKeyword: '100302001', newSpecs: 'KTC-50 BF01' }, context)
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED', statusCode: 409 });
    expect(connection.query).toHaveBeenCalledTimes(1);
  });

  test('a recovered hint cannot bypass the current warehouse scope', async () => {
    const connection = { query: jest.fn().mockResolvedValueOnce([[]]) };
    const context = {
      ...contextWith(connection, { type: 5, locationIds: [4] }),
      cloneReferenceHint: { sourceId: 10, bomId: 100, autoMatched: true },
    };
    await expect(resolveCloneReference({ newSpecs: 'KTC-50 BF01' }, context)).rejects.toMatchObject(
      { code: 'OPERATION_TARGET_CHANGED', statusCode: 409 }
    );
    expect(connection.query.mock.calls[0][0]).toContain('m.location_id IN (?)');
    expect(connection.query.mock.calls[0][1]).toEqual([10, 4]);
  });

  test('a recovered automatic BOM whose approval was removed is not replaced by another enabled BOM', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[]]),
    };
    const context = {
      ...contextWith(connection),
      cloneReferenceHint: { sourceId: 10, bomId: 100, autoMatched: true },
    };
    await expect(
      resolveCloneReference({ sourceProductKeyword: '100302001', newSpecs: 'KTC-50 BF01' }, context)
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED', statusCode: 409 });
    expect(connection.query.mock.calls[2][0]).toContain('approved_by IS NOT NULL');
    expect(connection.query.mock.calls[2][1]).toEqual([10, 100]);
  });

  test('invalid stored reference IDs are rejected before database access', async () => {
    const connection = { query: jest.fn() };
    const context = {
      ...contextWith(connection),
      cloneReferenceHint: { sourceId: '10 OR 1=1', bomId: 100, autoMatched: true },
    };
    await expect(resolveCloneReference({ newSpecs: 'KTC-50 BF01' }, context)).rejects.toMatchObject(
      { code: 'OPERATION_TARGET_CHANGED', statusCode: 409 }
    );
    expect(connection.query).not.toHaveBeenCalled();
  });

  test('a reference changed outside the model family is rejected after acquiring its lock', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[mother()]])
        .mockResolvedValueOnce([[{ id: 1 }]])
        .mockResolvedValueOnce([[{ id: 126 }]])
        .mockResolvedValueOnce([[mother({ specs: 'XYZ-999' })]]),
    };
    await expect(
      resolveCloneReference({ newSpecs: 'KTC-50 BF01' }, contextWith(connection), { lock: true })
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
  });

  test('a global pool cannot be substituted for the callers business transaction', async () => {
    await expect(findBestMotherProduct('KTC-50 BF01', { connection: pool })).rejects.toThrow(
      '事务连接'
    );
    expect(pool.query).not.toHaveBeenCalled();
  });
});

describe('clone BOM model length and component quantities', () => {
  const wire = (extra = {}) => ({
    id: 1,
    material_id: 90,
    material_code: '300100001',
    material_name: 'RVV电缆',
    material_specs: '4芯',
    quantity: 9,
    base_quantity: 3,
    unit_name: '米',
    parent_id: 8,
    ref_bom_id: 77,
    ...extra,
  });

  test.each(['HRF-M5B-5M HD01', 'HRF-M5B 5米 HD01'])(
    'model %s updates wire single-unit length while preserving BOM basis and hierarchy',
    (newSpecs) => {
      const original = [
        wire(),
        wire({
          id: 2,
          material_code: '300100002',
          material_name: '螺钉',
          unit_name: '个',
          quantity: 6,
        }),
      ];
      const result = deriveCloneAdjustments(original, { newSpecs });
      expect(result.details[0]).toMatchObject({
        quantity: 15,
        base_quantity: 3,
        parent_id: 8,
        ref_bom_id: 77,
      });
      expect(result.details[1].quantity).toBe(6);
      expect(result.adjustments).toEqual([
        { materialCode: '300100001', materialName: 'RVV电缆', oldQty: 3, newQty: 5, unit: '米' },
      ]);
      expect(original[0].quantity).toBe(9);
    }
  );

  test('explicit component quantity overrides inferred length and normalizes the chosen code', () => {
    const result = deriveCloneAdjustments([wire()], {
      newSpecs: 'HRF-M5B-5M HD01',
      customMaterialKeyword: 'RVV电缆',
      customQuantity: 2.5,
    });
    expect(result.details[0].quantity).toBe(7.5);
    expect(result.args.customMaterialKeyword).toBe('300100001');
    expect(result.adjustments[0].newQty).toBe(2.5);
  });

  test('a distinct customer model without a length leaves all BOM quantities unchanged', () => {
    const original = [wire()];
    const result = deriveCloneAdjustments(original, { newSpecs: 'KTC-50 BF01' });
    expect(result.details).toEqual(original);
    expect(result.details[0]).not.toBe(original[0]);
    expect(result.adjustments).toEqual([]);
  });

  test('inferred metres cannot silently be written as rolls', () => {
    expect(() =>
      deriveCloneAdjustments([wire({ unit_name: '卷' })], { newSpecs: 'HRF-M5B-5M HD01' })
    ).toThrow('单位不是米');
  });

  test('an explicit quantity without a selected component also cannot silently be written as rolls', () => {
    expect(() =>
      deriveCloneAdjustments([wire({ unit_name: '卷' })], {
        newSpecs: 'HRF-M5B HD01',
        customQuantity: 2,
      })
    ).toThrow('单位不是米');
  });

  test('an explicitly chosen component may use its actual non-metre unit', () => {
    const result = deriveCloneAdjustments([wire({ unit_name: '卷' })], {
      newSpecs: 'HRF-M5B HD01',
      customMaterialKeyword: '300100001',
      customQuantity: 2,
    });
    expect(result.adjustments[0]).toMatchObject({ newQty: 2, unit: '卷' });
  });

  test('multiple BOM positions do not receive a guessed custom replacement', () => {
    expect(() =>
      deriveCloneAdjustments([wire(), wire({ id: 2 })], {
        newSpecs: 'HRF-M5B-5M HD01',
        customMaterialKeyword: '300100001',
        customQuantity: 2,
      })
    ).toThrow('多个BOM位置');
  });

  test.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'invalid absolute clone quantity %p is rejected',
    (customQuantity) => {
      expect(() =>
        deriveCloneAdjustments([wire()], { newSpecs: 'HRF-M5B-5M HD01', customQuantity })
      ).toThrow('大于0');
    }
  );
});

describe('mother code continuation in the caller transaction', () => {
  function codeConnection(rows, category = { id: 126, code: '100302' }) {
    return {
      query: jest.fn(async (sql, values = []) => {
        if (sql.includes('FROM coding_rules')) return [[{ id: 1 }]];
        if (sql.includes('FROM categories')) return [category ? [category] : []];
        if (sql.includes('WHERE code = ?')) return [rows.filter((row) => row.code === values[0])];
        if (sql.includes('WHERE code LIKE ?'))
          return [
            rows.filter(
              (row) => row.code.startsWith(values[0].slice(0, -1)) && row.code.length === values[1]
            ),
          ];
        if (sql.includes('WHERE code >= ?'))
          return [
            rows.filter(
              (row) =>
                row.code >= values[0] && row.code <= values[1] && row.code.length === values[2]
            ),
          ];
        throw new Error(`unexpected mock query ${sql}`);
      }),
    };
  }

  test.each([
    ['100302001', { prefix: '100302', digits: 3 }],
    ['10000001', { prefix: '100000', digits: 2 }],
    ['AB0007', { prefix: 'AB', digits: 4 }],
    ['A_0009', { prefix: 'A_', digits: 4 }],
    ['MODEL', null],
  ])('retains original numeric tail semantics for %s', (code, expected) => {
    expect(getCloneCodePattern(code)).toEqual(expected);
  });

  test('ordinary three-digit category continuation reserves soft-deleted codes too', async () => {
    const connection = codeConnection([
      { code: '100302001' },
      { code: '100302005', deleted_at: '2026-11-01' },
    ]);
    expect(await nextCloneCode(mother(), connection)).toBe('100302006');
    expect(
      connection.query.mock.calls
        .filter(([sql]) => sql.includes('FROM materials'))
        .every(([sql]) => !sql.includes('deleted_at'))
    ).toBe(true);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('long numeric component codes stay in their real three-digit category namespace', async () => {
    const connection = codeConnection(
      [
        { code: '300101100125001' },
        { code: '300101100125009', deleted_at: '2026-11-01' },
        { code: '300101100126001' },
      ],
      { id: 462, code: '300101100125' }
    );
    expect(
      await nextCloneCode(mother({ code: '300101100125001', category_id: 462 }), connection)
    ).toBe('300101100125010');
  });

  test('a legacy two-digit mother uses its own prefix despite a different category prefix length', async () => {
    const connection = codeConnection(
      [{ code: '10000001' }, { code: '10000042', deleted_at: '2026-11-01' }],
      { id: 1, code: '1000' }
    );
    expect(await nextCloneCode(mother({ code: '10000001', category_id: 1 }), connection)).toBe(
      '10000043'
    );
  });

  test('four-digit alphanumeric mothers retain literal underscore prefixes', async () => {
    const connection = codeConnection([{ code: 'A_0009' }, { code: 'AZ0009' }], {
      id: 1,
      code: 'A',
    });
    expect(await nextCloneCode(mother({ code: 'A_0009', category_id: 1 }), connection)).toBe(
      'A_0010'
    );
  });

  test('a specified code is honored and an already owned deleted code is rejected', async () => {
    const connection = codeConnection([{ code: 'MY-CODE', deleted_at: '2026-11-01' }]);
    expect(await nextCloneCode(mother(), connection, 'NEW-CODE')).toBe('NEW-CODE');
    await expect(nextCloneCode(mother(), connection, 'MY-CODE')).rejects.toMatchObject({
      code: 'MATERIAL_CODE_EXISTS',
    });
  });

  test('exhausted legacy tails fail instead of widening or wrapping the established code pattern', async () => {
    const connection = codeConnection([{ code: 'AB9999' }], { id: 1, code: 'A' });
    await expect(
      nextCloneCode(mother({ code: 'AB9999', category_id: 1 }), connection)
    ).rejects.toMatchObject({ code: 'MATERIAL_CODE_EXHAUSTED' });
  });

  test('concurrent callers serialize allocation until the first outer transaction writes and commits', async () => {
    const rows = [{ code: '100302004' }];
    let owner = null;
    const waiting = [];
    const connectionFor = (id) => {
      const base = codeConnection(rows);
      const query = base.query;
      return {
        query: jest.fn(async (sql, values) => {
          if (sql.includes('FROM coding_rules')) {
            if (owner !== null && owner !== id)
              await new Promise((resolve) => waiting.push(resolve));
            owner = id;
          }
          return query(sql, values);
        }),
        finish() {
          if (owner === id) {
            owner = null;
            waiting.shift()?.();
          }
        },
      };
    };
    const allocateAndSave = async (id) => {
      const connection = connectionFor(id);
      try {
        const code = await nextCloneCode(mother(), connection);
        rows.push({ code });
        return code;
      } finally {
        connection.finish();
      }
    };
    expect(await Promise.all([allocateAndSave('first'), allocateAndSave('second')])).toEqual([
      '100302005',
      '100302006',
    ]);
    expect(rows.map((row) => row.code)).toEqual(['100302004', '100302005', '100302006']);
  });
});
