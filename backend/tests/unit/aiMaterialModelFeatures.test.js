/* global describe, expect, test */
const {
  getElectricalModelFeatures,
  hasElectricalVoltageToken,
  buildCloneSpecificationReview,
} = require('../../src/services/ai/aiMaterialModelFeatures');

describe('electrical model features retain the complete non-voltage specification', () => {
  test.each([
    ['K25-17W 440VAC', 'K25-17W', 440, 'AC'],
    [' k25-17w   440v ac ', 'K25-17W', 440, 'AC'],
    ['K25-17W AC440V', 'K25-17W', 440, 'AC'],
    ['K25-17W AC 440 V', 'K25-17W', 440, 'AC'],
    ['K25-17W-440VAC', 'K25-17W', 440, 'AC'],
    ['K25-17W_440VAC', 'K25-17W', 440, 'AC'],
    ['K25-17W-440V-AC', 'K25-17W', 440, 'AC'],
    ['K25-17W-AC-440V', 'K25-17W', 440, 'AC'],
    ['K25-17W440VAC', 'K25-17W', 440, 'AC'],
    ['K25-17-440VAC', 'K25-17', 440, 'AC'],
    ['K25-7W 440VAC', 'K25-7W', 440, 'AC'],
    ['K25-25W 440VAC', 'K25-25W', 440, 'AC'],
    ['HRF-HD62YB2W 440VAC', 'HRF-HD62YB2W', 440, 'AC'],
    ['K25-17W 红 440VAC BF901', 'K25-17W 红 BF901', 440, 'AC'],
    ['K25-17W-RF-440VAC', 'K25-17W-RF', 440, 'AC'],
    ['K25-17W 440VAC 50HZ', 'K25-17W 50HZ', 440, 'AC'],
    ['K22 PL440VAC', 'K22 PL', 440, 'AC'],
    ['K22 PL6VDC', 'K22 PL', 6, 'DC'],
    ['K25-17W 24V DC', 'K25-17W', 24, 'DC'],
    ['K25-17W DC24V', 'K25-17W', 24, 'DC'],
    ['K25-17W-DC-24-V', 'K25-17W', 24, 'DC'],
    ['K25-17W 24.0VDC', 'K25-17W', 24, 'DC'],
    ['K25-17W 0.5VDC', 'K25-17W', 0.5, 'DC'],
    ['K25-17W（440VAC）', 'K25-17W', 440, 'AC'],
    ['440VAC', '', 440, 'AC'],
  ])('%s has one explicit electrical rating', (specs, model, voltage, supply) => {
    expect(getElectricalModelFeatures(specs)).toEqual({ model, voltage, supply });
  });

  test.each([
    undefined,
    null,
    '',
    'K25-17W',
    'V05F-1A',
    'K25-17W 440V',
    'K25-17W 0VAC',
    'K25-17W 220VAC 380VAC',
    'K25-17W 220VAC 220V AC',
    'K25-17W 220VAC 24VDC',
    'K25-17W 220VAC 380V',
    'K25-17W 220-380VAC',
    'K25-17W 220/380VAC',
    'K25-17W AC220-380V',
    'K25-17W 440V AC/DC',
    'K25-17W AC/DC440V',
    'K25-17W AC220VDC',
    'K25-17W DC440VAC',
    'K25-17W AC-440-V-DC',
    'K25-17W 440V AC DC',
    'K25-17W AC 440V DC',
    'K25-17W 220VAC380VAC',
  ])('%s does not establish a unique supply and voltage', (specs) => {
    expect(getElectricalModelFeatures(specs)).toBeNull();
  });

  test.each(['K22 PL440VAC', 'LED220V', 'LED 220VAC/24VDC', '灯座（380V AC）'])(
    'review includes an electrical token in %s without inferring its configuration',
    (specs) => {
      expect(hasElectricalVoltageToken(specs)).toBe(true);
    }
  );

  test.each(['V05F-1A', 'M3x5', 'K25-17W', 'LED24V2', '5M BF901'])(
    '%s has no electrical voltage token',
    (specs) => {
      expect(hasElectricalVoltageToken(specs)).toBe(false);
    }
  );
});

