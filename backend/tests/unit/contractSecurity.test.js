/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
let mockActivePerms = [];
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(async () => mockActivePerms),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  attachRequestScope: jest.fn(async () => {}),
}));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { id: 12, userId: 12, username: 'contract_tester' };
    mockActivePerms = req.headers['x-perms']
      ? String(req.headers['x-perms']).split(',').filter(Boolean)
      : [];
    req.userPermissions = mockActivePerms;
    next();
  },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
  assertAccess: jest.fn(async () => true),
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn(async () => 'HT20261118001'),
}));
jest.mock('../../src/services/FileAccessService', () => {
  const actual = jest.requireActual('../../src/services/FileAccessService');
  return {
    normalizeUploadUrl: actual.normalizeUploadUrl,
    bindExistingUploadInTransaction: jest.fn(async (_conn, { fileUrl }) => fileUrl),
  };
});
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const express = require('express');
const request = require('supertest');
const { pool } = require('../../src/config/db');
const FileAccessService = require('../../src/services/FileAccessService');
const ContractService = require('../../src/services/business/ContractService');
const contractRoutes = require('../../src/routes/business/contractRoutes');

const app = express();
app.use(express.json());
app.use('/contracts', contractRoutes);

let conn;

beforeEach(() => {
  jest.clearAllMocks();
  conn = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    query: jest.fn(),
    execute: jest.fn(),
  };
  pool.getConnection.mockResolvedValue(conn);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Contract module full-chain security hardening', () => {
  test('contractRoutes desensitizes responses and enforces requirePriceMutationPermission on POST /, PUT /:id, POST /:id/executions', async () => {
    pool.query.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([
      [
        {
          id: 1,
          code: 'HT001',
          name: '销售合同',
          total_amount: 10000,
          tax_rate: 13,
        },
      ],
    ]);

    const listNoPriceView = await request(app).get('/contracts').set('x-perms', 'contract:view');
    expect(listNoPriceView.status).toBe(200);
    expect(listNoPriceView.body.data.list[0].totalAmount).toBe('***');

    const createBlocked = await request(app)
      .post('/contracts')
      .set('x-perms', 'contract:create')
      .send({
        name: '测试合同',
        type: 'sales',
        party_a: '甲方',
        party_b: '乙方',
        total_amount: 500,
      });
    expect(createBlocked.status).toBe(403);
    expect(createBlocked.body.errorCode).toBe('PRICE_PERMISSION_REQUIRED');

    const updateBlocked = await request(app)
      .put('/contracts/1')
      .set('x-perms', 'contract:edit')
      .send({
        name: '测试合同',
        type: 'sales',
        party_a: '甲方',
        party_b: '乙方',
        total_amount: 600,
      });
    expect(updateBlocked.status).toBe(403);

    const execBlocked = await request(app)
      .post('/contracts/1/executions')
      .set('x-perms', 'contract:edit')
      .send({ execution_type: 'order', business_id: 5, amount: 100 });
    expect(execBlocked.status).toBe(403);
  });

  test('prevents active -> cancelled bypass and blocks rollback to draft or delete for approved/executed contracts', async () => {
    conn.query.mockResolvedValueOnce([
      [{ id: 1, code: 'HT001', name: '已生效合同', status: 'active', workflow_status: 'approved' }],
    ]);
    await expect(ContractService.updateStatus(1, 'cancelled', 12)).rejects.toThrow(
      /不允许从 \[active\] 转换到 \[cancelled\]/
    );

    // Cancelled contract that previously had workflow_status='approved' cannot revert to draft
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 2,
            code: 'HT002',
            name: '历史生效合同',
            status: 'cancelled',
            workflow_status: 'approved',
          },
        ],
      ])
      .mockResolvedValueOnce([[undefined]]);
    await expect(ContractService.updateStatus(2, 'draft', 12)).rejects.toThrow(
      /禁止取消或回退草稿/
    );

    // Cancelled contract with executions cannot revert to draft
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 3,
            code: 'HT003',
            name: '有履约合同',
            status: 'cancelled',
            workflow_status: 'not_started',
          },
        ],
      ])
      .mockResolvedValueOnce([[{ id: 99 }]]);
    await expect(ContractService.updateStatus(3, 'draft', 12)).rejects.toThrow(
      /禁止取消或回退草稿/
    );

    // Unapproved cancelled draft reverting to draft clears workflow state
    jest.spyOn(ContractService, 'getById').mockResolvedValueOnce({ id: 4, status: 'draft' });
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 4,
            code: 'HT004',
            name: '草稿取消合同',
            status: 'cancelled',
            workflow_status: 'rejected',
            workflow_instance_id: 55,
          },
        ],
      ])
      .mockResolvedValueOnce([[undefined]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    await ContractService.updateStatus(4, 'draft', 12);
    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "workflow_status = 'not_started', workflow_instance_id = NULL, workflow_error = NULL"
      ),
      [4]
    );

    // Approved contract cannot be deleted even if status was tampered to cancelled
    conn.query.mockResolvedValueOnce([
      [{ id: 5, status: 'cancelled', workflow_status: 'approved' }],
    ]);
    await expect(ContractService.delete(5)).rejects.toThrow(/已生效过的合同不能删除/);
  });

  test('validates high-precision item decimals and reconciles items amount sum with total_amount (tolerance <= 0.01)', async () => {
    const base = {
      name: '精度校验合同',
      type: 'purchase',
      party_a: '本公司',
      party_b: '供应商A',
    };

    await expect(
      ContractService.create(
        {
          ...base,
          total_amount: '100.00',
          items: [{ quantity: -1, unit_price: 100, amount: 100, tax_amount: 0 }],
        },
        12
      )
    ).rejects.toThrow(/数量必须为有效的非负数值/);

    await expect(
      ContractService.create(
        {
          ...base,
          total_amount: '100.00',
          items: [
            {
              quantity: '1',
              unit_price: '33.33',
              amount: '33.33',
              tax_rate: '13',
              tax_amount: '4.33',
            },
            {
              quantity: '1',
              unit_price: '66.60',
              amount: '66.60',
              tax_rate: '13',
              tax_amount: '8.66',
            },
          ],
        },
        12
      )
    ).rejects.toThrow(/合同明细金额合计与表头合同总金额不一致/);

    // 0.1 + 0.2 = 0.30 exact Decimal check & within 0.01 tolerance passes validation
    jest.spyOn(ContractService, 'getById').mockResolvedValueOnce({ id: 10, code: 'HT20261118001' });
    conn.query
      .mockResolvedValueOnce([{ insertId: 10 }])
      .mockResolvedValueOnce([{ insertId: 101 }])
      .mockResolvedValueOnce([{ insertId: 102 }]);
    const created = await ContractService.create(
      {
        ...base,
        total_amount: '0.30',
        items: [
          { quantity: '1', unit_price: '0.1', amount: '0.1', tax_rate: '13', tax_amount: '0.01' },
          { quantity: '1', unit_price: '0.2', amount: '0.2', tax_rate: '13', tax_amount: '0.03' },
        ],
      },
      12
    );
    expect(created).toMatchObject({ id: 10 });
  });

  test('rejects dangerous or external attachment_urls and binds /uploads/ attachments in transaction', async () => {
    const base = {
      name: '附件合同',
      type: 'sales',
      party_a: '甲方',
      party_b: '乙方',
      total_amount: 0,
    };

    for (const badUrl of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://evil.example.com/uploads/a.pdf',
      '/uploads/../../etc/passwd',
    ]) {
      await expect(
        ContractService.create({ ...base, attachment_urls: [badUrl] }, 12)
      ).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(pool.getConnection).not.toHaveBeenCalled();

    jest.spyOn(ContractService, 'getById').mockResolvedValueOnce({ id: 21 });
    conn.query.mockResolvedValueOnce([{ insertId: 21 }]);
    await ContractService.create(
      { ...base, attachment_urls: ['/uploads/contracts/2026/scan.pdf'] },
      12
    );
    expect(FileAccessService.bindExistingUploadInTransaction).toHaveBeenCalledWith(conn, {
      userId: 12,
      fileUrl: '/uploads/contracts/2026/scan.pdf',
      businessType: 'contract',
      businessId: 21,
    });

    // Foreign user's temporary upload triggers 403 and rolls back contract insert
    FileAccessService.bindExistingUploadInTransaction.mockRejectedValueOnce(
      Object.assign(new Error('只能绑定自己上传的临时文件'), { code: 'FILE_OWNER_MISMATCH' })
    );
    conn.query.mockResolvedValueOnce([{ insertId: 22 }]);
    await expect(
      ContractService.create(
        { ...base, attachment_urls: ['/uploads/contracts/2026/other-user.pdf'] },
        12
      )
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(conn.rollback).toHaveBeenCalled();
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });
});
