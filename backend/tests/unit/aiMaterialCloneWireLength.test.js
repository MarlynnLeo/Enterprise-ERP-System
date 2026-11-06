jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../../src/config/db');
const {
  deriveCloneAdjustments,
  loadCloneWireLengthContext,
} = require('../../src/services/ai/AIMaterialCloneResolver');

// Business fields from all 45 direct rows of the read-only 2026-11-06 catalog
// snapshot, product 105224001 / HRF-HD62YB2, approved BOM 4642. The main cable,
// both 0.24-metre inner wires, the gland and the two sub-BOM references are real.
const capturedRows = [
  [98929, 10075, '3001007249', '中间带孔双联底座', 'HRF-HD62YB2（2539银喷塑）', '1.0000', 2, '个'],
  [98930, 12806, '3004006006', '橡胶帽', 'HRF-HD62YB 黑色', '1.0000', 2, '个'],
  [98931, 12618, '3004002066', '上脚垫', 'HRF-HD62YB', '3.0000', 2, '个'],
  [98932, 12619, '3004002067', '下脚垫', 'HRF-HD62YB', '2.0000', 2, '个'],
  [98933, 14260, '3009004021', '推杆', 'HRF-HD62YB', '1.0000', 2, '个'],
  [98934, 12113, '3002030003', '弹片', 'HRF-HD62YB', '1.0000', 2, '个'],
  [98935, 12987, '3005003029', '固定件', 'HRF-HD62YB', '1.0000', 2, '个'],
  [98936, 13069, '3005006019', '限位块', 'HRF-HD62YB', '1.0000', 12, '只'],
  [
    98937,
    14985,
    '3012001049',
    '方形微动开关FSK-18',
    'NO+COM HRF-HD62YB 5A 250VAC',
    '1.0000',
    2,
    '个',
  ],
  [98938, 14262, '3009004022', '按钮弹簧', 'HRF-HD62YB 40N', '1.0000', 2, '个'],
  [98939, 15921, '3013001216', '连接板', 'HRF-HD62YB', '1.0000', 7, '片'],
  [98940, 11310, '3001023021', '踏板嫩蓝', 'HRF-M3 PANTONE 3105U', '1.0000', 2, '个'],
  [98941, 14024, '3008002004', '底座', 'HRF-M3', '2.0000', 2, '个', 4224],
  [98942, 11376, '3001028002', '活动轴', 'HRF-M10', '4.0000', 2, '个'],
  [98943, 14152, '3009001121', '活动弹簧（小）', 'HRF-M10 Φ0.45', '4.0000', 2, '个'],
  [98944, 12914, '3005002078', '弹簧', 'HRF-M9 Φ0.7x26', '4.0000', 2, '个'],
  [98945, 14631, '3011001307', '内六角螺钉', 'M3x5', '8.0000', 2, '个'],
  [98946, 14593, '3011001269', '十一字槽盘头螺钉', 'M4x5 （5K1包）', '1.0000', 2, '个'],
  [98947, 14633, '3011001309', '十字槽盘头带弹垫螺钉', 'M4x14', '2.0000', 2, '个'],
  [98948, 14632, '3011001308', '内六角沉头螺丝', 'M3x8', '9.0000', 2, '个'],
  [98949, 11311, '3001023022', '踏板嫩黄', 'HRF-M3 PANTONE 101U', '1.0000', 2, '个'],
  [
    98950,
    13321,
    '3006001090',
    '黑色橡胶电缆线',
    'HRF-HD62YB  五芯线 *0.5平方 黑 黄 棕 蓝 黄绿',
    '2.2000',
    6,
    '米',
  ],
  [98951, 16134, '3999002005', '灰色电缆锁头', 'PG13.5A', '1.0000', 2, '个'],
  [98952, 14918, '3011013001', '黑色扎带', '4x150mm', '3.0000', 2, '个'],
  [98953, 14855, '3011010016', '垫圈', 'M4（铁镀绿色）(1万1包)', '1.0000', 2, '个'],
  [98954, 17137, '4008001012', '珍珠棉隔芯', 'HRF-HD62YB 34*41*8cm', '1.0000', 2, '个'],
  [98955, 17138, '4008001013', '珍珠棉上盖', 'HRF-HD62YB 34*41*1cm', '1.0000', 2, '个'],
  [98956, 16432, '4002002175', '牛皮纸飞机盒', 'HRF-HD62YB 428x342x100mm', '1.0000', 2, '个'],
  [98957, 16211, '4001003002', '外箱', 'KAF-HD101 500*365*357', '0.3300', 2, '个'],
  [98958, 17067, '4005001016', '大外箱塑料袋', 'KCB03 1米x1米（400一袋）', '0.3300', 10, '条'],
  [98959, 13314, '3006001083', '开关盒黑色电线', 'HRF-M5 0.5平方  环保', '0.2400', 6, '米'],
  [98960, 17117, '4007001021', '说明书', 'HRF-HD6', '1.0000', 11, '张'],
  [98961, 16776, '4003005220', '3M胶上脚垫', 'HRF-HD62YB', '3.0000', 11, '张'],
  [98962, 14973, '3012001037', '防水微动开关', 'V05F-1A（2芯0.5平方红白）常开', '2.0000', 2, '个'],
  [98963, 10241, '3001009050', '挡板', 'HRF-M3 HD6', '2.0000', 12, '只'],
  [98964, 14735, '3011002037', '盘头自攻螺钉', 'ST2.9x4x7 平尾', '2.0000', 12, '只'],
  [98965, 13315, '3006001084', '开关盒白色电线', 'HRF-M5 0.5平方  环保', '0.2400', 6, '米'],
  [98966, 13147, '300599901815', '三角底板', 'HRF-HD62YB 银2539', '1.0000', 2, '个', 4142],
  [98967, 14649, '3011001325', '沉头自攻螺钉', 'ST2.9x10', '6.0000', 2, '个'],
  [98968, 14650, '3011001326', '十字槽盘头带弹垫带平垫螺钉', 'M4X8', '1.0000', 2, '个'],
  [98969, 12623, '3004002071', '铁氟龙垫片', '25*20.1*0.8 HRF-MD5', '1.0000', 2, '个'],
  [98970, 14659, '3011001335', '盘头自攻螺钉', 'ST2.6x10 平尾', '2.0000', 2, '个'],
  [98971, 12748, '3004004016', '橡胶护线套', 'HRF-M82', '2.0000', 2, '个'],
  [98972, 14640, '3011001316', '十字盘头带弹垫螺钉', 'M4x8', '2.0000', 2, '个'],
  [98973, 17325, '4003003046', '警示通用标签', 'HRF-HD62', '1.0000', 11, '张'],
];
const approvedSamples = [
  [4648, 99204, 7794, '105224013', 'HRF-HD62YB2-5M', '5.2000'],
  [4649, 99251, 7795, '105224014', 'HRF-HD62YB2-4M', '4.2000'],
  [4656, 99548, 7803, '105224022', 'HRF-HD62YB2-3M', '3.2000'],
  [4867, 109373, 8094, '105224317', 'HRF-HD62YB2-3.5M', '3.7000'],
].map(([bom_id, detail_id, product_id, product_code, product_specs, quantity]) => ({
  bom_id,
  detail_id,
  product_id,
  product_code,
  product_specs,
  material_id: 13321,
  material_code: '3006001090',
  material_name: '黑色橡胶电缆线',
  quantity,
  base_quantity: '1.0000',
  unit_name: '米',
  approved_by: 22,
  approved_at: bom_id === 4867 ? '2026-10-07T03:10:42Z' : '2026-10-07T03:10:40Z',
  status: 1,
}));

