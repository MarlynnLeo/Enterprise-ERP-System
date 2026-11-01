jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/config/financeConfig', () => ({ financeConfig: {} }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/services/materialService', () => ({}));
jest.mock('../../src/services/customerService', () => ({
  getAllCustomers: jest.fn(), getCustomerById: jest.fn(), createCustomer: jest.fn(), updateCustomer: jest.fn(),
}));

const customerService = require('../../src/services/customerService');
const SalesDao = require('../../src/database/salesDao');
const salesCustomerController = require('../../src/controllers/business/sales/salesCustomerController');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });

beforeEach(() => jest.clearAllMocks());

test('sales customer creation uses the shared status contract and preserves legacy phone input', async () => {
  customerService.createCustomer.mockResolvedValue({ id: 9, status: 0, contact_phone: '123' });
  const res = response();
  await salesCustomerController.createCustomer({ body: { name: '客户甲', contactPerson: '张三', phone: '123', status: 0 } }, res);
  expect(customerService.createCustomer).toHaveBeenCalledWith({ name: '客户甲', contact_person: '张三', phone: '123', contact_phone: '123', status: 0 });
  expect(res.status).toHaveBeenCalledWith(201);
  expect(res.json.mock.calls[0][0].data).toMatchObject({ id: 9, status: 0 });
});

test('sales customer edits preserve partial updates and give canonical contactPhone precedence', async () => {
  customerService.updateCustomer.mockResolvedValue({ id: 9, status: 1 });
  const res = response();
  await salesCustomerController.updateCustomer({ params: { id: 9 }, body: { contactPhone: '', phone: 'old', status: 1 } }, res);
  expect(customerService.updateCustomer).toHaveBeenCalledWith(9, { contact_phone: '', phone: 'old', status: 1 });
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json.mock.calls[0][0].data).toMatchObject({ id: 9, status: 1 });
});

test('DAO customer reads use the same enabled-state mapping and exclude deleted masters', async () => {
  const customers = [{ id: 9, status: 0 }];
  customerService.getAllCustomers.mockResolvedValue({ items: customers });
  customerService.getCustomerById.mockResolvedValue(customers[0]);
  await expect(SalesDao.getCustomers()).resolves.toEqual(customers);
  expect(customerService.getAllCustomers).toHaveBeenCalledWith(1, null);
  await expect(SalesDao.getCustomer(9)).resolves.toEqual(customers[0]);
  expect(customerService.getCustomerById).toHaveBeenCalledWith(9);
});
