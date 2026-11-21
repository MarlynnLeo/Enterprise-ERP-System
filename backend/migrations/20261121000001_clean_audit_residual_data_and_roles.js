/**
 * 清理审计遗留的演示凭证错挂科目、已下线采购申请工作流僵尸实例与财务人员冗余超管角色绑定
 *
 * 1. 修正 seed-live-finance-data.js 遗漏确认凭证后由旧回填逻辑生成的 AP-INV-202610-002 (JE202610230001)
 *    借方科目：从 220201(暂估) 调整为 1403(原材料)，消除 220201 暂估科目借方倒挂。
 * 2. 停用已从多级审批流引擎下线的 purchase_requisition 工作流模板，并归档遗留的 14 条 in_progress 僵尸实例。
 * 3. 移除已绑定专职财务角色 (cashier / accountant / finance_manager) 的用户身上重复绑定的 admin 超管角色，
 *    恢复出纳/会计职责分离并将超管占比从 20% 降至 6.7%。
 */

exports.up = async function up(knex) {
  // 1. 修正演示种子采购发票 AP-INV-202610-002 的回填凭证借方科目 (220201 暂估 -> 1403 原材料)
  const hasGlEntries = await knex.schema.hasTable('gl_entries');
  const hasGlItems = await knex.schema.hasTable('gl_entry_items');
  const hasGlAccounts = await knex.schema.hasTable('gl_accounts');

  if (hasGlEntries && hasGlItems && hasGlAccounts) {
    const grIrAccount = await knex('gl_accounts')
      .select('id')
      .where('account_code', '220201')
      .first();
    const rawMaterialAccount = await knex('gl_accounts')
      .select('id')
      .where('account_code', '1403')
      .first();

    if (grIrAccount && rawMaterialAccount) {
      const targetEntries = await knex('gl_entries')
        .select('id')
        .whereIn('document_type', ['invoice', 'purchase_invoice'])
        .andWhere('document_number', 'AP-INV-202610-002');
      const entryIds = targetEntries.map((row) => row.id);
      if (entryIds.length > 0) {
        await knex('gl_entry_items')
          .whereIn('entry_id', entryIds)
          .andWhere('account_id', grIrAccount.id)
          .andWhere('debit_amount', 10000)
          .update({
            account_id: rawMaterialAccount.id,
            description: '原材料采购入库 - 发票号: AP-INV-202610-002',
          });
      }
    }
  }

  // 2. 停用已下线的 purchase_requisition 工作流模板并归档遗留的 in_progress 实例
  const hasWfTemplates = await knex.schema.hasTable('workflow_templates');
  if (hasWfTemplates) {
    await knex('workflow_templates')
      .where({ business_type: 'purchase_requisition', is_active: 1 })
      .update({ is_active: 0 });
  }

  const hasWfInstances = await knex.schema.hasTable('workflow_instances');
  if (hasWfInstances) {
    const activePrInstances = await knex('workflow_instances')
      .select('id')
      .where({ business_type: 'purchase_requisition', status: 'in_progress' });
    const instanceIds = activePrInstances.map((row) => row.id);

    if (instanceIds.length > 0) {
      const hasWfNodes = await knex.schema.hasTable('workflow_instance_nodes');
      if (hasWfNodes) {
        const nodes = await knex('workflow_instance_nodes')
          .select('id')
          .whereIn('instance_id', instanceIds);
        const nodeIds = nodes.map((row) => row.id);

        const hasWfApprovers = await knex.schema.hasTable('workflow_node_approvers');
        if (hasWfApprovers && nodeIds.length > 0) {
          await knex('workflow_node_approvers')
            .whereIn('instance_node_id', nodeIds)
            .whereIn('status', ['pending', 'in_progress', 'waiting'])
            .update({ status: 'skipped' });
        }

        await knex('workflow_instance_nodes')
          .whereIn('instance_id', instanceIds)
          .whereIn('status', ['pending', 'in_progress', 'waiting'])
          .update({ status: 'skipped' });
      }

      await knex('workflow_instances')
        .whereIn('id', instanceIds)
        .andWhere('status', 'in_progress')
        .update({
          status: 'cancelled',
          completed_at: knex.fn.now(),
        });
    }
  }

  // 3. 清理已拥有专职财务角色用户的冗余 admin 超管角色绑定
  const hasRoles = await knex.schema.hasTable('roles');
  const hasUserRoles = await knex.schema.hasTable('user_roles');
  if (hasRoles && hasUserRoles) {
    const adminRole = await knex('roles')
      .select('id')
      .where({ code: 'admin', is_super_admin: 1 })
      .first();
    const financeRoles = await knex('roles')
      .select('id')
      .whereIn('code', ['cashier', 'accountant', 'finance_manager'])
      .andWhere('is_super_admin', 0);

    if (adminRole && financeRoles.length > 0) {
      const financeRoleIds = financeRoles.map((row) => row.id);
      const financeUsers = await knex('user_roles')
        .distinct('user_id')
        .whereIn('role_id', financeRoleIds);
      const financeUserIds = financeUsers.map((row) => row.user_id);

      if (financeUserIds.length > 0) {
        await knex('user_roles')
          .where('role_id', adminRole.id)
          .whereIn('user_id', financeUserIds)
          .del();

        // 同步清理因历史冗余超管角色回退而误派给财务人员的待审批工作流节点审批人记录
        const hasWfApprovers = await knex.schema.hasTable('workflow_node_approvers');
        const hasWfNodes = await knex.schema.hasTable('workflow_instance_nodes');
        if (hasWfApprovers && hasWfNodes) {
          const affectedApprovers = await knex('workflow_node_approvers')
            .select('id', 'instance_node_id')
            .whereIn('approver_id', financeUserIds)
            .whereIn('status', ['pending', 'waiting']);

          const affectedNodeIds = [
            ...new Set(affectedApprovers.map((row) => row.instance_node_id)),
          ];
          for (const nodeId of affectedNodeIds) {
            const remaining = await knex('workflow_node_approvers')
              .select('approver_id')
              .where('instance_node_id', nodeId)
              .whereIn('status', ['pending', 'waiting'])
              .whereNotIn('approver_id', financeUserIds)
              .orderBy('sequence', 'asc')
              .orderBy('id', 'asc');

            if (remaining.length > 0) {
              await knex('workflow_node_approvers')
                .where('instance_node_id', nodeId)
                .whereIn('approver_id', financeUserIds)
                .whereIn('status', ['pending', 'waiting'])
                .del();

              await knex('workflow_instance_nodes')
                .where('id', nodeId)
                .whereIn('approver_id', financeUserIds)
                .update({ approver_id: remaining[0].approver_id });
            }
          }
        }
      }
    }
  }
};

exports.down = async function down() {
  // 数据治理与角色收口正向迁移，不逆向回退脏数据
};