function hrfLines() {
  return capturedRows.map(
    ([
      id,
      material_id,
      material_code,
      material_name,
      material_specs,
      quantity,
      unit_id,
      unit_name,
      ref_bom_id = null,
    ]) => ({
      id,
      bom_id: 4642,
      material_id,
      material_code,
      material_name,
      material_specs,
      quantity,
      base_quantity: '1.0000',
      unit_id,
      unit_name,
      level: 1,
      parent_id: 0,
      ref_bom_id,
    })
  );
}

function cable(extra = {}) {
  return { ...hrfLines().find((line) => line.material_code === '3006001090'), ...extra };
}

function trustedContext(nominalLength) {
  return {
    sourceSpecs: 'HRF-HD62YB2',
    nominalLength,
    allowance: 0.2,
    inferredQuantity: nominalLength + 0.2,
    rule: 'approved_family_length',
    reason: '同系列已审核长度变体保留0.2米领料余量',
    samples: approvedSamples,
  };
}

function reference(extra = {}) {
  return {
    source: { id: 7782, code: '105224001', specs: 'HRF-HD62YB2', location_id: 3 },
    bom: { id: 4642, approved_by: 22, approved_at: '2026-10-07T03:10:40Z', status: 1 },
    ...extra,
  };
}

function transaction(rows = approvedSamples) {
  return {
    connection: { query: jest.fn().mockResolvedValue([rows]) },
    authzScope: { type: 5, locationIds: [3] },
  };
}

