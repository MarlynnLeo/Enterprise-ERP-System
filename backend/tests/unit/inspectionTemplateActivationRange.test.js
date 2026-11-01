/* global jest, beforeEach, test, expect */
jest.mock('../../src/models', () => ({
  sequelize: { transaction: jest.fn(), query: jest.fn(), fn: jest.fn(), col: jest.fn(), where: jest.fn() },
  InspectionTemplate: { findByPk: jest.fn(), update: jest.fn(), findAll: jest.fn(), findOne: jest.fn() },
  TemplateItemMapping: { count: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/codeGenerator', () => ({ generateTemplateCode: jest.fn() }));
jest.mock('../../src/services/business/quality/DocxInspectionTemplateParser', () => ({}));
const db = require('../../src/models');
const controller = require('../../src/controllers/business/quality/InspectionTemplateController');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
let transaction;
beforeEach(() => {
  jest.clearAllMocks();
  transaction = { commit: jest.fn(), rollback: jest.fn() };
  db.sequelize.transaction.mockResolvedValue(transaction);
  db.TemplateItemMapping.count.mockResolvedValue(1);
  db.sequelize.query.mockImplementation(async (sql, options) => sql.includes('SELECT id FROM materials')
    ? [options.replacements.map(id => ({ id }))] : [[]]);
  db.InspectionTemplate.findOne.mockResolvedValue(null);
});
test.each(['[1,', '{"id":1}', '[1,"unknown"]', [], [0]])('invalid dedicated range %j cannot activate a template', async materialTypes => {
  db.InspectionTemplate.findByPk.mockResolvedValue({ id: 10, is_general: false, inspection_type: 'final', material_types: materialTypes });
  const res = response();
  await controller.updateTemplateStatus({ params: { id: 10 }, body: { status: 'active' } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.InspectionTemplate.update).not.toHaveBeenCalled();
  expect(transaction.rollback).toHaveBeenCalledTimes(1);
  expect(transaction.commit).not.toHaveBeenCalled();
});
test('valid material range is checked before status update and commits', async () => {
  db.InspectionTemplate.findByPk.mockResolvedValue({ id: 10, is_general: false, inspection_type: 'final', material_types: '[2,3]' });
  const res = response();
  await controller.updateTemplateStatus({ params: { id: 10 }, body: { status: 'active' } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(db.InspectionTemplate.findOne).toHaveBeenCalledTimes(2);
  expect(db.InspectionTemplate.findOne.mock.calls.every(([options]) => options.lock === true)).toBe(true);
  expect(db.sequelize.query.mock.calls[0][0]).toContain('ORDER BY id FOR UPDATE');
  expect(transaction.commit).toHaveBeenCalledTimes(1);
});
test('damaged active material range fails the occupied-material read instead of returning an incomplete success', async () => {
  db.InspectionTemplate.findAll.mockResolvedValue([{ id: 10, material_types: '[2,' }]);
  const res = response();
  await controller.getOccupiedMaterials({ query: { inspectionType: 'final' } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json.mock.calls[0][0].success).toBe(false);
});

test.each([{ inspectionType: 'final' }, { inspection_type: 'final' }])('occupied-material filters normalize HTTP query %j at the field boundary', async query => {
  db.InspectionTemplate.findAll.mockResolvedValue([]);
  const res = response();
  await controller.getOccupiedMaterials({ query }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(db.InspectionTemplate.findAll).toHaveBeenCalledWith(expect.objectContaining({
    where: { status: 'active', is_general: false, inspection_type: 'final' },
  }));
});