describe('clone specification review reports unverified electrical changes', () => {
  const details = Object.freeze([
    Object.freeze({
      material_code: '200301217',
      material_name: '灯座',
      material_specs: 'K22 PL220VAC',
      quantity: '1.0000',
      base_quantity: '1.0000',
      unit_name: '个',
    }),
    Object.freeze({
      material_code: 'LED-WHITE-6',
      material_name: '白色灯珠',
      material_specs: 'PL6VDC',
      quantity: '2.0000',
      base_quantity: '2.0000',
      unit_name: '个',
    }),
    Object.freeze({
      material_code: 'TEST-SCREW',
      material_name: '螺钉',
      material_specs: 'M3x5',
      quantity: '4.0000',
      unit_name: '个',
    }),
  ]);

  test('voltage change preserves source components, original quantities and full model strings', () => {
    const before = JSON.stringify(details);
    const review = buildCloneSpecificationReview('k25-17w 440vac', ' K25-17W 220V AC ', details);
    expect(review).toEqual({
      type: 'voltage_variant',
      sourceSpecs: ' K25-17W 220V AC ',
      targetSpecs: 'k25-17w 440vac',
      sourceVoltage: 220,
      targetVoltage: 440,
      supply: 'AC',
      sourceSupply: 'AC',
      targetSupply: 'AC',
      components: [
        {
          code: '200301217',
          name: '灯座',
          specs: 'K22 PL220VAC',
          quantity: '1.0000',
          unit: '个',
        },
        {
          code: 'LED-WHITE-6',
          name: '白色灯珠',
          specs: 'PL6VDC',
          quantity: '2.0000',
          unit: '个',
        },
      ],
      message: expect.stringContaining('参考220VAC，目标440VAC'),
    });
    expect(review.message).toContain('创建时完整沿用参考电气子件');
    expect(review.message).toContain('尚未验证');
    expect(review.message).toContain('业务审核');
    expect(review.message.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(details)).toBe(before);
  });

  test('a supply change is reported even when the voltage number is unchanged', () => {
    expect(
      buildCloneSpecificationReview('K25-17W 220VAC', 'K25-17W 220VDC', details)
    ).toMatchObject({
      sourceVoltage: 220,
      targetVoltage: 220,
      supply: 'AC',
      sourceSupply: 'DC',
      targetSupply: 'AC',
      message: expect.stringContaining('参考220VDC，目标220VAC'),
    });
  });

  test('camel and legacy component facts retain raw values and review bare or multiple ratings', () => {
    const review = buildCloneSpecificationReview('K25-17W 440VAC', 'K25-17W 380VAC', [
      { materialCode: 'BARE-V', materialName: '灯珠', specs: 'LED220V', quantity: 2, unit: '只' },
      { m_code: 'DUAL-V', m_name: '电路板', m_specs: '220VAC/24VDC', quantity: 1, u_name: '片' },
      { code: 'SCREW', name: '螺钉', specs: 'M3x5', quantity: 5, unit: '个' },
    ]);
    expect(review.components).toEqual([
      { code: 'BARE-V', name: '灯珠', specs: 'LED220V', quantity: 2, unit: '只' },
      { code: 'DUAL-V', name: '电路板', specs: '220VAC/24VDC', quantity: 1, unit: '片' },
    ]);
  });

  test.each([
    ['K25-17W 440VAC', 'K25-17W AC440V'],
    ['K25-17W 440VAC', 'K25-7W 220VAC'],
    ['K25-17W 红 440VAC', 'K25-17W 蓝 220VAC'],
    ['K25-17W 440VAC BF901', 'K25-17W 220VAC BF902'],
    ['K25-17W 440VAC', 'K25-17W 220/380VAC'],
    ['K25-17W 440VAC', 'K25-17W'],
    ['440VAC', '220VAC'],
  ])('%s and %s do not create a voltage variant review', (targetSpecs, sourceSpecs) => {
    expect(buildCloneSpecificationReview(targetSpecs, sourceSpecs, details)).toBeNull();
  });

  test('review text remains short for long full model strings and missing details', () => {
    const model = 'K25-17W ' + '客户特征'.repeat(100);
    const review = buildCloneSpecificationReview(model + ' 440VAC', model + ' 220VAC', null);
    expect(review.sourceSpecs).toBe(model + ' 220VAC');
    expect(review.targetSpecs).toBe(model + ' 440VAC');
    expect(review.components).toEqual([]);
    expect(review.message.length).toBeLessThanOrEqual(200);
  });
});
