'use strict';

const BusinessError = require('../../utils/BusinessError');

function normalizeCurrency(currencyCode) {
  return String(currencyCode || 'CNY')
    .trim()
    .toUpperCase();
}

function isExportOrForeignName(name = '', currencyCode = 'CNY') {
  const text = String(name || '');
  if (currencyCode === 'USD') {
    return /美元|USD|出口|外销|外币/i.test(text);
  }
  return /人民币|CNY|国内|内销|基本|非高新/i.test(text);
}

/**
 * 统一末级会计科目解析器
 * - 自动将配置的总分类科目（如 1002、1122、2202、5001、6001、6401）解析到启用的最末级明细科目
 * - 支持银行账户与 1002xx / 1001 末级科目一对一映射解析
 * - 兼容精简测试夹具（缺省 parent_id / gl_account_id 列时安全回退）
 */
class LeafAccountResolver {
  static async _queryAccountRow(executor, whereField, value) {
    try {
      const [rows] = await executor.execute(
        `SELECT a.id, a.account_code, a.account_name, a.currency_code, a.is_active, a.parent_id,
                (SELECT COUNT(*) FROM gl_accounts c WHERE c.parent_id = a.id AND c.is_active = 1) AS active_children
           FROM gl_accounts a
          WHERE a.${whereField} = ? AND a.is_active = 1
          ORDER BY a.id ASC
          LIMIT 1`,
        [value]
      );
      if (rows[0]) return rows[0];
      if (whereField === 'account_code' && value) {
        const [prefixRows] = await executor.execute(
          `SELECT a.id, a.account_code, a.account_name, a.currency_code, a.is_active, a.parent_id,
                  (SELECT COUNT(*) FROM gl_accounts c WHERE c.parent_id = a.id AND c.is_active = 1) AS active_children
             FROM gl_accounts a
            WHERE a.account_code LIKE ? AND a.is_active = 1
            ORDER BY LENGTH(a.account_code) ASC, a.account_code ASC, a.id ASC
            LIMIT 1`,
          [`${value}%`]
        );
        return prefixRows[0] || null;
      }
      return null;
    } catch {
      const [rows] = await executor.execute(
        `SELECT id, account_code, is_active
           FROM gl_accounts
          WHERE ${whereField} = ? AND is_active = 1
          LIMIT 1`,
        [value]
      );
      if (!rows[0]) return null;
      return {
        ...rows[0],
        account_name: rows[0].account_code,
        currency_code: 'CNY',
        parent_id: null,
        active_children: 0,
      };
    }
  }

  static async resolveLeafAccount(
    executor,
    { accountId = null, accountCode = null, currencyCode = 'CNY', excludeCodes = [] } = {}
  ) {
    const targetCurrency = normalizeCurrency(currencyCode);
    const excluded = new Set((excludeCodes || []).map((c) => String(c).trim().toUpperCase()));

    const root =
      accountId !== null && accountId !== undefined
        ? await this._queryAccountRow(executor, 'id', Number(accountId))
        : accountCode
          ? await this._queryAccountRow(executor, 'account_code', String(accountCode).trim())
          : null;

    if (!root) return null;
    if (!Number(root.active_children)) {
      return root;
    }

    let current = root;
    const visited = new Set([Number(root.id)]);
    while (Number(current.active_children) > 0) {
      let children;
      try {
        const [rows] = await executor.execute(
          `SELECT a.id, a.account_code, a.account_name, a.currency_code, a.is_active, a.parent_id,
                  (SELECT COUNT(*) FROM gl_accounts c WHERE c.parent_id = a.id AND c.is_active = 1) AS active_children
             FROM gl_accounts a
            WHERE a.parent_id = ? AND a.is_active = 1
            ORDER BY a.account_code ASC, a.id ASC`,
          [current.id]
        );
        children = (rows || []).filter(
          (row) =>
            !excluded.has(String(row.account_code || '').trim().toUpperCase()) &&
            !visited.has(Number(row.id))
        );
      } catch {
        break;
      }

      if (children.length === 0) {
        break;
      }

      const exactCurrencyAndName = children.find(
        (c) =>
          normalizeCurrency(c.currency_code) === targetCurrency &&
          isExportOrForeignName(c.account_name, targetCurrency)
      );
      const exactName = children.find((c) => isExportOrForeignName(c.account_name, targetCurrency));
      const exactCurrency = children.find(
        (c) => normalizeCurrency(c.currency_code) === targetCurrency
      );
      const preferredLeaf = children.find((c) => Number(c.active_children) === 0);

      const chosen =
        exactCurrencyAndName ||
        (targetCurrency === 'USD' ? exactCurrency || exactName : exactName || exactCurrency) ||
        preferredLeaf ||
        children[0];

      visited.add(Number(chosen.id));
      current = chosen;
    }

    return current;
  }

