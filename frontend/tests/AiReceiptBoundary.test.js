import { expect, test } from 'vitest';
import { normalizeAiReceiptGuardFlags } from '@/utils/aiReceiptBoundary';
import { buildAiBomMutationForm } from '@/utils/aiBomMutationForm';
import { buildAiMaterialCreationForm } from '@/utils/aiMaterialCreationForm';

const bomReceipt = () => ({
  success: true,
  executed: true,
  type: 'bom_quantity_updated',
  data: {
    bom_id: 5131,
    status: 'draft',
    approval_status: 'unapproved',
    product: { product_code: 'P-1', product_name: '成品' },
    material: { material_code: 'M-1', material_name: '子件', unit_name: '件' },
    old_quantity: 0,
    new_quantity: 1,
  },
});
const materialReceipt = () => ({
  success: true,
  executed: true,
  type: 'material_created',
  data: {
    material_code: 'M-1',
    material_name: '新物料',
    specs: 'S-1',
    unit_name: '件',
    safety_stock: 0,
  },
});
const helpers = {
  cellValue: (value) => (value == null ? '—' : String(value)),
  factsFrom: (value) =>
    Object.entries(value).map(([label, item]) => ({ label, value: String(item) })),
};
const builders = [
  {
    kind: 'BOM',
    receipt: bomReceipt,
    build: (result) => buildAiBomMutationForm(result, { code: 'draft' }, {}),
  },
  {
    kind: 'material',
    receipt: materialReceipt,
    build: (result) => buildAiMaterialCreationForm(result, { code: 'completed' }, {}, helpers),
  },
];

test.each([
  { isConsensus: true },
  { is_consensus: true },
  { isConsensus: false, is_consensus: true },
  { isConsensus: true, is_consensus: false },
  { is_consensus: 'false' },
])('a restrictive legacy or conflicting consensus flag remains restrictive: %j', (flags) => {
  expect(normalizeAiReceiptGuardFlags(flags)).toEqual({ isConsensus: true });
});

test.each([
  null,
  undefined,
  {},
  { isConsensus: false },
  { is_consensus: 0 },
  { isConsensus: 0, is_consensus: '' },
])('absent and false flags remain false: %j', (value) => {
  expect(normalizeAiReceiptGuardFlags(value)).toEqual({ isConsensus: false });
});

test.each(builders)(
  '$kind saved forms reject top-level and nested conflicting consensus without mutating receipts',
  ({ receipt, build }) => {
    for (const flags of [
      { is_consensus: true },
      { isConsensus: false, is_consensus: true },
      { isConsensus: true, is_consensus: false },
    ]) {
      for (const nested of [false, true]) {
        const result = receipt();
        Object.assign(nested ? result.data : result, flags);
        const before = structuredClone(result);
        expect(build(result)).toBeNull();
        expect(result).toEqual(before);
      }
    }
  }
);

test('legacy BOM facts still display exact identities and zero quantities after guard normalization', () => {
  const result = bomReceipt();
  result.is_consensus = false;
  result.data.isConsensus = false;
  const before = structuredClone(result);
  const form = builders[0].build(result);
  expect(form.factGroups.find((group) => group.key === 'bom').fields).toContainEqual({
    label: 'BOM编号',
    value: '5131',
  });
  expect(form.factGroups.find((group) => group.key === 'material').fields).toEqual(
    expect.arrayContaining([
      { label: '物料编码', value: 'M-1' },
      { label: '原单台用量', value: '0' },
    ])
  );
  expect(result).toEqual(before);
});

test('legacy material fields and safety-stock zero remain unchanged after guard normalization', () => {
  const result = materialReceipt();
  result.isConsensus = false;
  result.data.is_consensus = false;
  const before = structuredClone(result);
  const form = builders[1].build(result);
  expect(form.factGroups.find((group) => group.key === 'material').fields).toEqual(
    expect.arrayContaining([
      { label: '编码', value: 'M-1' },
      { label: '名称', value: '新物料' },
      { label: '安全库存', value: '0' },
    ])
  );
  expect(result).toEqual(before);
});
