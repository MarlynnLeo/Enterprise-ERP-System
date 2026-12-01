'use strict';

/**
 * 为计划员角色（production_planner / production_planning）开放生产管理模块下的全部菜单与权限。
 * 仅同步这两个角色，不影响其他角色现有自定义授权；同时更新角色描述避免语义误导。
 */
const RoleAccessService = require('../src/services/RoleAccessService');

const TARGET_ROLE_CODES = ['production_planner', 'production_planning'];

exports.up = async function up(knex) {
  await knex.transaction(async (trx) => {
    await trx('roles')
      .where({ code: 'production_planner' })
      .update({
        description: '生产管理模块全权限计划员（含生产计划审批与生产全业务流程）',
      });

    await RoleAccessService.applyRolesWithKnex(trx, { roleCodes: TARGET_ROLE_CODES });
  });

  try {
    const PermissionService = require('../src/services/PermissionService');
    await PermissionService.clearUserPermissionsCache();
  } catch {
    // 迁移离线执行时允许跳过运行时内存缓存清理
  }
};

exports.down = async function down() {
  // 角色权限同步为增量授权收敛，不做自动回退以免误回收后续运营授权。
};
