/**
 * CostAccountingService — vouchers methods (mixin)
 * Attached via Object.assign so `this` resolves to CostAccountingService.
 * @module services/business/costAccounting/vouchersMethods
 */

const { logger } = require('./runtime');

module.exports = {
  /**
   * 获取科目ID（通过科目编码）
   * @param {Object} connection 数据库连接
   * @param {string} accountCode 科目编码
   * @returns {Promise<number|null>} 科目ID
   */
  async getAccountIdByCode(connection, accountCode) {
    try {
      const [accounts] = await connection.execute(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true LIMIT 1',
        [accountCode]
      );
      return accounts.length > 0 ? accounts[0].id : null;
    } catch (error) {
      logger.error(`获取科目ID失败 (${accountCode}):`, error);
      throw error;
    }
  },

  async assertOpenPeriod(connection, periodId) {
    if (!periodId) {
      throw new Error('缺少会计期间');
    }

    const [periods] = await connection.execute(
      'SELECT id, period_name, is_closed, is_locked FROM gl_periods WHERE id = ? FOR UPDATE',
      [periodId]
    );

    if (periods.length === 0) {
      throw new Error('会计期间不存在');
    }

    if (Number(periods[0].is_closed) === 1 || periods[0].is_closed === true) {
      throw new Error(
        `会计期间 ${periods[0].period_name || periodId} 已关闭，不能执行成本期末动作`
      );
    }
    if (Number(periods[0].is_locked) === 1 || periods[0].is_locked === true) {
      throw new Error(
        `会计期间 ${periods[0].period_name || periodId} 已锁定，不能执行成本期末动作`
      );
    }

    return periods[0];
  },
};
