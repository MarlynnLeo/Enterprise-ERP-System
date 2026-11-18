/* global beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
  },
}));

jest.mock('../../src/services/FileAccessService', () => ({
  assertBusinessObjectAccess: jest.fn(),
}));

jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(),
}));

const { pool } = require('../../src/config/db');
const FileAccessService = require('../../src/services/FileAccessService');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');

function request(userPermissions = ['basedata:materials:view']) {
  return {
    user: { id: 7 },
    userPermissions,
  };
}

describe('DocumentLinkService authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    FileAccessService.assertBusinessObjectAccess.mockResolvedValue(true);
  });

  test('createLink validates both endpoints before INSERT', async () => {
    const req = request(['*']);
    FileAccessService.assertBusinessObjectAccess
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await expect(
      DocumentLinkService.createLink(
        {
          source_type: 'material',
          source_id: 10,
          target_type: 'bom',
          target_id: 20,
          link_type: 'related',
        },
        null,
        { req }
      )
    ).rejects.toMatchObject({
      code: 'DOCUMENT_LINK_ACCESS_DENIED',
      statusCode: 403,
    });

    expect(FileAccessService.assertBusinessObjectAccess).toHaveBeenCalledTimes(2);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('createLink checks endpoint feature permissions before object access', async () => {
    const req = request(['basedata:materials:view']);

    await expect(
      DocumentLinkService.createLink(
        {
          source_type: 'material',
          source_id: 10,
          target_type: 'finance_voucher',
          target_id: 20,
          link_type: 'reference',
        },
        null,
        { req }
      )
    ).rejects.toMatchObject({
      code: 'DOCUMENT_LINK_ACCESS_DENIED',
      statusCode: 403,
    });

    expect(FileAccessService.assertBusinessObjectAccess).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('deleteLink validates both stored endpoints before DELETE', async () => {
    pool.query.mockResolvedValueOnce([
      [
        {
          source_type: 'material',
          source_id: 10,
          target_type: 'bom',
          target_id: 20,
        },
      ],
    ]);
    FileAccessService.assertBusinessObjectAccess
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    await expect(DocumentLinkService.deleteLink(99, { req: request(['*']) })).rejects.toMatchObject(
      {
        code: 'DOCUMENT_LINK_ACCESS_DENIED',
        statusCode: 403,
      }
    );

    expect(FileAccessService.assertBusinessObjectAccess).toHaveBeenCalledTimes(2);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toMatch(/^SELECT source_type/);
  });

  test('deleteLink returns not found without issuing DELETE', async () => {
    pool.query.mockResolvedValueOnce([[]]);

    await expect(DocumentLinkService.deleteLink(404, { req: request() })).rejects.toMatchObject({
      code: 'DOCUMENT_LINK_NOT_FOUND',
      statusCode: 404,
    });

    expect(FileAccessService.assertBusinessObjectAccess).not.toHaveBeenCalled();
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  test('getLinks checks the requested object and filters unauthorized related objects', async () => {
    pool.query
      .mockResolvedValueOnce([
        [
          {
            id: 1,
            target_type: 'bom',
            target_id: 20,
            target_code: 'B-20',
            link_type: 'related',
            remark: null,
            created_at: new Date(),
          },
        ],
      ])
      .mockResolvedValueOnce([[]]);
    FileAccessService.assertBusinessObjectAccess
      .mockResolvedValueOnce(true) // requested material
      .mockResolvedValueOnce(false); // related BOM

    const links = await DocumentLinkService.getLinks('material', 10, {
      req: request(['*']),
      userPermissions: ['*'],
    });

    expect(links).toEqual([]);
    expect(FileAccessService.assertBusinessObjectAccess).toHaveBeenCalledTimes(2);
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  test('getFullChain checks visited before getDirectLinks and avoids duplicate queries on cycles', async () => {
    const spyDirect = jest.spyOn(DocumentLinkService, 'getDirectLinks');
    pool.query
      // node material:10 -> bom:20
      .mockResolvedValueOnce([
        [
          {
            id: 1,
            target_type: 'bom',
            target_id: 20,
            target_code: 'B-20',
            link_type: 'related',
            remark: null,
            created_at: new Date(),
          },
        ],
      ])
      .mockResolvedValueOnce([[]])
      // node bom:20 -> material:10 (cycle back to starting node passed as string '10')
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([
        [
          {
            id: 1,
            source_type: 'material',
            source_id: 10,
            source_code: 'M-10',
            link_type: 'related',
            remark: null,
            created_at: new Date(),
          },
        ],
      ]);

    const chain = await DocumentLinkService.getFullChain('material', '10', {
      userPermissions: ['*'],
    });

    expect(chain).toHaveLength(2);
    expect(spyDirect).toHaveBeenCalledTimes(2);

    // Pre-populated visited set returns immediately before any DB query
    pool.query.mockClear();
    spyDirect.mockClear();
    const visited = new Set(['material:10']);
    const repeated = await DocumentLinkService.getFullChain('material', 10, visited);
    expect(repeated).toEqual([]);
    expect(spyDirect).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    spyDirect.mockRestore();
  });

  test('getAllLinks enforces safe LIMIT 200', async () => {
    pool.query.mockResolvedValueOnce([[]]);
    await DocumentLinkService.getAllLinks({ source_type: 'material' }, { userPermissions: ['*'] });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toMatch(/LIMIT 200/);
  });
});
