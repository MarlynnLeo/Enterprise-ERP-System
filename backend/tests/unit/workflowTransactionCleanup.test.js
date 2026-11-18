jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn().mockResolvedValue(false),
}));

const { pool } = require('../../src/config/db');
const workflow = require('../../src/services/business/WorkflowService');

const template = () => ({
  code: 'WF-AUDIT',
  name: '审批',
  business_type: 'purchase_order',
  nodes: [
    {
      node_name: '审核',
      node_type: 'approval',
      approver_type: 'role',
      approver_ids: ['purchase_manager'],
    },
  ],
});
const startInput = () => ({ business_type: 'purchase_order', business_id: 42, initiator_id: 9 });
const operations = [
  ['start', () => workflow.startWorkflow(startInput())],
  [
    'approve',
    () => workflow.handleApproval({ instance_id: 1, node_id: 2, action: 'reject', approver_id: 7 }),
  ],
  ['withdraw', () => workflow.withdrawWorkflow(1, 9)],
  ['create template', () => workflow.createTemplate(template(), 9)],
  ['update template', () => workflow.updateTemplate(1, template(), 9)],
];

let conn;
beforeEach(() => {
  jest.clearAllMocks();
  conn = {
    beginTransaction: jest.fn().mockResolvedValue(),
    commit: jest.fn().mockResolvedValue(),
    rollback: jest.fn().mockResolvedValue(),
    release: jest.fn().mockResolvedValue(),
    destroy: jest.fn().mockResolvedValue(),
    query: jest.fn(async (sql) => {
      if (/SELECT id, status\s+FROM workflow_instances/.test(sql)) return [[]];
      if (sql.includes('FROM workflow_instance_nodes win'))
        return [[{ id: 100, approver_type: 'self' }]];
      if (sql.includes('FROM workflow_node_approvers')) return [[{ id: 3, approver_id: 7 }]];
      if (sql.includes('FROM workflow_instance_nodes') && sql.includes('WHERE id = ?'))
        return [
          [
            {
              id: 2,
              instance_id: 1,
              allow_self_approval: 0,
              approver_type: 'user',
            },
          ],
        ];
      if (sql.includes('FROM workflow_instances'))
        return [
          [
            {
              id: 1,
              status: 'in_progress',
              initiator_id: 9,
              business_type: 'purchase_order',
              business_id: 42,
            },
          ],
        ];
      if (sql.includes('FROM workflow_templates'))
        return [
          [
            {
              id: 1,
              code: 'WF-AUDIT',
              business_type: 'purchase_order',
              version: 1,
              created_by: 9,
            },
          ],
        ];
      if (sql.includes('FROM users')) return [[{ username: 'auditor' }]];
      return [{ insertId: 11, affectedRows: 1 }];
    }),
  };
  pool.getConnection.mockResolvedValue(conn);
  pool.query.mockImplementation(async (sql) =>
    sql.includes('FROM workflow_templates')
      ? [[{ id: 10, business_type: 'purchase_order' }]]
      : [[{ id: 100, node_type: 'approval', approver_type: 'self' }]]
  );
  for (const method of [
    '_assertBusinessReadyForWorkflow',
    '_assignApprover',
    '_updateBusinessWorkflowLink',
    '_logAction',
    '_onWorkflowRejected',
    '_onWorkflowWithdrawn',
    '_insertTemplateNode',
  ]) {
    jest.spyOn(workflow, method).mockResolvedValue();
  }
  jest.spyOn(workflow, 'getInstanceById').mockResolvedValue({ id: 1, status: 'rejected' });
  jest.spyOn(workflow, 'getTemplateById').mockResolvedValue({ id: 11 });
});

test.each(operations)(
  '%s preserves the business failure and discards a connection after rollback fails',
  async (_name, run) => {
    const businessError = Object.assign(new Error('业务保存失败'), { code: 'ER_LOCK_DEADLOCK' });
    conn.query.mockRejectedValueOnce(businessError);
    conn.rollback.mockRejectedValueOnce(new Error('回滚断连'));

    await expect(run()).rejects.toBe(businessError);

    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).not.toHaveBeenCalled();
    expect(conn.destroy).toHaveBeenCalledTimes(1);
  }
);

test.each(operations)(
  '%s retains confirmed success when releasing its committed connection fails',
  async (_name, run) => {
    conn.release.mockImplementationOnce(() => {
      throw new Error('释放异常');
    });

    await expect(run()).resolves.toBeDefined();

    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.rollback).not.toHaveBeenCalled();
    expect(conn.destroy).toHaveBeenCalledTimes(1);
  }
);

test.each(operations)(
  '%s propagates an unacknowledged commit rather than declaring success',
  async (_name, run) => {
    const commitError = Object.assign(new Error('提交回执断连'), {
      code: 'PROTOCOL_CONNECTION_LOST',
    });
    conn.commit.mockRejectedValueOnce(commitError);

    await expect(run()).rejects.toBe(commitError);

    expect(conn.rollback).toHaveBeenCalledTimes(1);
  }
);

test('start does not finalize a caller-owned transaction after successful creation', async () => {
  conn.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM workflow_templates')) return [[{ id: 10 }]];
    if (sql.includes('FROM workflow_template_nodes')) return [[{ id: 100, node_type: 'approval' }]];
    if (/SELECT id, status\s+FROM workflow_instances/.test(sql)) return [[]];
    if (sql.includes('FROM workflow_instance_nodes win'))
      return [[{ id: 100, approver_type: 'self' }]];
    return [{ insertId: 11 }];
  });

  await expect(workflow.startWorkflow({ ...startInput(), connection: conn })).resolves.toEqual(
    expect.objectContaining({ instance_id: 11 })
  );

  for (const method of ['beginTransaction', 'commit', 'rollback', 'release', 'destroy']) {
    expect(conn[method]).not.toHaveBeenCalled();
  }
});

test('start leaves rollback and release ownership with the caller on failure', async () => {
  conn.query
    .mockResolvedValueOnce([[{ id: 10 }]])
    .mockResolvedValueOnce([[{ id: 100, node_type: 'approval' }]]);
  const error = new Error('外部事务保存失败');
  jest.spyOn(workflow, '_assertBusinessReadyForWorkflow').mockRejectedValueOnce(error);

  await expect(workflow.startWorkflow({ ...startInput(), connection: conn })).rejects.toBe(error);

  for (const method of ['beginTransaction', 'commit', 'rollback', 'release', 'destroy']) {
    expect(conn[method]).not.toHaveBeenCalled();
  }
});