function expectOnlyChanged(original, result, code, singleQuantity) {
  expect(result.details).toHaveLength(original.length);
  for (let index = 0; index < original.length; index++) {
    const line = original[index];
    expect(result.details[index]).not.toBe(line);
    if (line.material_code === code) {
      expect(result.details[index]).toEqual({
        ...line,
        quantity: singleQuantity * Number(line.base_quantity),
      });
    } else expect(result.details[index]).toEqual(line);
  }
}

beforeEach(() => jest.clearAllMocks());

describe('actual HRF cable versus gland and inner wiring', () => {
  test.each([
    ['HRF-HD62YB2-3M YYW', 3, 3.2],
    ['HRF-HD62YB2-4M YYW', 4, 4.2],
    ['HRF-HD62YB2-3.5M YYW', 3.5, 3.7],
    ['HRF-HD62YB2-5M YYW', 5, 5.2],
  ])('base BOM model %s changes only its main cable', (newSpecs, nominal, expected) => {
    const original = hrfLines();
    const before = JSON.parse(JSON.stringify(original));

    const result = deriveCloneAdjustments(original, { newSpecs }, trustedContext(nominal));

    expect(original).toEqual(before);
    expectOnlyChanged(original, result, '3006001090', expected);
    expect(result.adjustments).toEqual([
      {
        materialCode: '3006001090',
        materialName: '黑色橡胶电缆线',
        oldQty: 2.2,
        newQty: expected,
        unit: '米',
      },
    ]);
    expect(result.details.filter((line) => line.ref_bom_id)).toHaveLength(2);
  });

  test('inner 0.24-metre wires remain unchanged even when the gland is absent', () => {
    const original = hrfLines().filter((line) => line.material_code !== '3999002005');
    const result = deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-4M YYW' });

    expectOnlyChanged(original, result, '3006001090', 4);
  });

  test('the single main cable takes precedence over generic colour wires without a length guess', () => {
    const original = [
      cable(),
      cable({
        material_id: 13628,
        material_code: '3006009029',
        material_name: '红色电线',
        quantity: '0.1200',
      }),
    ];
    const result = deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-4M YYW' });

    expectOnlyChanged(original, result, '3006001090', 4);
  });

  test.each(['灰色电缆锁头', '电缆接头', '电线端子', '电缆固定夹', '电缆护套', '电缆线夹'])(
    '%s is an accessory, including when its unit is wrongly metres',
    (material_name) => {
      const original = [cable({ material_name, unit_name: '米', quantity: '1.0000' })];
      const result = deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-4M YYW' });

      expect(result.details).toEqual(original);
      expect(result.adjustments).toEqual([]);
    }
  );

  test('a screw whose specs mention RVV cable is not a length-bearing cable', () => {
    const original = [
      cable({
        material_name: '固定螺钉',
        material_specs: 'RVV电缆固定用',
        unit_name: '个',
        quantity: '1.0000',
      }),
    ];
    const result = deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-4M YYW' });

    expect(result.details).toEqual(original);
    expect(result.adjustments).toEqual([]);
  });

  test('two real main cables are ambiguous instead of both becoming four metres', () => {
    const original = [
      cable(),
      cable({
        id: 2,
        material_id: 13337,
        material_code: '3006001107',
        material_specs: 'H05RN-F 5*0.5mm',
      }),
    ];

    expect(() => deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-4M YYW' })).toThrow(
      expect.objectContaining({ code: 'AMBIGUOUS_BOM_MATERIAL' })
    );
    expect(original.map((line) => line.quantity)).toEqual(['2.2000', '2.2000']);
  });

  test.each([
    ['3006001090', 4],
    ['3006001083', 0.5],
    ['3999002005', 2],
  ])(
    'an explicit %s per-product quantity remains an absolute user value',
    (customMaterialKeyword, customQuantity) => {
      const original = hrfLines();
      const result = deriveCloneAdjustments(
        original,
        { newSpecs: 'HRF-HD62YB2-4M YYW', customMaterialKeyword, customQuantity },
        trustedContext(4)
      );

      expectOnlyChanged(original, result, customMaterialKeyword, customQuantity);
      expect(result.args.customMaterialKeyword).toBe(customMaterialKeyword);
    }
  );

  test('an explicit length without a code applies only to the main cable and has no automatic allowance', () => {
    const original = hrfLines();
    const result = deriveCloneAdjustments(
      original,
      { newSpecs: 'HRF-HD62YB2-4M YYW', customQuantity: 4 },
      trustedContext(4)
    );

    expectOnlyChanged(original, result, '3006001090', 4);
  });

  test('generic cable wording resolves the real main cable without selecting its gland', () => {
    const original = hrfLines();
    const result = deriveCloneAdjustments(original, {
      newSpecs: 'HRF-HD62YB2-4M YYW',
      customMaterialKeyword: '电缆',
      customQuantity: 4,
    });

    expectOnlyChanged(original, result, '3006001090', 4);
    expect(result.args.customMaterialKeyword).toBe('3006001090');
  });

  test('an explicit code resolves two main cables without changing the other cable', () => {
    const original = [
      cable(),
      cable({
        id: 2,
        material_id: 13337,
        material_code: '3006001107',
        material_specs: 'H05RN-F 5*0.5mm',
      }),
    ];
    const result = deriveCloneAdjustments(original, {
      newSpecs: 'HRF-HD62YB2-4M YYW',
      customMaterialKeyword: '3006001107',
      customQuantity: 3.9,
    });

    expectOnlyChanged(original, result, '3006001107', 3.9);
  });

  test.each(['9990000000', '300600109'])(
    'a nonexistent numeric component code %s is never redirected to the main cable',
    (customMaterialKeyword) => {
      const original = hrfLines();
      expect(() =>
        deriveCloneAdjustments(original, {
          newSpecs: 'HRF-HD62YB2-4M YYW',
          customMaterialKeyword,
          customQuantity: 4,
        })
      ).toThrow('未找到');
      expect(original).toEqual(hrfLines());
    }
  );

  test('an incomplete alphanumeric code is not treated as a real component code', () => {
    const original = [cable({ material_code: 'AB0007' })];
    expect(() =>
      deriveCloneAdjustments(original, {
        newSpecs: 'HRF-HD62YB2-4M YYW',
        customMaterialKeyword: 'AB000',
        customQuantity: 4,
      })
    ).toThrow('未找到');
    expect(original[0].quantity).toBe('2.2000');
  });

  test('main cable quantities preserve a non-unit BOM basis and hierarchy', () => {
    const original = [
      cable({
        quantity: '22.0000',
        base_quantity: '10.0000',
        parent_id: 17,
        level: 2,
        ref_bom_id: 4648,
      }),
    ];
    const result = deriveCloneAdjustments(
      original,
      { newSpecs: 'HRF-HD62YB2-4M YYW' },
      trustedContext(4)
    );

    expectOnlyChanged(original, result, '3006001090', 4.2);
    expect(result.adjustments[0]).toMatchObject({ oldQty: 2.2, newQty: 4.2 });
  });
});