  static async resolveLeafAccountId(
    executor,
    { accountId = null, accountCode = null, currencyCode = 'CNY', excludeCodes = [], label = '会计科目' } = {}
  ) {
    const resolved = await this.resolveLeafAccount(executor, {
      accountId,
      accountCode,
      currencyCode,
      excludeCodes,
    });
    if (!resolved) {
      throw new BusinessError(
        `未找到启用的${label}(${accountCode || accountId || '未配置'})，请检查会计科目设置`
      );
    }
    return Number(resolved.id);
  }

  static async resolveBankGlAccount(
    executor,
    { bankAccountId = null, bankAccount = null, paymentMethod = null, currencyCode = 'CNY', accountingConfig = null } = {}
  ) {
    let bankRow = bankAccount;
    if (!bankRow && bankAccountId) {
      try {
        const [rows] = await executor.execute(
          'SELECT id, account_number, account_name, bank_name, currency_code, gl_account_id FROM bank_accounts WHERE id = ? LIMIT 1',
          [bankAccountId]
        );
        bankRow = rows[0] || null;
      } catch {
        try {
          const [rows] = await executor.execute(
            'SELECT id, bank_name, account_name, currency_code FROM bank_accounts WHERE id = ? LIMIT 1',
            [bankAccountId]
          );
          bankRow = rows[0] || null;
        } catch {
          bankRow = null;
        }
      }
    }

    const effectiveCurrency = normalizeCurrency(bankRow?.currency_code || currencyCode);

    if (bankRow?.gl_account_id) {
      const byLinkedId = await this.resolveLeafAccount(executor, {
        accountId: bankRow.gl_account_id,
        currencyCode: effectiveCurrency,
      });
      if (byLinkedId) return byLinkedId;
    }

    if (bankRow?.account_number) {
      const byAccountNo = await this.resolveLeafAccount(executor, {
        accountCode: String(bankRow.account_number).trim(),
        currencyCode: effectiveCurrency,
      });
      if (byAccountNo) return byAccountNo;
    }

    const isCash =
      paymentMethod === '现金' ||
      String(bankRow?.bank_name || '').trim() === '现金' ||
      String(bankRow?.account_name || '').includes('库存现金');
    const configKey = isCash ? 'CASH' : 'BANK_DEPOSIT';
    const fallbackCode = accountingConfig
      ? accountingConfig.getAccountCode(configKey)
      : isCash
        ? '1001'
        : '1002';

    return await this.resolveLeafAccount(executor, {
      accountCode: fallbackCode,
      currencyCode: effectiveCurrency,
    });
  }

  static async resolveBankGlAccountId(executor, options = {}) {
    const resolved = await this.resolveBankGlAccount(executor, options);
    if (!resolved) {
      throw new BusinessError('未找到匹配的银行/现金末级会计科目，请检查银行账户与会计科目映射');
    }
    return Number(resolved.id);
  }
}

module.exports = LeafAccountResolver;
