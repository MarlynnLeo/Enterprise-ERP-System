const {
  normalizeMaterialType,
  materialTypeLabel,
  getMaterialCreationToolChoices,
  selectMaterialCreationTool,
} = require('../../src/services/ai/AIMaterialCreationPolicy');

const CREATE = 'create_material';
const COPY = 'clone_material_and_bom';
const sources = ['external', 'internal', 'outsourced'];
const types = ['finished_goods', 'semi_finished', 'component', 'raw_material', 'packaging'];

test.each([
  ['finished_goods', 'finished_goods'],
  ['semi_finished', 'semi_finished'],
  ['component', 'component'],
  ['raw_material', 'raw_material'],
  ['packaging', 'packaging'],
  ['finished_product', 'finished_goods'],
  ['finished', 'finished_goods'],
  ['product', 'finished_goods'],
  ['semi', 'semi_finished'],
  ['semi_finished_goods', 'semi_finished'],
  ['raw', 'raw_material'],
  ['raw_materials', 'raw_material'],
  ['package', 'packaging'],
  ['packing', 'packaging'],
  ['packaging_materials', 'packaging'],
  ['part', 'component'],
  ['parts', 'component'],
  ['auxiliary', 'component'],
  ['  RAW_MATERIALS  ', 'raw_material'],
  ['产成品', 'finished_goods'],
  ['半成品', 'semi_finished'],
  ['零部件', 'component'],
  ['原材料', 'raw_material'],
  ['包装物', 'packaging'],
])('canonical and legacy material type %s resolves to %s', (input, expected) => {
  expect(normalizeMaterialType(input)).toBe(expected);
});

test.each([
  null,
  undefined,
  '',
  '  ',
  false,
  1,
  '105224336',
  '300100001',
  'constructor',
  'UNKNOWN',
  '我想新增零件',
  ['component'],
  { materialType: 'component' },
])('unknown value %p supplies no invented kind or prefix-based classification', (value) => {
  expect(normalizeMaterialType(value)).toBeNull();
  expect(materialTypeLabel(value)).toBe('物料');
});

test.each([
  ['finished_goods', '产成品'],
  ['semi', '半成品'],
  ['parts', '零部件'],
  ['raw_materials', '原材料'],
  ['packing', '包装物'],
])('material labels use the actual kind %s', (value, label) =>
  expect(materialTypeLabel(value)).toBe(label)
);

test.each(types.flatMap((materialType) => sources.map((sourceType) => [materialType, sourceType])))(
  'explicit archive/copy for %s with %s source overrides available BOM and purchase facts',
  (materialType, sourceType) => {
    for (const hasBom of [false, true]) {
      for (const purchased of [false, true]) {
        const facts = { materialType, hasBom, purchased };
        expect(
          selectMaterialCreationTool({ bomAction: 'archive', materialType, sourceType }, facts)
        ).toBe(CREATE);
        expect(
          selectMaterialCreationTool({ bomAction: 'copy', materialType, sourceType }, facts)
        ).toBe(COPY);
      }
    }
    expect(
      getMaterialCreationToolChoices({ bomAction: 'archive', materialType, sourceType })
    ).toEqual([CREATE]);
    expect(getMaterialCreationToolChoices({ bomAction: 'copy', materialType, sourceType })).toEqual(
      [COPY]
    );
  }
);

test.each(
  ['component', 'raw_material', 'packaging'].flatMap((materialType) =>
    sources.map((sourceType) => [materialType, sourceType])
  )
)(
  'automatic %s creation works across %s sourcing without requiring a BOM or a purchase',
  (materialType, sourceType) => {
    for (const hasBom of [false, true]) {
      const facts = { materialType, hasBom, purchased: false };
      expect(selectMaterialCreationTool({ bomAction: 'auto', sourceType }, facts)).toBe(CREATE);
      expect(
        selectMaterialCreationTool(
          { bomAction: 'auto', materialType, sourceType },
          { hasBom, purchased: false }
        )
      ).toBe(CREATE);
    }
    expect(getMaterialCreationToolChoices({ bomAction: 'auto', materialType, sourceType })).toEqual(
      [CREATE]
    );
  }
);

test.each(
  ['finished_goods', 'semi_finished', null].flatMap((materialType) =>
    sources.map((sourceType) => [materialType, sourceType])
  )
)(
  'automatic %s with %s source uses real BOM facts and permits an independent manufacturing archive',
  (materialType, sourceType) => {
    const intent = { bomAction: 'auto', sourceType };
    expect(
      selectMaterialCreationTool(intent, { materialType, hasBom: true, purchased: false })
    ).toBe(COPY);
    expect(
      selectMaterialCreationTool(intent, { materialType, hasBom: false, purchased: false })
    ).toBe(CREATE);
    expect(getMaterialCreationToolChoices({ ...intent, materialType })).toEqual([COPY, CREATE]);
  }
);

test.each(types)(
  'a verified purchased %s creates its archive even when a reference has a BOM',
  (materialType) =>
    expect(
      selectMaterialCreationTool(
        { bomAction: 'auto' },
        { materialType, hasBom: true, purchased: true }
      )
    ).toBe(CREATE)
);

test('a real leaf reference cannot become a BOM-only request because of a generic finished label', () => {
  expect(
    selectMaterialCreationTool(
      { bomAction: 'auto', materialType: 'finished_goods' },
      { materialType: 'parts', hasBom: true, purchased: false }
    )
  ).toBe(CREATE);
  expect(
    selectMaterialCreationTool(
      { bomAction: 'auto', materialType: 'component' },
      { materialType: 'finished_goods', hasBom: true, purchased: false }
    )
  ).toBe(CREATE);
});

test('legacy manufacturing and leaf types share the same decision policy', () => {
  expect(
    selectMaterialCreationTool(
      { bomAction: 'auto', sourceType: 'internal' },
      { materialType: 'raw_materials', hasBom: false, purchased: false }
    )
  ).toBe(CREATE);
  expect(
    selectMaterialCreationTool(
      { bomAction: 'auto', sourceType: 'outsourced' },
      { materialType: 'semi_finished_goods', hasBom: true, purchased: false }
    )
  ).toBe(COPY);
  expect(
    selectMaterialCreationTool(
      { bomAction: 'auto', sourceType: 'outsourced' },
      { materialType: 'semi_finished_goods', hasBom: false, purchased: false }
    )
  ).toBe(CREATE);
});

test('the policy needs authoritative boolean facts and does not mutate intent, facts or shared choices', () => {
  const intent = Object.freeze({ bomAction: 'auto', sourceType: 'internal' });
  const facts = Object.freeze({ hasBom: false, purchased: false });
  expect(selectMaterialCreationTool(intent, facts)).toBe(CREATE);
  expect(selectMaterialCreationTool(intent, { hasBom: true, purchased: 'true' })).toBe(COPY);
  expect(selectMaterialCreationTool(intent, { hasBom: 'false', purchased: false })).toBe(CREATE);
  const choices = getMaterialCreationToolChoices(intent);
  choices.push('unrequested_write');
  expect(getMaterialCreationToolChoices(intent)).toEqual([COPY, CREATE]);
});