describe('fixed-length components and zero-length mother models', () => {
  function usbLines() {
    return [
      cable({
        id: 1,
        material_id: 13294,
        material_code: '3006001065',
        material_name: '电线+Φ4接线鼻',
        material_specs: '0.5平方128mm白色',
        quantity: '1.0000',
        unit_name: '条',
      }),
      cable({
        id: 2,
        material_id: 13456,
        material_code: '3006004002',
        material_name: '5米USB电缆线（透明蓝）',
        material_specs: '3.0连接器 端子镀金3U',
        quantity: '1.0000',
        unit_name: '条',
      }),
    ];
  }

  test('an existing five-metre USB component remains one piece for a five-metre model', () => {
    const original = usbLines();
    const result = deriveCloneAdjustments(original, { newSpecs: 'HRF-M5B-U-5M YYW' });

    expect(result.details).toEqual(original);
    expect(result.adjustments).toEqual([]);
  });

  test('a different nominal length requires a corresponding non-metre component instead of changing its piece count', () => {
    const original = usbLines();

    expect(() => deriveCloneAdjustments(original, { newSpecs: 'HRF-M5B-U-4M YYW' })).toThrow(
      expect.objectContaining({ code: 'CLONE_WIRE_UNIT_MISMATCH' })
    );
    expect(original.map((line) => line.quantity)).toEqual(['1.0000', '1.0000']);
  });

  test('an explicitly selected USB component keeps its actual piece-count unit', () => {
    const original = usbLines();
    const result = deriveCloneAdjustments(original, {
      newSpecs: 'HRF-M5B-U-5M YYW',
      customMaterialKeyword: '3006004002',
      customQuantity: 2,
    });

    expectOnlyChanged(original, result, '3006004002', 2);
    expect(result.adjustments[0]).toMatchObject({ newQty: 2, unit: '条' });
  });

  test('actual cable stock in rolls still rejects inferred metres', () => {
    expect(() =>
      deriveCloneAdjustments([cable({ unit_name: '卷' })], { newSpecs: 'HRF-HD62YB2-4M YYW' })
    ).toThrow(expect.objectContaining({ code: 'CLONE_WIRE_UNIT_MISMATCH' }));
  });

  test('a zero-metre mother without a main cable retains all inner wiring and its gland', () => {
    const original = hrfLines().filter((line) => line.material_code !== '3006001090');
    const result = deriveCloneAdjustments(
      original,
      { newSpecs: 'HRF-HD62YB2-0M YYW' },
      { sourceSpecs: 'HRF-HD62YB2-0M', nominalLength: 0, inferredQuantity: 0, allowance: 0 }
    );

    expect(result.details).toEqual(original);
    expect(result.adjustments).toEqual([]);
    expect(
      result.details
        .filter((line) => /开关盒.*电线/.test(line.material_name))
        .map((line) => line.quantity)
    ).toEqual(['0.2400', '0.2400']);
  });

  test('an explicit zero per-product quantity keeps the original positive-quantity validation', () => {
    expect(() =>
      deriveCloneAdjustments(hrfLines(), {
        newSpecs: 'HRF-HD62YB2-0M YYW',
        customMaterialKeyword: '3006001090',
        customQuantity: 0,
      })
    ).toThrow('大于0');
  });

  test('a zero-metre model never implicitly deletes the main cable of a different mother', () => {
    const original = hrfLines();
    expect(() => deriveCloneAdjustments(original, { newSpecs: 'HRF-HD62YB2-0M YYW' })).toThrow();
    expect(original).toEqual(hrfLines());
  });
});

