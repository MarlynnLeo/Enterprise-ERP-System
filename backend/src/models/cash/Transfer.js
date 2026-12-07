/**
 * cash/Transfer.js
 * @description 资金调拨管理模型
 * @date 2026-01-23
 * @version 1.0.0
 */

const { logger } = require('../../utils/logger');
const BusinessError = require('../../utils/BusinessError');
const { roundMoney, requirePositiveMoney } = require('../../utils/money');
const { parsePagination } = require('../../utils/safePagination');
const { requirePositiveInteger, normalizeDateInput, isActiveFlag } = require('../finance/helpers');
const {
  getOpenPeriodIdByDate: getOpenAccountingPeriodId,
} = require('../../services/finance/postingContext');
const db = require('../../config/db');
const financeModel = require('../finance');
const { accountingConfig } = require('../../config/accountingConfig');
const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');
const DocumentLinkService = require('../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { financeConfig } = require('../../config/financeConfig');

function normalizeTransferData(data) {
  const fromAccountId = requirePositiveInteger(data.from_account_id, 'from_account_id');
  const toAccountId = requirePositiveInteger(data.to_account_id, 'to_account_id');
  const createdBy = requirePositiveInteger(data.created_by, 'created_by');
  const amount = requirePositiveMoney(data.amount, '调拨金额');
  const transactionNumber = String(data.transaction_number || '').trim();
  const transactionDate = normalizeDateInput(data.transaction_date, '资金调拨日期');
  if (!transactionNumber) throw new BusinessError('资金调拨缺少交易编号');
  if (fromAccountId === toAccountId) throw new BusinessError('源账户和目标账户不能相同');
  return { fromAccountId, toAccountId, createdBy, amount, transactionNumber, transactionDate };
}

class FundTransferModel {
  static async getTransferRequests({ status = 'pending', page = 1, pageSize = 20 } = {}) {
    const safeStatus = String(status || 'pending').trim();
    const allowedStatuses = new Set(['pending', 'approved', 'rejected', 'void']);
    if (!allowedStatuses.has(safeStatus)) {
      throw new BusinessError('资金调拨状态筛选条件无效');
    }

    const {
      page: normalizedPage,
      pageSize: normalizedPageSize,
      offset,
    } = parsePagination(page, pageSize, { defaultPageSize: 20, maxPageSize: 100 });

    const [[countRow]] = await db.pool.execute(
      'SELECT COUNT(*) AS total FROM fund_transfer_requests WHERE status = ?',
      [safeStatus]
    );
    const total = Number(countRow?.total || 0);
    if (total === 0) {
      return {
        requests: [],
        pagination: {
          total: 0,
          page: normalizedPage,
          pageSize: normalizedPageSize,
          totalPages: 0,
        },
      };
    }

    const [requests] = await db.pool.execute(
      `SELECT r.id, r.transaction_number, r.from_account_id, r.to_account_id,
              r.amount, r.transaction_date, r.reference_number, r.description,
              r.status, r.created_by, r.approved_by, r.approved_at, r.reject_reason,
              r.from_transaction_id, r.to_transaction_id, r.gl_entry_id,
              r.created_at, r.updated_at,
              from_account.account_name AS from_account_name,
              to_account.account_name AS to_account_name,
              COALESCE(NULLIF(TRIM(creator.real_name), ''), creator.username) AS created_by_name,
              COALESCE(NULLIF(TRIM(approver.real_name), ''), approver.username) AS approved_by_name
         FROM fund_transfer_requests r
         JOIN bank_accounts from_account ON from_account.id = r.from_account_id
         JOIN bank_accounts to_account ON to_account.id = r.to_account_id
         LEFT JOIN users creator ON creator.id = r.created_by
         LEFT JOIN users approver ON approver.id = r.approved_by
        WHERE r.status = ?
        ORDER BY r.transaction_date DESC, r.id DESC
        LIMIT ${normalizedPageSize} OFFSET ${offset}`,
      [safeStatus]
    );

    return {
      requests,
      pagination: {
        total,
        page: normalizedPage,
        pageSize: normalizedPageSize,
        totalPages: Math.ceil(total / normalizedPageSize),
      },
    };
  }

  /**
   * 创建资金调拨申请。申请阶段不写银行流水、余额或总账。
   */
  static async transferFunds(transferData) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const { fromAccountId, toAccountId, createdBy, amount, transactionNumber, transactionDate } =
        normalizeTransferData(transferData);

      const [accounts] = await connection.execute(
        `SELECT id, currency_code, is_active
           FROM bank_accounts
          WHERE id IN (?, ?)
          ORDER BY id FOR UPDATE`,
        [fromAccountId, toAccountId]
      );
      if (accounts.length !== 2 || accounts.some((account) => !isActiveFlag(account.is_active))) {
        throw new BusinessError('源银行账户或目标银行账户不存在或已停用');
      }
      if (
        String(accounts[0].currency_code || 'CNY') !== String(accounts[1].currency_code || 'CNY')
      ) {
        throw new BusinessError('不同币种银行账户不能直接调拨');
      }

      const [result] = await connection.execute(
        `INSERT INTO fund_transfer_requests
          (transaction_number, from_account_id, to_account_id, amount, transaction_date,
           reference_number, description, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          transactionNumber,
          fromAccountId,
          toAccountId,
          amount,
          transactionDate,
          transferData.reference_number || null,
          transferData.description || null,
          createdBy,
        ]
      );
      await connection.commit();
      return {
        id: result.insertId,
        transaction_number: transactionNumber,
        status: 'pending',
      };
    } catch (error) {
      await connection.rollback();
      logger.error('创建资金调拨申请失败，事务已回滚:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  static async approveTransfer(requestId, actorId) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const id = requirePositiveInteger(requestId, '调拨申请ID');
      const approvedBy = requirePositiveInteger(actorId, 'approved_by');
      const [[request]] = await connection.execute(
        'SELECT id, transaction_number, from_account_id, to_account_id, amount, transaction_date, reference_number, description, status, created_by, approved_by, approved_at, reject_reason, from_transaction_id, to_transaction_id, gl_entry_id, created_at, updated_at FROM fund_transfer_requests WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!request) throw new BusinessError('资金调拨申请不存在');
      if (request.status !== 'pending')
        throw new BusinessError(`当前调拨状态 ${request.status} 不允许审核`);
      if (Number(request.created_by) === approvedBy)
        throw new BusinessError('资金调拨申请人与审核人必须分离');

      const result = await this._executeTransfer(
        { ...request, approved_by: approvedBy },
        connection
      );
      const [updated] = await connection.execute(
        `UPDATE fund_transfer_requests
            SET status = 'approved', approved_by = ?, approved_at = NOW(),
                from_transaction_id = ?, to_transaction_id = ?, gl_entry_id = ?, updated_at = NOW()
          WHERE id = ? AND status = 'pending'`,
        [
          approvedBy,
          result.from_transaction_id,
          result.to_transaction_id,
          result.entry_id,
          request.id,
        ]
      );
      if (!updated.affectedRows) throw new BusinessError('资金调拨申请已被其他人处理');
      await connection.commit();
      return { request_id: request.id, status: 'approved', ...result };
    } catch (error) {
      await connection.rollback();
      logger.error('审核资金调拨失败，事务已回滚:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  static async rejectTransfer(requestId, actorId, reason = '') {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const id = requirePositiveInteger(requestId, '调拨申请ID');
      const rejectedBy = requirePositiveInteger(actorId, 'approved_by');
      const [[request]] = await connection.execute(
        'SELECT id, transaction_number, from_account_id, to_account_id, amount, transaction_date, reference_number, description, status, created_by, approved_by, approved_at, reject_reason, from_transaction_id, to_transaction_id, gl_entry_id, created_at, updated_at FROM fund_transfer_requests WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!request) throw new BusinessError('资金调拨申请不存在');
      if (request.status !== 'pending')
        throw new BusinessError(`当前调拨状态 ${request.status} 不允许驳回`);
      if (Number(request.created_by) === rejectedBy)
        throw new BusinessError('资金调拨申请人与审核人必须分离');
      const [updated] = await connection.execute(
        `UPDATE fund_transfer_requests
            SET status = 'rejected', approved_by = ?, approved_at = NOW(),
                reject_reason = ?, updated_at = NOW()
          WHERE id = ? AND status = 'pending'`,
        [rejectedBy, String(reason || '').trim() || null, request.id]
      );
      if (!updated.affectedRows) throw new BusinessError('资金调拨申请已被其他人处理');
      await connection.commit();
      return { request_id: request.id, status: 'rejected' };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 作废已审核资金调拨：回滚双方账户余额、作废成对调拨流水并冲销关联凭证
   */
  static async voidApprovedTransfer(requestId, actorId, reason = '') {
    const connection = await db.pool.getConnection();
    const VoucherReversalService = require('../../services/finance/VoucherReversalService');
    try {
      await connection.beginTransaction();
      const id = requirePositiveInteger(requestId, '调拨申请ID');
      const voidedBy = requirePositiveInteger(actorId, 'voided_by');
      const [[request]] = await connection.execute(
        'SELECT id, transaction_number, from_account_id, to_account_id, amount, transaction_date, status, from_transaction_id, to_transaction_id, gl_entry_id FROM fund_transfer_requests WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!request) throw new BusinessError('资金调拨申请不存在', null, 'NOT_FOUND', 404);
      if (request.status !== 'approved') {
        throw new BusinessError(`当前调拨状态 ${request.status} 不允许作废冲销`);
      }

      const fromAccountId = Number(request.from_account_id);
      const toAccountId = Number(request.to_account_id);
      const amount = requirePositiveMoney(request.amount, '调拨金额');
      const transactionDate = normalizeDateInput(request.transaction_date, '资金调拨日期');

      // 校验原调拨日期所在期间未结账/未锁定
      await getOpenAccountingPeriodId(connection, transactionDate);

      // 按账户 ID 升序锁定，避免死锁
      const orderedAccountIds = [fromAccountId, toAccountId].sort((a, b) => a - b);
      const [lockedAccounts] = await connection.execute(
        `SELECT id, account_name, current_balance, is_active
           FROM bank_accounts
          WHERE id IN (?, ?)
          ORDER BY id
          FOR UPDATE`,
        orderedAccountIds
      );
      if (lockedAccounts.length !== 2) {
        throw new BusinessError('源银行账户或目标银行账户不存在');
      }
      const accountMap = new Map(lockedAccounts.map((acc) => [Number(acc.id), acc]));
      const sourceAccount = accountMap.get(fromAccountId);
      const targetAccount = accountMap.get(toAccountId);
      if (!isActiveFlag(sourceAccount.is_active) || !isActiveFlag(targetAccount.is_active)) {
        throw new BusinessError('源银行账户或目标银行账户已停用，无法作废调拨');
      }
      if (roundMoney(targetAccount.current_balance) < amount) {
        throw new BusinessError(
          `目标账户 "${targetAccount.account_name}" 当前余额不足，无法回滚调拨金额`
        );
      }

      const txIds = [request.from_transaction_id, request.to_transaction_id]
        .map((v) => Number(v))
        .filter((v) => Number.isInteger(v) && v > 0);
      if (txIds.length > 0) {
        const placeholders = txIds.map(() => '?').join(', ');
        const [txRows] = await connection.execute(
          `SELECT id, is_reconciled, status FROM bank_transactions WHERE id IN (${placeholders}) FOR UPDATE`,
          txIds
        );
        if (txRows.some((t) => t.is_reconciled === 1 || t.is_reconciled === true || t.is_reconciled === '1')) {
          throw new BusinessError('调拨生成的银行流水已完成对账，请先取消对账后再作废调拨');
        }
      }

      let reversalInfo = null;
      if (request.gl_entry_id) {
        const results = await VoucherReversalService.reverseBusinessVouchers(connection, {
          sourceType: DocType.BANK_TRANSFER,
          sourceId: request.from_transaction_id || request.id,
          documentNumber: request.transaction_number,
          documentType: DOCUMENT_TYPE_MAPPING.BANK_TRANSFER,
          voidedBy,
          reason: String(reason || '').trim() || `作废资金调拨 ${request.transaction_number}`,
          entryDate: transactionDate,
        });
        reversalInfo = results[0] || null;
      }

      await connection.execute(
        'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
        [amount, transactionDate, fromAccountId]
      );
      await connection.execute(
        'UPDATE bank_accounts SET current_balance = current_balance - ?, last_transaction_date = ? WHERE id = ?',
        [amount, transactionDate, toAccountId]
      );

      if (txIds.length > 0) {
        const placeholders = txIds.map(() => '?').join(', ');
        await connection.execute(
          `UPDATE bank_transactions
              SET status = 'void',
                  reject_reason = ?,
                  approved_by = ?,
                  approved_at = NOW(),
                  gl_entry_id = NULL
            WHERE id IN (${placeholders})`,
          [String(reason || '').trim() || '资金调拨作废冲销', voidedBy, ...txIds]
        );
      }

      await connection.execute(
        `UPDATE fund_transfer_requests
            SET status = 'void',
                reject_reason = ?,
                gl_entry_id = NULL,
                updated_at = NOW()
          WHERE id = ? AND status = 'approved'`,
        [String(reason || '').trim() || '资金调拨作废冲销', request.id]
      );

      await connection.commit();
      return {
        request_id: request.id,
        status: 'void',
        reversal_entry_id: reversalInfo?.entryId || null,
        reversal_entry_number: reversalInfo?.entryNumber || null,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('作废资金调拨失败，事务已回滚:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Execute an approved transfer inside the approval transaction. */
  static async _executeTransfer(transferData, connection) {
    const { fromAccountId, toAccountId, createdBy, amount, transactionNumber, transactionDate } =
      normalizeTransferData(transferData);

    // 所有资金路径均先按 ID 锁账户，再锁/插入流水，避免与余额当前读反序。
    const orderedAccountIds = [fromAccountId, toAccountId].sort((a, b) => a - b);
    const [lockedAccounts] = await connection.execute(
      `SELECT id, account_number, account_name, bank_name, branch_name, currency_code, current_balance, opening_balance, account_type, is_active, contact_person, contact_phone, notes, created_at, updated_at, created_by, updated_by, last_transaction_date FROM bank_accounts
         WHERE id IN (?, ?)
         ORDER BY id
         FOR UPDATE`,
      orderedAccountIds
    );

    if (lockedAccounts.length !== 2) {
      throw new BusinessError('源银行账户或目标银行账户不存在');
    }

    const [duplicates] = await connection.execute(
      `SELECT transaction_number
         FROM bank_transactions
         WHERE transaction_number IN (?, ?)
         LIMIT 1
         FOR UPDATE`,
      [`${transactionNumber}-OUT`, `${transactionNumber}-IN`]
    );
    if (duplicates.length > 0) {
      throw new BusinessError(`资金调拨单号 ${transactionNumber} 已生成银行流水，不能重复调拨`);
    }

    const [existingEntries] = await connection.execute(
      `SELECT id
         FROM gl_entries
         WHERE document_type = ?
           AND document_number = ?
           AND COALESCE(is_reversed, 0) = 0
         LIMIT 1
         FOR UPDATE`,
      [DOCUMENT_TYPE_MAPPING.BANK_TRANSFER, transactionNumber]
    );
    if (existingEntries.length > 0) {
      throw new BusinessError(`资金调拨单号 ${transactionNumber} 已生成会计凭证，不能重复调拨`);
    }

    const accountMap = new Map(lockedAccounts.map((account) => [Number(account.id), account]));
    const sourceAccount = accountMap.get(fromAccountId);
    const targetAccount = accountMap.get(toAccountId);

    if (!isActiveFlag(sourceAccount.is_active) || !isActiveFlag(targetAccount.is_active)) {
      throw new BusinessError('源银行账户或目标银行账户已停用');
    }
    const defaultCurrency = financeConfig.get('account.defaultCurrency', 'CNY');
    const sourceCurrency = String(sourceAccount.currency_code || defaultCurrency)
      .trim()
      .toUpperCase();
    const targetCurrency = String(targetAccount.currency_code || defaultCurrency)
      .trim()
      .toUpperCase();
    if (sourceCurrency !== targetCurrency) {
      throw new BusinessError('不同币种银行账户不能直接调拨');
    }
    if (roundMoney(sourceAccount.current_balance) < amount) {
      throw new BusinessError('源账户余额不足');
    }

    const LeafAccountResolver = require('../../services/finance/LeafAccountResolver');
    const sourceGlAccountId = await LeafAccountResolver.resolveBankGlAccountId(connection, {
      bankAccount: sourceAccount,
      bankAccountId: sourceAccount.id,
      currencyCode: sourceCurrency,
      accountingConfig,
    });
    const targetGlAccountId = await LeafAccountResolver.resolveBankGlAccountId(connection, {
      bankAccount: targetAccount,
      bankAccountId: targetAccount.id,
      currencyCode: targetCurrency,
      accountingConfig,
    });
    const periodId = await getOpenAccountingPeriodId(connection, transactionDate);

    let baseAmount = amount;
    let exchangeRate = 1;
    if (sourceCurrency !== 'CNY') {
      const Decimal = require('decimal.js');
      let resolvedRate = Number(transferData.exchange_rate);
      if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) {
        const ExchangeRateService = require('../../services/business/ExchangeRateService');
        const latestRateRow = await ExchangeRateService.getLatestRate(sourceCurrency, 'CNY');
        resolvedRate = Number(latestRateRow?.rate);
      }
      if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) {
        throw new BusinessError(
          `未找到币种 ${sourceCurrency} 对人民币的有效汇率，无法执行外币账户调拨`
        );
      }
      const rateDecimal = new Decimal(resolvedRate).toDecimalPlaces(8, Decimal.ROUND_HALF_UP);
      exchangeRate = Number(rateDecimal.toFixed(8));
      baseAmount = new Decimal(amount)
        .times(rateDecimal)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toNumber();
    }

    const entryNumber = `${transactionNumber}-GL`;
    const entryData = {
      entry_number: entryNumber,
      entry_date: transactionDate,
      posting_date: transactionDate,
      document_type: DOCUMENT_TYPE_MAPPING.BANK_TRANSFER,
      document_number: transactionNumber,
      period_id: periodId,
      description: `资金调拨: ${sourceAccount.bank_name} ${sourceAccount.account_name} -> ${targetAccount.bank_name} ${targetAccount.account_name}`,
      created_by: createdBy,
      status: 'posted',
      is_posted: 1,
    };

    const entryItems =
      sourceCurrency !== 'CNY'
        ? [
            {
              account_id: targetGlAccountId,
              debit_amount: baseAmount,
              credit_amount: 0,
              currency_code: sourceCurrency,
              exchange_rate: exchangeRate,
              foreign_amount: amount,
              foreign_debit_amount: amount,
              foreign_credit_amount: 0,
              description: `转入 ${targetAccount.bank_name} ${targetAccount.account_name}`,
            },
            {
              account_id: sourceGlAccountId,
              debit_amount: 0,
              credit_amount: baseAmount,
              currency_code: sourceCurrency,
              exchange_rate: exchangeRate,
              foreign_amount: amount,
              foreign_debit_amount: 0,
              foreign_credit_amount: amount,
              description: `转出 ${sourceAccount.bank_name} ${sourceAccount.account_name}`,
            },
          ]
        : [
            {
              account_id: targetGlAccountId,
              debit_amount: amount,
              credit_amount: 0,
              description: `转入 ${targetAccount.bank_name} ${targetAccount.account_name}`,
            },
            {
              account_id: sourceGlAccountId,
              debit_amount: 0,
              credit_amount: amount,
              description: `转出 ${sourceAccount.bank_name} ${sourceAccount.account_name}`,
            },
          ];
    const entryId = await financeModel.createEntry(entryData, entryItems, connection);

    const [fromResult] = await connection.execute(
      `INSERT INTO bank_transactions
         (transaction_number, bank_account_id, transaction_date, transaction_type,
          amount, reference_number, description, is_reconciled, related_party, created_by,
          status, gl_entry_id, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        `${transactionNumber}-OUT`,
        fromAccountId,
        transactionDate,
        '转出',
        amount,
        transferData.reference_number || null,
        `资金调拨到 ${targetAccount.bank_name} ${targetAccount.account_name}${transferData.description ? ': ' + transferData.description : ''}`,
        false,
        `${targetAccount.bank_name} ${targetAccount.account_name}`,
        createdBy,
        'approved',
        entryId,
        transferData.approved_by,
      ]
    );

    const [toResult] = await connection.execute(
      `INSERT INTO bank_transactions
         (transaction_number, bank_account_id, transaction_date, transaction_type,
          amount, reference_number, description, is_reconciled, related_party, created_by,
          status, gl_entry_id, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        `${transactionNumber}-IN`,
        toAccountId,
        transactionDate,
        '转入',
        amount,
        transferData.reference_number || null,
        `资金调拨自 ${sourceAccount.bank_name} ${sourceAccount.account_name}${transferData.description ? ': ' + transferData.description : ''}`,
        false,
        `${sourceAccount.bank_name} ${sourceAccount.account_name}`,
        createdBy,
        'approved',
        entryId,
        transferData.approved_by,
      ]
    );

    await connection.execute(
      'UPDATE bank_accounts SET current_balance = current_balance - ?, last_transaction_date = ? WHERE id = ?',
      [amount, transactionDate, fromAccountId]
    );

    await connection.execute(
      'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
      [amount, transactionDate, toAccountId]
    );

    const generatedLink = { link_type: 'generate', created_by: createdBy };
    const transferSource = {
      ...generatedLink,
      source_type: DocType.BANK_TRANSFER,
      source_id: fromResult.insertId,
      source_code: transactionNumber,
    };
    const voucherTarget = {
      target_type: DocType.FINANCE_VOUCHER,
      target_id: entryId,
      target_code: entryNumber,
    };
    const journals = [
      { id: fromResult.insertId, code: `${transactionNumber}-OUT` },
      { id: toResult.insertId, code: `${transactionNumber}-IN` },
    ];
    await DocumentLinkService.createLinks(
      [
        { ...transferSource, ...voucherTarget },
        ...journals.map((journal) => ({
          ...transferSource,
          target_type: DocType.BANK_TRANSACTION,
          target_id: journal.id,
          target_code: journal.code,
        })),
        ...journals.map((journal) => ({
          ...generatedLink,
          source_type: DocType.BANK_TRANSACTION,
          source_id: journal.id,
          source_code: journal.code,
          ...voucherTarget,
        })),
        {
          ...generatedLink,
          source_type: DocType.BANK_TRANSACTION,
          source_id: fromResult.insertId,
          source_code: `${transactionNumber}-OUT`,
          target_type: DocType.BANK_TRANSACTION,
          target_id: toResult.insertId,
          target_code: `${transactionNumber}-IN`,
          link_type: 'related',
          remark: '资金调拨对应流水',
        },
      ],
      connection
    );

    return {
      from_transaction_id: fromResult.insertId,
      to_transaction_id: toResult.insertId,
      entry_id: entryId,
      entry_number: entryNumber,
    };
  }
}

module.exports = FundTransferModel;
