/**
 * costConfigController.js
 * @description 补料原因配置与GL映射控制器
 * @date 2026-06-11
 */

const db = require('../../../config/db');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const BusinessError = require('../../../utils/BusinessError');

module.exports = {
  getClosingAccounts: async (_req, res) => {
    try {
      const { accountingConfig } = require('../../../config/accountingConfig');
      await accountingConfig.loadFromDatabase(db);
      return ResponseHandler.success(res, {
        productionCostCode: accountingConfig.getAccountCode('PRODUCTION_COST'),
        workInProcessCode: accountingConfig.getAccountCode('WORK_IN_PROCESS'),
        wipCode: accountingConfig.getAccountCode('WIP'),
      });
    } catch (error) {
      logger.error('获取成本结转科目失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  saveClosingAccounts: async (req, res) => {
    try {
      const { productionCostCode, workInProcessCode } = req.body || {};
      const { accountingConfig } = require('../../../config/accountingConfig');
      await accountingConfig.saveToDatabase(db, {
        PRODUCTION_COST: productionCostCode,
        WORK_IN_PROCESS: workInProcessCode,
        WIP: workInProcessCode,
      });
      return ResponseHandler.success(res, {}, '成本结转科目保存成功');
    } catch (error) {
      logger.error('保存成本结转科目失败:', error);
      if (BusinessError.is(error))
        return BusinessError.handleError(res, error, '保存成本结转科目失败', ResponseHandler);
      return ResponseHandler.error(res, error);
    }
  },

  // =========================================================================
  // 补料原因配置 API
  // =========================================================================

  /**
   * 获取补料原因列表
   */
  getSupplementReasons: async (req, res) => {
    try {
      const [reasons] = await db.pool.execute(
        'SELECT id, reason_code, reason_name, is_included_in_cost, is_active, created_at, updated_at FROM cost_supplement_configs ORDER BY created_at DESC'
      );
      return ResponseHandler.success(res, reasons);
    } catch (error) {
      logger.error('获取补料原因失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  /**
   * 保存补料原因 (新增或更新)
   */
  saveSupplementReason: async (req, res) => {
    try {
      const body = mapKeysToSnake(req.body || {});
      const { reason_code, reason_name } = body;
      const isIncludedInCost =
        body.is_included_in_cost !== undefined ? body.is_included_in_cost : 1;
      const isActive = body.is_active !== undefined ? body.is_active : 1;
      const id = req.params.id || body.id;
      logger.debug('Supplement reason payload normalized', {
        id,
        reasonCode: reason_code,
        hasReasonName: Boolean(reason_name),
        isIncludedInCost: Boolean(isIncludedInCost),
        isActive: Boolean(isActive),
      });

      if (!reason_code || !reason_name) {
        return ResponseHandler.error(res, '原因代码和名称不能为空');
      }

      if (id) {
        // 更新
        await db.pool.execute(
          `UPDATE cost_supplement_configs
                     SET reason_code = ?, reason_name = ?, is_included_in_cost = ?, is_active = ?
                     WHERE id = ?`,
          [reason_code, reason_name, isIncludedInCost, isActive, id]
        );
      } else {
        // 新增
        await db.pool.execute(
          `INSERT INTO cost_supplement_configs (reason_code, reason_name, is_included_in_cost, is_active)
                     VALUES (?, ?, ?, ?)`,
          [reason_code, reason_name, isIncludedInCost, isActive]
        );
      }
      return ResponseHandler.success(res, { message: '保存成功' });
    } catch (error) {
      logger.error('保存补料原因失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  /**
   * 删除补料原因
   */
  deleteSupplementReason: async (req, res) => {
    try {
      const { id } = req.params;
      await db.pool.execute('DELETE FROM cost_supplement_configs WHERE id = ?', [id]);
      return ResponseHandler.success(res, { message: '删除成功' });
    } catch (error) {
      logger.error('删除补料原因失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  // ==================== 财务合规接口 (GL Integration) ====================

  /**
   * 获取总账科目列表
   */
  getGLAccounts: async (req, res) => {
    try {
      const [accounts] = await db.pool.execute(
        'SELECT id, account_code, account_name, account_type, parent_id, is_debit, is_active, currency_code, description, created_at, updated_at, type, opening_debit, opening_credit, opening_balance_date, opening_balance_set, opening_source_type, opening_source_details, opening_source_updated_at, has_customer, has_supplier, has_employee, has_department, has_project FROM gl_accounts ORDER BY account_code'
      );
      return ResponseHandler.success(res, accounts);
    } catch (error) {
      logger.error('获取科目列表失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  /**
   * 获取科目映射配置
   */
  getGLMappings: async (req, res) => {
    try {
      const [mappings] = await db.pool.execute(`
                SELECT m.id, m.mapping_key, m.mapping_name, m.account_id, m.description, m.updated_at, a.account_code, a.account_name
                FROM gl_account_mappings m
                LEFT JOIN gl_accounts a ON m.account_id = a.id
                ORDER BY m.id
            `);
      return ResponseHandler.success(res, mappings);
    } catch (error) {
      logger.error('获取科目映射失败:', error);
      return ResponseHandler.error(res, error);
    }
  },

  /**
   * 保存科目映射
   */
  saveGLMapping: async (req, res) => {
    let connection;
    try {
      const rawMappings = req.body?.mappings;
      if (!Array.isArray(rawMappings) || rawMappings.length === 0) {
        throw new BusinessError('请提供至少一项完整的科目映射', null, 'VALIDATION_ERROR');
      }
      const mappings = rawMappings.map((raw) => {
        const item = mapKeysToSnake(raw || {});
        const mappingKey = typeof item.mapping_key === 'string' ? item.mapping_key.trim() : '';
        const accountId = Number(item.account_id);
        if (!mappingKey || !Number.isInteger(accountId) || accountId <= 0) {
          throw new BusinessError('科目映射必须填写业务类型和有效科目', null, 'VALIDATION_ERROR');
        }
        return { mapping_key: mappingKey, account_id: accountId };
      });
      const keys = mappings.map((item) => item.mapping_key);
      if (new Set(keys).size !== keys.length) {
        throw new BusinessError('同一业务类型不能重复配置科目', null, 'VALIDATION_ERROR');
      }
      connection = await db.pool.getConnection();
      await connection.beginTransaction();
      const [existingMappings] = await connection.execute(
        `SELECT mapping_key FROM gl_account_mappings WHERE mapping_key IN (${keys.map(() => '?').join(',')}) FOR UPDATE`,
        keys
      );
      const existingKeys = new Set(existingMappings.map((item) => item.mapping_key));
      if (keys.some((key) => !existingKeys.has(key))) {
        throw new BusinessError('部分业务类型已不存在，请刷新后重新配置', null, 'VALIDATION_ERROR');
      }
      const accountIds = [...new Set(mappings.map((item) => item.account_id))];
      const [accounts] = await connection.execute(
        `SELECT a.id, a.is_active,
                (SELECT COUNT(*) FROM gl_accounts child WHERE child.parent_id = a.id) AS child_count
         FROM gl_accounts a WHERE a.id IN (${accountIds.map(() => '?').join(',')}) FOR UPDATE`,
        accountIds
      );
      const validAccounts = new Set(
        accounts
          .filter(
            (account) =>
              (account.is_active === true || Number(account.is_active) === 1) &&
              Number(account.child_count) === 0
          )
          .map((account) => Number(account.id))
      );
      if (accountIds.some((id) => !validAccounts.has(id))) {
        throw new BusinessError('映射的会计科目必须是启用的明细科目', null, 'VALIDATION_ERROR');
      }
      for (const item of mappings) {
        await connection.execute(
          'UPDATE gl_account_mappings SET account_id = ? WHERE mapping_key = ?',
          [item.account_id, item.mapping_key]
        );
      }
      await connection.commit();
      return ResponseHandler.success(res, { message: '映射保存成功', saved: mappings.length });
    } catch (error) {
      if (connection) await connection.rollback();
      logger.error('保存科目映射失败:', error);
      if (BusinessError.is(error))
        return BusinessError.handleError(res, error, '保存科目映射失败', ResponseHandler);
      return ResponseHandler.error(res, error);
    } finally {
      if (connection) connection.release();
    }
  },
};