describe('approved model length evidence in the caller transaction', () => {
  test('same-length approved mother keeps its existing 4.2-metre usage', async () => {
    const original = [cable({ id: 99251, bom_id: 4649, quantity: '4.2000' })];
    const context = transaction();
    const source = reference({
      source: { id: 7795, code: '105224014', specs: 'HRF-HD62YB2-4M', location_id: 3 },
      bom: { id: 4649, approved_by: 22, approved_at: '2026-10-07T03:10:40Z', status: 1 },
    });
    const args = { newSpecs: 'HRF-HD62YB2-4M YYW' };
    const evidence = await loadCloneWireLengthContext(source, original, args, context);
    const result = deriveCloneAdjustments(original, args, evidence);

    expect(evidence).toMatchObject({
      sourceSpecs: 'HRF-HD62YB2-4M',
      nominalLength: 4,
      inferredQuantity: 4.2,
      allowance: 0.2,
      rule: 'approved_source_length',
    });
    expect(evidence.dependencies.bomIds).toContain(4649);
    expect(evidence.dependencies.detailIds).toContain(99251);
    expect(result.details).toEqual(original);
    expect(result.adjustments).toEqual([]);
  });

  test('new six-metre base variant derives 6.2 from complete approved same-wire standard samples', async () => {
    const context = transaction();
    const args = { newSpecs: 'HRF-HD62YB2-6M YYW' };
    const evidence = await loadCloneWireLengthContext(reference(), hrfLines(), args, context);
    const result = deriveCloneAdjustments(hrfLines(), args, evidence);

    expect(evidence).toMatchObject({
      nominalLength: 6,
      inferredQuantity: 6.2,
      allowance: 0.2,
      rule: 'approved_family_length',
    });
    expect(evidence.samples).toHaveLength(4);
    expect(evidence.dependencies.bomIds).toEqual(expect.arrayContaining([4648, 4649, 4656, 4867]));
    expect(context.connection.query).toHaveBeenCalledTimes(1);
    const [sql, values] = context.connection.query.mock.calls[0];
    expect(sql).toContain('m.location_id IN (?)');
    expect(sql).toContain('FOR SHARE');
    expect(values).toContain(3);
    expect(pool.query).not.toHaveBeenCalled();
    expectOnlyChanged(hrfLines(), result, '3006001090', 6.2);
  });

  test('an approved customer mother keeps its own confirmed allowance instead of another wire type allowance', async () => {
    const original = [
      cable({
        id: 100013,
        bom_id: 4666,
        material_id: 13337,
        material_code: '3006001107',
        material_specs: 'H05RN-F 5*0.5mm',
        quantity: '4.4000',
      }),
    ];
    const context = transaction();
    const source = reference({
      source: { id: 7823, code: '105224042', specs: 'HRF-HD62YB2-4M SHWX', location_id: 3 },
      bom: { id: 4666, approved_by: 22, approved_at: '2026-10-07T03:10:40Z', status: 1 },
    });
    const args = { newSpecs: 'HRF-HD62YB2-6M SHWX2' };
    const evidence = await loadCloneWireLengthContext(source, original, args, context);
    const result = deriveCloneAdjustments(original, args, evidence);

    expect(evidence).toMatchObject({
      inferredQuantity: 6.4,
      allowance: 0.4,
      rule: 'approved_source_length',
    });
    expectOnlyChanged(original, result, '3006001107', 6.4);
  });

  test('without a trusted same-family sample the existing nominal-length rule remains', async () => {
    const context = transaction([]);
    const evidence = await loadCloneWireLengthContext(
      reference(),
      hrfLines(),
      { newSpecs: 'HRF-HD62YB2-6M YYW' },
      context
    );

    expect(evidence).toMatchObject({
      nominalLength: 6,
      inferredQuantity: 6,
      allowance: 0,
      rule: 'nominal_model_length',
    });
    expect(evidence.samples).toEqual([]);
  });

  test('customer and other-wire samples cannot contaminate the standard same-wire allowance', async () => {
    const context = transaction([
      ...approvedSamples,
      {
        ...approvedSamples[0],
        bom_id: 9001,
        detail_id: 90001,
        product_specs: 'HRF-HD62YB2-5M HD01',
        quantity: '5.0000',
      },
      {
        ...approvedSamples[0],
        bom_id: 9002,
        detail_id: 90002,
        material_id: 13337,
        material_code: '3006001107',
        quantity: '5.4000',
      },
      {
        ...approvedSamples[0],
        bom_id: 9003,
        detail_id: 90003,
        product_specs: 'HRF-HD62YB3-5M',
        quantity: '5.5000',
      },
      {
        ...approvedSamples[0],
        bom_id: 9004,
        detail_id: 90004,
        approved_by: null,
        quantity: '5.6000',
      },
    ]);
    const evidence = await loadCloneWireLengthContext(
      reference(),
      hrfLines(),
      { newSpecs: 'HRF-HD62YB2-6M YYW' },
      context
    );

    expect(evidence).toMatchObject({
      inferredQuantity: 6.2,
      allowance: 0.2,
      rule: 'approved_family_length',
    });
    expect(evidence.samples).toHaveLength(4);
  });

  test('inconsistent standard samples are not treated as a universal allowance', async () => {
    const context = transaction([
      approvedSamples[0],
      { ...approvedSamples[1], quantity: '4.5000' },
    ]);
    const evidence = await loadCloneWireLengthContext(
      reference(),
      hrfLines(),
      { newSpecs: 'HRF-HD62YB2-6M YYW' },
      context
    );

    expect(evidence).toMatchObject({
      inferredQuantity: 6,
      allowance: 0,
      rule: 'nominal_model_length',
    });
    expect(evidence.reason).toContain('不一致');
  });

  test('explicit per-product quantity does not query or add model-derived allowance', async () => {
    const context = transaction();
    const evidence = await loadCloneWireLengthContext(
      reference(),
      hrfLines(),
      { newSpecs: 'HRF-HD62YB2-4M YYW', customQuantity: 4 },
      context
    );

    expect(evidence.rule).toBe('explicit_quantity');
    expect(context.connection.query).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('a customer model without a metre suffix does not query length samples', async () => {
    const context = transaction();
    const evidence = await loadCloneWireLengthContext(
      reference(),
      hrfLines(),
      { newSpecs: 'HRF-HD62YB2W YYW' },
      context
    );

    expect(evidence.rule).toBe('no_model_length');
    expect(context.connection.query).not.toHaveBeenCalled();
  });

  test.each([undefined, 4])(
    'evidence remains identical when generic cable wording becomes its actual code with quantity %s',
    async (customQuantity) => {
      const context = transaction();
      const args = {
        newSpecs: 'HRF-HD62YB2-6M YYW',
        customMaterialKeyword: '电缆',
        ...(customQuantity === undefined ? {} : { customQuantity }),
      };
      const generic = await loadCloneWireLengthContext(reference(), hrfLines(), args, context);
      const canonical = await loadCloneWireLengthContext(
        reference(),
        hrfLines(),
        { ...args, customMaterialKeyword: '3006001090' },
        context
      );

      expect(generic).toEqual(canonical);
    }
  );

  test('length evidence cannot use the global pool as the business transaction', async () => {
    await expect(
      loadCloneWireLengthContext(
        reference(),
        hrfLines(),
        { newSpecs: 'HRF-HD62YB2-6M YYW' },
        { connection: pool }
      )
    ).rejects.toThrow('事务连接');
    expect(pool.query).not.toHaveBeenCalled();
  });
});
