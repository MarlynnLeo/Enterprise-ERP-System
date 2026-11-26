/**
 * financeController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');

const financeModel = require('../../../models/finance');
const db = require('../../../config/db');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { accountingConfig } = require('../../../config/accountingConfig');
const { currentDateString } = require('../../../utils/dateUtils');
const OpeningBalanceService = require('../../../services/business/OpeningBalanceService');
const { safeParseId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { parsePagination } = require('../../../utils/safePagination');
const financeCache = require('../../../utils/finance/financeCache');
const {
  normalizeDateInput,
  normalizeOpeningAmount,
  normalizeMysqlFlag,
} = require('../../../models/finance/helpers');
const {
  toGlAccountApi,
  fromGlAccountApi,
  fromGlAccountListQuery,
  toGlEntryApi,
  toGlEntryItemApi,
  fromGlEntryListQuery,
} = require('../../../utils/finance/glFieldMap');

/**
 * 财务总账控制器
 */
const financeController = {
  /**
   * 初始化财务系统表格
   */
  initFinanceTables: async (req, res) => {
    try {
      // 表结构统一由 Knex migration 管理，此接口只补齐会计科目和会计期间等基础数据。
      await financeModel.initializeGLAccounts();

      ResponseHandler.success(res, null, '财务系统数据初始化成功');
    } catch (error) {
      logger.error('初始化财务系统数据失败:', error);
      ResponseHandler.error(res, '初始化财务系统数据失败', 'SERVER_ERROR', 500, error);
    }
  },

  // ===== 会计科目相关方法 =====

  /**
   * 获取所有会计科目
   */
  getAllAccounts: async (req, res) => {
    try {
      // 检查是否有分页参数 - 支持 limit 和 pageSize 两种参数名
      const { page, limit, pageSize } = req.query;
      const pageSizeValue = limit || pageSize;
      // HTTP query camel → filters snake
      const filters = fromGlAccountListQuery(req.query);

      if (page || pageSizeValue) {
        const pagination = parsePagination(page, pageSizeValue, {
          defaultPageSize: 20,
          maxPageSize: 100,
        });

        const result = await financeModel.getAccountsList(
          filters,
          pagination.page,
          pagination.pageSize
        );
        const accounts = (result.accounts || []).map((a) => toGlAccountApi(a));

        return ResponseHandler.paginated(
          res,
          accounts,
          result.pagination.total,
          result.pagination.page,
          result.pagination.limit,
          '获取会计科目成功'
        );
      } else {
        const hasFilters = Object.keys(filters).length > 0;
        const accounts = hasFilters
          ? await financeModel.getAllAccounts(filters)
          : await financeCache.getOrSet(
              financeCache.KEYS.ACCOUNT_OPTIONS,
              () => financeModel.getAllAccounts(),
              financeCache.TTL.ACCOUNT_OPTIONS
            );
        return ResponseHandler.success(
          res,
          { accounts: (accounts || []).map((a) => toGlAccountApi(a)) },
          '获取会计科目成功'
        );
      }
    } catch (error) {
      logger.error('获取会计科目失败:', error);
      return ResponseHandler.error(res, '获取会计科目失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个会计科目
   */
  getAccountById: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '科目ID');
      const account = await financeModel.getAccountById(id);

      if (!account) {
        return ResponseHandler.error(res, '会计科目不存在', 'NOT_FOUND', 404);
      }

      return ResponseHandler.success(res, { account: toGlAccountApi(account) }, '获取会计科目成功');
    } catch (error) {
      logger.error('获取会计科目失败:', error);
      return ResponseHandler.error(res, '获取会计科目失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建会计科目
   */
  createAccount: async (req, res) => {
    try {
      // HTTP camel → DB snake
      const mapped = fromGlAccountApi(req.body || {});
      const account_code = mapped.account_code;
      const account_name = mapped.account_name;
      const account_type = mapped.account_type;
      const parent_id = mapped.parent_id;
      const userIsDebit = mapped.is_debit;
      const is_active = mapped.is_active;
      const currency_code = mapped.currency_code;
      const description = mapped.description;

      // 验证必填字段
      if (!account_code || !account_name || !account_type) {
        return ResponseHandler.error(res, '科目编码、名称和类型为必填项', 'VALIDATION_ERROR', 400);
      }

      // 验证科目类型
      const validTypes = ['资产', '负债', '所有者权益', '收入', '成本', '费用'];
      if (!validTypes.includes(account_type)) {
        return ResponseHandler.error(res, '无效的科目类型', 'VALIDATION_ERROR', 400);
      }

      // 根据科目类型自动设置is_debit（借贷方向）
      const debitTypes = ['资产', '成本', '费用'];
      const autoIsDebit = debitTypes.includes(account_type) ? 1 : 0;

      const finalIsDebit = userIsDebit !== undefined ? userIsDebit : autoIsDebit;
      if (userIsDebit !== undefined && userIsDebit !== autoIsDebit) {
        logger.warn('科目is_debit设置与科目类型不匹配', {
          account_code,
          account_type,
          userIsDebit,
          autoIsDebit,
          description: '资产/成本/费用应为借方(1)，负债/权益/收入应为贷方(0)',
        });
      }

      const accountId = await financeModel.createAccount({
        account_code,
        account_name,
        account_type,
        parent_id,
        is_debit: finalIsDebit,
        is_active,
        currency_code,
        description,
        has_customer: mapped.has_customer,
        has_supplier: mapped.has_supplier,
        has_employee: mapped.has_employee,
        has_department: mapped.has_department,
        has_project: mapped.has_project,
      });

      await financeCache.invalidateAccounts();

      ResponseHandler.success(
        res,
        {
          message: '会计科目创建成功',
          accountId,
        },
        '创建成功',
        201
      );
    } catch (error) {
      logger.error('创建会计科目失败:', error);
      BusinessError.handleError(res, error, '创建会计科目失败', ResponseHandler);
    }
  },

  /**
   * 更新会计科目
   */
  updateAccount: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '科目ID');
      const mapped = fromGlAccountApi(req.body || {});
      const account_name = mapped.account_name;
      const account_type = mapped.account_type;
      const parent_id = mapped.parent_id;
      const userIsDebit = mapped.is_debit;
      const is_active = mapped.is_active;
      const currency_code = mapped.currency_code;
      const description = mapped.description;

      // 验证必填字段
      if (!account_name || !account_type) {
        return ResponseHandler.error(res, '科目名称和类型为必填项', 'VALIDATION_ERROR', 400);
      }

      // 验证科目类型
      const validTypes = ['资产', '负债', '所有者权益', '收入', '成本', '费用'];
      if (!validTypes.includes(account_type)) {
        return ResponseHandler.error(res, '无效的科目类型', 'VALIDATION_ERROR', 400);
      }

      // 检查科目是否存在
      const account = await financeModel.getAccountById(id);
      if (!account) {
        return ResponseHandler.error(res, '会计科目不存在', 'NOT_FOUND', 404);
      }

      // 根据科目类型自动设置is_debit（借贷方向）
      const debitTypes = ['资产', '成本', '费用'];
      const autoIsDebit = debitTypes.includes(account_type) ? 1 : 0;
      const finalIsDebit =
        userIsDebit !== undefined ? userIsDebit : (account.is_debit ?? autoIsDebit);

      // 警告科目类型与借贷方向不匹配
      if (userIsDebit !== undefined && userIsDebit !== autoIsDebit) {
        logger.warn('更新科目时is_debit设置与科目类型不匹配', {
          id,
          account_type,
          userIsDebit,
          autoIsDebit,
        });
      }

      const success = await financeModel.updateAccount(id, {
        account_name,
        account_type,
        parent_id,
        is_debit: finalIsDebit,
        is_active,
        currency_code,
        description,
        has_customer: mapped.has_customer ?? account.has_customer,
        has_supplier: mapped.has_supplier ?? account.has_supplier,
        has_employee: mapped.has_employee ?? account.has_employee,
        has_department: mapped.has_department ?? account.has_department,
        has_project: mapped.has_project ?? account.has_project,
      });

      if (success) {
        await financeCache.invalidateAccounts();
        ResponseHandler.success(res, { message: '会计科目更新成功' }, '更新成功');
      } else {
        ResponseHandler.error(res, '会计科目更新失败', 'OPERATION_ERROR', 400);
      }
    } catch (error) {
      logger.error('更新会计科目失败:', error);
      BusinessError.handleError(res, error, '更新会计科目失败', ResponseHandler);
    }
  },

  /**
   * 停用会计科目
   */
  deactivateAccount: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '科目ID');

      // 检查科目是否存在
      const account = await financeModel.getAccountById(id);
      if (!account) {
        return ResponseHandler.error(res, '会计科目不存在', 'NOT_FOUND', 404);
      }

      const success = await financeModel.deactivateAccount(id);

      if (success) {
        await financeCache.invalidateAccounts();
        ResponseHandler.success(res, { message: '会计科目已停用' }, '停用成功');
      } else {
        ResponseHandler.error(res, '会计科目停用失败', 'OPERATION_ERROR', 400);
      }
    } catch (error) {
      logger.error('停用会计科目失败:', error);
      BusinessError.handleError(res, error, '停用会计科目失败', ResponseHandler);
    }
  },

  /**
   * 切换会计科目状态（启用/禁用）
   */
  toggleAccountStatus: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '科目ID');
      const { is_active } = mapKeysToSnake(req.body || {});

      // 检查科目是否存在
      const account = await financeModel.getAccountById(id);
      if (!account) {
        return ResponseHandler.error(res, '会计科目不存在', 'NOT_FOUND', 404);
      }

      const success = await financeModel.updateAccountStatus(id, is_active);

      if (success) {
        await financeCache.invalidateAccounts();
        const statusText = is_active ? '启用' : '禁用';
        ResponseHandler.success(res, { message: `会计科目已${statusText}` }, '状态更新成功');
      } else {
        ResponseHandler.error(res, '会计科目状态更新失败', 'OPERATION_ERROR', 400);
      }
    } catch (error) {
      logger.error('更新会计科目状态失败:', error);
      BusinessError.handleError(res, error, '更新会计科目状态失败', ResponseHandler);
    }
  },

  /**
   * 获取会计科目选项（用于级联选择器）
   */
  getAccountOptions: async (req, res) => {
    try {
      const accounts = await financeCache.getOrSet(
        financeCache.KEYS.ACCOUNT_OPTIONS,
        () => financeModel.getAllAccounts(),
        financeCache.TTL.ACCOUNT_OPTIONS
      );
      ResponseHandler.success(
        res,
        (accounts || []).map((a) => toGlAccountApi(a)),
        '获取会计科目选项成功'
      );
    } catch (error) {
      logger.error('获取会计科目选项失败:', error);
      ResponseHandler.error(res, '获取会计科目选项失败', 'SERVER_ERROR', 500, error);
    }
  },

  // ===== 期初余额相关方法 =====

  /**
   * 获取期初余额列表
   */
  getOpeningBalances: async (req, res) => {
    try {
      const balances = await financeModel.getOpeningBalances();
      ResponseHandler.success(res, balances, '获取期初余额列表成功');
    } catch (error) {
      logger.error('获取期初余额列表失败:', error);
      ResponseHandler.error(res, '获取期初余额列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 设置单个科目期初余额
   */
  setOpeningBalance: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '科目ID');
      const { debit, credit, balanceDate, notes } = req.body;

      const result = await financeModel.setOpeningBalance(id, {
        debit,
        credit,
        balanceDate,
        notes,
        setBy: getAuthenticatedUserId(req),
      });

      await financeCache.invalidateAccounts();
      ResponseHandler.success(res, result, '期初余额设置成功');
    } catch (error) {
      logger.error('设置期初余额失败:', error);
      ResponseHandler.error(res, '设置期初余额失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 批量设置期初余额
   */
  setBatchOpeningBalance: async (req, res) => {
    try {
      const { balances, balanceDate } = req.body;

      if (!balances || !Array.isArray(balances) || balances.length === 0) {
        return ResponseHandler.error(res, '请提供有效的余额数据', 'VALIDATION_ERROR', 400);
      }

      const result = await financeModel.setBatchOpeningBalance(
        balances,
        balanceDate,
        getAuthenticatedUserId(req)
      );
      await financeCache.invalidateAccounts();
      ResponseHandler.success(res, result, `成功设置${result.count}个科目的期初余额`);
    } catch (error) {
      logger.error('批量设置期初余额失败:', error);
      ResponseHandler.error(res, '批量设置期初余额失败', 'SERVER_ERROR', 500, error);
    }
  },

  // ===== 会计分录相关方法 =====

  getEntryOptions: async (_req, res) => {
    try {
      const { getEntryOptions } = require('../../../services/finance/EntryOptionsService');
      ResponseHandler.success(res, await getEntryOptions(), '获取凭证录入选项成功');
    } catch (error) {
      logger.error('获取凭证录入选项失败:', error);
      ResponseHandler.error(res, '获取凭证录入选项失败，请重试', 'SERVER_ERROR', 500);
    }
  },

  /**
   * 创建会计分录
   */
  createEntry: async (req, res) => {
    try {
      const {
        entry_date,
        posting_date,
        document_type,
        document_number,
        attachment_count,
        period_id,
        description,
        items,
        voucher_word, // Extract voucher_word
      } = mapKeysToSnake(req.body || {});

      // 验证核心必填字段
      if (!entry_date) {
        return ResponseHandler.error(res, '记账日期为必填项', 'VALIDATION_ERROR', 400);
      }

      // owner 强制当前登录用户（ScopeGuard SSOT）
      const ownerStamp = ScopeGuard.stampOwner(req, 'gl_entry');
      const resolvedCreatedBy = ownerStamp.created_by;

      // 自动推断 period_id：优先使用请求体中的值，否则根据 entry_date 自动查找对应的开放会计期间
      let resolvedPeriodId = period_id;
      if (!resolvedPeriodId) {
        const GLService = require('../../../services/finance/GLService');
        resolvedPeriodId = await GLService.getPeriodIdByDate(entry_date);
        if (!resolvedPeriodId) {
          return ResponseHandler.error(
            res,
            `记账日期 ${entry_date} 未找到对应的开放会计期间，该期间可能已关闭或尚未创建`,
            'VALIDATION_ERROR',
            400
          );
        }
      }

      // ===== 期间和年度结转校验 =====
      const PeriodValidationService = require('../../../services/business/PeriodValidationService');
      const financeCheck = await PeriodValidationService.validateFinanceEntry(
        resolvedPeriodId,
        entry_date
      );
      if (!financeCheck.allowed) {
        return ResponseHandler.error(res, financeCheck.message, 'VALIDATION_ERROR', 400);
      }
      // ===== 期间和年度结转校验结束 =====

      // 验证分录明细
      if (!items || !Array.isArray(items) || items.length === 0) {
        return ResponseHandler.error(res, '分录明细为必填项且不能为空', 'VALIDATION_ERROR', 400);
      }

      // 验证借贷平衡（使用整数"分"累加，避免浮点精度偏移）
      let totalDebitCents = 0;
      let totalCreditCents = 0;

      for (const item of items) {
        if (!item || !item.account_id) {
          return ResponseHandler.error(res, '每个分录明细必须包含科目ID', 'VALIDATION_ERROR', 400);
        }

        try {
          item.debit_amount = normalizeOpeningAmount(item.debit_amount, '借方金额');
          item.credit_amount = normalizeOpeningAmount(item.credit_amount, '贷方金额');
        } catch (error) {
          throw new BusinessError(error.message);
        }
        totalDebitCents += Math.round(item.debit_amount * 100);
        totalCreditCents += Math.round(item.credit_amount * 100);
      }

      const totalDebit = totalDebitCents / 100;
      const totalCredit = totalCreditCents / 100;

      if (totalDebitCents !== totalCreditCents) {
        return ResponseHandler.error(res, '借贷不平衡', 'VALIDATION_ERROR', 400, {
          totalDebit,
          totalCredit,
          difference: Math.abs(totalDebit - totalCredit),
        });
      }

      // ===== 收/付凭证科目校验 =====
      // 收款凭证: 必须有借方现金或银行科目
      // 付款凭证: 必须有贷方现金或银行科目
      await accountingConfig.loadFromDatabase(db);
      const cashBankCodes = [
        accountingConfig.getAccountCode('CASH'),
        accountingConfig.getAccountCode('BANK_DEPOSIT'),
        accountingConfig.getAccountCode('OTHER_MONETARY_ASSETS'),
      ].filter(Boolean);

      // 获取所有涉及的科目编码
      const accountIds = items.map((item) => item.account_id);
      const [accountsInfo] = await db.pool.execute(
        `SELECT id, account_code FROM gl_accounts WHERE id IN (${accountIds.map(() => '?').join(',')})`,
        accountIds
      );
      const accountCodeMap = {};
      accountsInfo.forEach((acc) => {
        accountCodeMap[acc.id] = acc.account_code;
      });

      if (document_type === '收款凭证' || voucher_word === '收') {
        // 检查是否有借方现金/银行科目
        const hasDebitCashBank = items.some((item) => {
          const code = accountCodeMap[item.account_id] || '';
          return (
            cashBankCodes.some((prefix) => code.startsWith(prefix)) &&
            parseFloat(item.debit_amount || 0) > 0
          );
        });
        if (!hasDebitCashBank) {
          return ResponseHandler.error(
            res,
            '收款凭证必须包含借方现金或银行存款科目',
            'VALIDATION_ERROR',
            400
          );
        }
      }

      if (document_type === '付款凭证' || voucher_word === '付') {
        // 检查是否有贷方现金/银行科目
        const hasCreditCashBank = items.some((item) => {
          const code = accountCodeMap[item.account_id] || '';
          return (
            cashBankCodes.some((prefix) => code.startsWith(prefix)) &&
            parseFloat(item.credit_amount || 0) > 0
          );
        });
        if (!hasCreditCashBank) {
          return ResponseHandler.error(
            res,
            '付款凭证必须包含贷方现金或银行存款科目',
            'VALIDATION_ERROR',
            400
          );
        }
      }
      // ===== 收/付凭证科目校验结束 =====

      const GLService2 = require('../../../services/finance/GLService');
      const entryId = await GLService2.createEntry(
        {
          entry_date,
          posting_date: posting_date || entry_date,
          document_type: document_type || '记账凭证',
          document_number,
          attachment_count,
          period_id: resolvedPeriodId,
          description,
          created_by: resolvedCreatedBy,
          voucher_word,
        },
        items,
        null,
        { requireManualAccountCurrency: true }
      );

      await financeCache.invalidateDashboard();

      ResponseHandler.success(
        res,
        {
          message: '会计分录创建成功',
          entry_id: entryId,
        },
        '创建成功',
        201
      );
    } catch (error) {
      logger.error('创建会计分录失败:', error);
      BusinessError.handleError(res, error, '创建会计分录失败', ResponseHandler);
    }
  },

  /**
   * 获取会计分录列表
   */
  getEntries: async (req, res) => {
    try {
      const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });
      // HTTP camel（兼旧 snake query）→ filters
      const filters = fromGlEntryListQuery(req.query);

      filters.scopeClause = await ScopeGuard.applyListScope(req, 'gl_entry', {
        tableAlias: 'e',
        ownerAlias: 'gl_entry_owner_scope',
      });

      const result = await financeModel.getEntries(filters, pagination.page, pagination.pageSize);
      const mapped = {
        ...result,
        entries: (result.entries || []).map((e) => toGlEntryApi(e)),
      };

      ResponseHandler.success(res, mapped, '获取会计分录列表成功');
    } catch (error) {
      logger.error('获取会计分录列表失败:', error);
      ResponseHandler.error(res, '获取会计分录列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个会计分录
   */
  getEntryById: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '凭证ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          id,
          '无权访问该会计分录'
        ))
      ) {
        return;
      }
      const entry = await financeModel.getEntryById(id);

      if (!entry) {
        return ResponseHandler.error(res, '会计分录不存在', 'NOT_FOUND', 404);
      }

      ResponseHandler.success(res, { entry: toGlEntryApi(entry) }, '获取会计分录成功');
    } catch (error) {
      logger.error('获取会计分录失败:', error);
      ResponseHandler.error(res, '获取会计分录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取会计分录明细
   */
  getEntryItems: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '凭证ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          id,
          '无权访问该会计分录'
        ))
      ) {
        return;
      }

      const entry = await financeModel.getEntryById(id);
      if (!entry) {
        return ResponseHandler.error(res, '会计分录不存在', 'NOT_FOUND', 404);
      }

      const items = await financeModel.getEntryItems(id);

      const formattedItems = (items || []).map((item) => {
        const api = toGlEntryItemApi(item);
        const accountExists = Boolean(api.accountId && api.accountCode);
        const accountIsActive = normalizeMysqlFlag(
          item.account_is_active != null ? item.account_is_active : api.accountIsActive
        );
        api.accountIsActive = accountIsActive;
        api.accountIssue = !accountExists
          ? '会计科目不存在'
          : !accountIsActive
            ? '会计科目未启用'
            : null;
        return api;
      });

      ResponseHandler.success(res, formattedItems, '获取会计分录明细成功');
    } catch (error) {
      ResponseHandler.error(res, '获取会计分录明细失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 过账会计分录
   * 安全校验由模型层统一执行：凭证存在性、已过账、已冲销、期间已关闭
   */

  /**
   * 批量过账凭证
   */
  batchPostEntries: async (req, res) => {
    try {
      const { ids } = req.body || {};
      if (!Array.isArray(ids) || ids.length === 0) {
        return ResponseHandler.error(res, '请提供至少一张待过账凭证', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAllAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          ids,
          '无权过账所选会计分录'
        ))
      ) {
        return;
      }
      const userId = getAuthenticatedUserId(req);
      const result = await financeModel.batchPostEntries(ids, userId);
      await financeCache.invalidateDashboard();
      ResponseHandler.success(
        res,
        result,
        `批量过账完成：成功 ${result.successCount} 张，失败 ${result.failedCount} 张`
      );
    } catch (error) {
      BusinessError.handleError(res, error, '批量过账失败', ResponseHandler);
    }
  },

  /**
   * 批量审核凭证
   */
  batchApproveEntries: async (req, res) => {
    try {
      const { ids } = req.body || {};
      if (!Array.isArray(ids) || ids.length === 0) {
        return ResponseHandler.error(res, '请提供至少一张待审核凭证', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAllAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          ids,
          '无权审核所选会计分录'
        ))
      ) {
        return;
      }
      const userId = getAuthenticatedUserId(req);
      const result = await financeModel.batchApproveEntries(ids, userId);
      await financeCache.invalidateDashboard();
      ResponseHandler.success(
        res,
        result,
        `批量审核完成：成功 ${result.successCount} 张，失败 ${result.failedCount} 张`
      );
    } catch (error) {
      BusinessError.handleError(res, error, '批量审核失败', ResponseHandler);
    }
  },

  postEntry: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '凭证ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          id,
          '无权过账该会计分录'
        ))
      ) {
        return;
      }

      const success = await financeModel.postEntry(id, getAuthenticatedUserId(req));

      if (success) {
        await financeCache.invalidateDashboard();
        ResponseHandler.success(res, { message: '会计分录过账成功' }, '过账成功');
      } else {
        ResponseHandler.error(res, '会计分录过账失败', 'OPERATION_ERROR', 400);
      }
    } catch (error) {
      logger.error('过账会计分录失败:', error);
      BusinessError.handleError(res, error, '过账会计分录失败', ResponseHandler);
    }
  },

  /**
   * 冲销会计分录
   */
  reverseEntry: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '凭证ID');
      const { entry_date, posting_date, period_id, description } = mapKeysToSnake(req.body || {});

      if (!entry_date) {
        return ResponseHandler.error(res, '冲销日期为必填项', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          id,
          '无权冲销该会计分录'
        ))
      ) {
        return;
      }

      // 检查分录是否存在
      const entry = await financeModel.getEntryById(id);
      if (!entry) {
        return ResponseHandler.error(res, '原会计分录不存在', 'NOT_FOUND', 404);
      }

      // 检查分录是否已冲销
      if (entry.is_reversed) {
        return ResponseHandler.error(res, '会计分录已冲销', 'VALIDATION_ERROR', 400);
      }

      const ownerStamp = ScopeGuard.stampOwner(req, 'gl_entry');

      const reversalEntryId = await financeModel.reverseEntry(id, {
        entry_date,
        posting_date: posting_date || entry_date,
        period_id,
        description,
        created_by: ownerStamp.created_by,
        requireManualSource: true,
      });

      await financeCache.invalidateDashboard();

      ResponseHandler.success(
        res,
        {
          message: '会计分录冲销成功',
          reversal_entry_id: reversalEntryId,
        },
        '冲销成功，反向凭证已过账'
      );
    } catch (error) {
      logger.error('冲销会计分录失败:', error);
      BusinessError.handleError(res, error, '冲销会计分录失败', ResponseHandler);
    }
  },

  /**
   * 删除会计分录（仅允许删除未过账且未冲销的凭证）
   */
  deleteEntry: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '凭证ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'gl_entry',
          id,
          '无权删除该会计分录'
        ))
      ) {
        return;
      }

      const success = await financeModel.deleteEntry(id);

      if (success) {
        await financeCache.invalidateDashboard();
        ResponseHandler.success(res, { message: '凭证删除成功' }, '删除成功');
      } else {
        ResponseHandler.error(res, '凭证删除失败', 'OPERATION_ERROR', 400);
      }
    } catch (error) {
      logger.error('删除会计分录失败:', error);
      // 将业务错误信息（如"已过账不能删除"）返回给前端
      const statusCode =
        error.message.includes('不能删除') || error.message.includes('不存在') ? 400 : 500;
      ResponseHandler.error(
        res,
        error.message || '删除会计分录失败',
        'DELETE_ERROR',
        statusCode,
        error
      );
    }
  },

  // ===== 会计期间相关方法 =====

  /**
   * 获取所有会计期间
   */
  getAllPeriods: async (req, res) => {
    try {
      const query = req.query || {};
      const cacheKey = financeCache.buildPeriodsKey(query, financeCache.getRequestDataYear(req));
      const result = await financeCache.getOrSet(
        cacheKey,
        () => financeModel.getAllPeriods(query),
        financeCache.TTL.PERIODS
      );
      ResponseHandler.success(res, result, '获取会计期间列表成功');
    } catch (error) {
      logger.error('获取会计期间失败:', error);
      const statusCode = /must be/i.test(error.message || '') ? 400 : 500;
      ResponseHandler.error(
        res,
        error.message || '获取会计期间失败',
        statusCode === 400 ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        statusCode,
        error
      );
    }
  },

  /**
   * 获取单个会计期间
   */
  getPeriodById: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');
      const period = await financeModel.getPeriodById(id);

      if (!period) {
        return ResponseHandler.error(res, '会计期间不存在', 'NOT_FOUND', 404);
      }

      ResponseHandler.success(res, { period }, '获取会计期间成功');
    } catch (error) {
      logger.error('获取会计期间失败:', error);
      ResponseHandler.error(res, '获取会计期间失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建会计期间
   */
  createPeriod: async (req, res) => {
    try {
      const { period_name, start_date, end_date, is_adjusting, fiscal_year } = mapKeysToSnake(
        req.body || {}
      );

      // 验证必填字段
      if (!start_date || !end_date || !fiscal_year) {
        return ResponseHandler.error(
          res,
          '开始日期、结束日期和财政年度为必填项',
          'VALIDATION_ERROR',
          400
        );
      }

      let startDt;
      let endDt;
      try {
        startDt = new Date(`${normalizeDateInput(start_date, 'start_date')}T00:00:00`);
        endDt = new Date(`${normalizeDateInput(end_date, 'end_date')}T00:00:00`);
      } catch (error) {
        throw new BusinessError(error.message);
      }
      if (
        !Number.isInteger(Number(fiscal_year)) ||
        Number(fiscal_year) < 1000 ||
        Number(fiscal_year) > 9999
      ) {
        throw new BusinessError('会计年度必须为四位整数');
      }

      // 验证日期
      if (startDt > endDt) {
        return ResponseHandler.error(res, '开始日期不能晚于结束日期', 'VALIDATION_ERROR', 400);
      }

      // 判断是否跨月：如果跨度超过一个自然月，自动按月拆分
      const sameMonth =
        startDt.getFullYear() === endDt.getFullYear() && startDt.getMonth() === endDt.getMonth();

      if (sameMonth) {
        // 单月：直接创建一条
        const name =
          period_name || `${fiscal_year}年${String(startDt.getMonth() + 1).padStart(2, '0')}月`;
        const periodId = await financeModel.createPeriod({
          period_name: name,
          start_date,
          end_date,
          is_adjusting,
          fiscal_year,
        });
        await financeCache.invalidatePeriods();
        return ResponseHandler.success(
          res,
          { message: '会计期间创建成功', period_id: periodId },
          '创建成功',
          201
        );
      }

      // 跨月：自动按月拆分
      const periods = [];
      const cursor = new Date(startDt.getFullYear(), startDt.getMonth(), 1);
      const finalMonth = new Date(endDt.getFullYear(), endDt.getMonth(), 1);

      while (cursor <= finalMonth) {
        const year = cursor.getFullYear();
        const month = cursor.getMonth();
        const monthStr = String(month + 1).padStart(2, '0');
        const monthStart = `${year}-${monthStr}-01`;
        // 月末日期
        const lastDay = new Date(year, month + 1, 0).getDate();
        const monthEnd = `${year}-${monthStr}-${String(lastDay).padStart(2, '0')}`;

        periods.push({
          period_name: `${year}年${monthStr}月`,
          start_date: monthStart < start_date ? start_date : monthStart,
          end_date: monthEnd > end_date ? end_date : monthEnd,
          is_adjusting: is_adjusting || false,
          fiscal_year: year,
        });

        cursor.setMonth(cursor.getMonth() + 1);
      }

      // 批量创建
      const createdIds = [];
      const skipped = [];
      for (const p of periods) {
        try {
          const id = await financeModel.createPeriod(p);
          createdIds.push({ id, name: p.period_name });
        } catch (err) {
          // 重叠则跳过（已存在的期间）
          if (err.message && err.message.includes('overlaps')) {
            skipped.push(p.period_name);
          } else {
            throw err;
          }
        }
      }

      if (createdIds.length > 0) {
        await financeCache.invalidatePeriods();
      }

      const msg =
        skipped.length > 0
          ? `成功创建 ${createdIds.length} 个会计期间，${skipped.length} 个因重叠跳过`
          : `成功创建 ${createdIds.length} 个月度会计期间`;

      ResponseHandler.success(
        res,
        {
          message: msg,
          created: createdIds,
          skipped,
          total: createdIds.length,
        },
        msg,
        201
      );
    } catch (error) {
      logger.error('创建会计期间失败:', error);
      const statusCode = BusinessError.statusCodeOf(
        error,
        /overlaps|must|required|date/i.test(error.message || '') ? 400 : 500
      );
      ResponseHandler.error(
        res,
        error.message || '创建会计期间失败',
        statusCode === 400 ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        statusCode,
        error
      );
    }
  },

  /**
   * 关闭会计期间
   * 重要：必须通过 PeriodEndService 执行，以确保结账前完成：
   *   1. 未过账分录检查（阻断结账）
   *   2. 损益自动结转（收入/费用/成本 -> 本年利润）
   *   3. 期末余额快照计算
   */
  updatePeriod: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');
      const { period_name, start_date, end_date, is_adjusting, fiscal_year } = mapKeysToSnake(
        req.body || {}
      );

      if (!period_name || !start_date || !end_date || !fiscal_year) {
        return ResponseHandler.error(
          res,
          'period_name, start_date, end_date and fiscal_year are required',
          'VALIDATION_ERROR',
          400
        );
      }

      if (new Date(start_date) > new Date(end_date)) {
        return ResponseHandler.error(
          res,
          'start_date cannot be after end_date',
          'VALIDATION_ERROR',
          400
        );
      }

      const success = await financeModel.updatePeriod(id, {
        period_name,
        start_date,
        end_date,
        is_adjusting,
        fiscal_year,
      });

      if (!success) {
        return ResponseHandler.error(
          res,
          'Accounting period update failed',
          'OPERATION_ERROR',
          400
        );
      }

      await financeCache.invalidatePeriods();
      return ResponseHandler.success(res, { id }, 'Accounting period updated successfully');
    } catch (error) {
      logger.error('Update accounting period failed:', error);
      const statusCode = BusinessError.statusCodeOf(
        error,
        /not found|cannot|overlaps/i.test(error.message || '') ? 400 : 500
      );
      return ResponseHandler.error(
        res,
        error.message || 'Update accounting period failed',
        'PERIOD_UPDATE_ERROR',
        statusCode,
        error
      );
    }
  },

  closePeriod: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      // 检查期间是否存在
      const period = await financeModel.getPeriodById(id);
      if (!period) {
        return ResponseHandler.error(res, '会计期间不存在', 'NOT_FOUND', 404);
      }

      // 检查期间是否已关闭
      if (period.is_closed) {
        return ResponseHandler.error(res, '会计期间已关闭', 'VALIDATION_ERROR', 400);
      }

      // 使用 PeriodEndService 执行完整结账流程（含校验、损益结转、余额快照）
      const PeriodEndService = require('../../../services/business/PeriodEndService');
      const result = await PeriodEndService.closePeriod({
        period_id: parseInt(id),
        closed_by: req.user?.id || null,
        closing_date: currentDateString(),
      });

      await financeCache.invalidatePeriods();
      ResponseHandler.success(res, result, '会计期间关闭成功');
    } catch (error) {
      logger.error('关闭会计期间失败:', error);
      // 将具体的业务错误信息返回给前端（如"还有N条未过账分录"）
      ResponseHandler.error(
        res,
        error.message || '关闭会计期间失败',
        'PERIOD_CLOSE_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 重新开启会计期间
   * 通过 PeriodEndService 执行，确保：
   *   1. 检查后续期间是否已关闭（若已关闭则阻止反结账）
   *   2. 清理该期间的损益结转分录
   *   3. 清理期末余额快照
   */
  reopenPeriod: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      // 检查期间是否存在
      const period = await financeModel.getPeriodById(id);
      if (!period) {
        return ResponseHandler.error(res, '会计期间不存在', 'NOT_FOUND', 404);
      }

      // 检查期间是否已关闭
      if (!period.is_closed) {
        return ResponseHandler.error(res, '会计期间已处于开启状态', 'VALIDATION_ERROR', 400);
      }

      // 使用 PeriodEndService 执行完整反结账流程（含后续期间检查、数据清理）
      const PeriodEndService = require('../../../services/business/PeriodEndService');
      const result = await PeriodEndService.reopenPeriod({
        period_id: parseInt(id),
        reopened_by: req.user?.id ?? null,
      });

      await financeCache.invalidatePeriods();
      ResponseHandler.success(res, result, '会计期间重新开启成功');
    } catch (error) {
      logger.error('重新开启会计期间失败:', error);
      ResponseHandler.error(
        res,
        error.message || '重新开启会计期间失败',
        'PERIOD_REOPEN_ERROR',
        400,
        error
      );
    }
  },

  // ===== 试算平衡表相关方法 =====

  /**
   * 获取试算平衡表
   */
  getTrialBalance: async (req, res) => {
    try {
      const { period_id, periodId: camelPeriodId, startDate, endDate, nonZeroOnly: rawNonZeroOnly } = req.query;
      const rawPeriodId = period_id ?? camelPeriodId;
      const periodId = rawPeriodId ? parseInt(rawPeriodId, 10) : null;
      const dateRange = !periodId && startDate && endDate ? { startDate, endDate } : null;
      const nonZeroOnly = ['1', 'true'].includes(String(rawNonZeroOnly || '').trim().toLowerCase());

      const result = await financeModel.getTrialBalance(periodId, null, dateRange, { nonZeroOnly });

      ResponseHandler.success(res, result, '获取试算平衡表成功');
    } catch (error) {
      logger.error('获取试算平衡表失败:', error);
      ResponseHandler.error(res, '获取试算平衡表失败', 'SERVER_ERROR', 500, error);
    }
  },

  // ===== 期末结转相关方法 =====

  /**
   * 获取期末结转预览
   */
  getClosingPreview: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      if (!id) {
        return ResponseHandler.error(res, '会计期间ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const PeriodEndService = require('../../../services/business/PeriodEndService');
      const result = await PeriodEndService.getClosingPreview(parseInt(id));

      ResponseHandler.success(res, result, '获取期末结转预览成功');
    } catch (error) {
      logger.error('获取期末结转预览失败:', error);
      const message = error.message || '获取期末结转预览失败';
      ResponseHandler.error(res, message, 'SERVER_ERROR', 500, error);
    }
  },

  previewOpeningBalances: async (req, res) => {
    try {
      const balanceDate = req.query.balanceDate || currentDateString();
      const preview = await OpeningBalanceService.getPreview(balanceDate);
      ResponseHandler.success(res, preview, '期初余额来源预览生成成功');
    } catch (error) {
      logger.error('生成期初余额来源预览失败:', error);
      ResponseHandler.error(
        res,
        error.message || '生成期初余额来源预览失败',
        'SERVER_ERROR',
        500,
        error
      );
    }
  },

  initializeOpeningBalances: async (req, res) => {
    try {
      const { balanceDate, manualBalances = [] } = req.body;
      const result = await OpeningBalanceService.initialize({
        balanceDate: balanceDate || currentDateString(),
        manualBalances,
        setBy: getAuthenticatedUserId(req),
      });
      await financeCache.invalidateAccounts();
      ResponseHandler.success(res, result, `成功初始化${result.count}个科目的期初余额`);
    } catch (error) {
      logger.error('初始化期初余额失败:', error);
      ResponseHandler.error(
        res,
        error.message || '初始化期初余额失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 获取关账预检查中的未过账凭证明细
   */
  getClosingUnpostedEntries: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      if (!id) {
        return ResponseHandler.error(res, '会计期间ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const PeriodEndService = require('../../../services/business/PeriodEndService');
      const result = await PeriodEndService.getUnpostedEntries(parseInt(id));

      ResponseHandler.success(res, result, '获取未过账凭证明细成功');
    } catch (error) {
      logger.error('获取未过账凭证明细失败:', error);
      ResponseHandler.error(
        res,
        error.message || '获取未过账凭证明细失败',
        'SERVER_ERROR',
        500,
        error
      );
    }
  },

  /**
   * 修正关账预检查中的未过账凭证日期
   */
  updateClosingUnpostedEntryDates: async (req, res) => {
    try {
      const entryId = safeParseId(req.params.entryId, '凭证ID');

      if (!entryId) {
        return ResponseHandler.error(res, '凭证ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const PeriodEndService = require('../../../services/business/PeriodEndService');
      const result = await PeriodEndService.updateUnpostedEntryDates(parseInt(entryId), req.body);

      ResponseHandler.success(res, result, '修正凭证日期成功');
    } catch (error) {
      logger.error('修正未过账凭证日期失败:', error);
      const message = error.message || '修正未过账凭证日期失败';
      const statusCode = /不存在|不能|必须|日期|期间|已过账|已冲销/.test(message) ? 400 : 500;
      ResponseHandler.error(
        res,
        message,
        statusCode === 400 ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        statusCode,
        error
      );
    }
  },

  /**
   * 获取期间内未对账的银行流水
   */
  getClosingUnreconciledTransactions: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      if (!id) {
        return ResponseHandler.error(res, '会计期间ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const [periodInfo] = await db.pool.execute(
        'SELECT id, period_name, start_date, end_date, is_closed, is_adjusting, fiscal_year, created_at, updated_at, closed_by, closed_at, closing_date, reopened_by, reopened_at, status FROM gl_periods WHERE id = ?',
        [parseInt(id)]
      );

      if (periodInfo.length === 0) {
        return ResponseHandler.error(res, '会计期间不存在', 'NOT_FOUND', 404);
      }

      const period = periodInfo[0];

      // 查询期间内未对账的已审核银行流水
      const [transactions] = await db.pool.execute(
        `SELECT bt.id, bt.transaction_date, bt.transaction_type, bt.amount,
                bt.description, bt.reference_number, bt.related_party,
                bt.is_reconciled, bt.reconciliation_date, bt.status,
                ba.account_name, ba.account_number
         FROM bank_transactions bt
         LEFT JOIN bank_accounts ba ON ba.id = bt.bank_account_id
         WHERE bt.status = 'approved'
           AND COALESCE(bt.is_reconciled, 0) = 0
           AND bt.transaction_date BETWEEN ? AND ?
         ORDER BY bt.transaction_date ASC, bt.id ASC`,
        [period.start_date, period.end_date]
      );

      // 也查询缺少匹配证据的已对账流水
      const [manualReconciled] = await db.pool.execute(
        `SELECT bt.id, bt.transaction_date, bt.transaction_type, bt.amount,
                bt.description, bt.reference_number, bt.related_party,
                bt.is_reconciled, bt.reconciliation_date, bt.status,
                ba.account_name, ba.account_number
         FROM bank_transactions bt
         LEFT JOIN bank_accounts ba ON ba.id = bt.bank_account_id
         WHERE bt.status = 'approved'
           AND COALESCE(bt.is_reconciled, 0) = 1
           AND bt.transaction_date BETWEEN ? AND ?
           AND NOT EXISTS (
             SELECT 1 FROM bank_reconciliation_matches m WHERE m.bank_transaction_id = bt.id
           )
         ORDER BY bt.transaction_date ASC, bt.id ASC`,
        [period.start_date, period.end_date]
      );

      ResponseHandler.success(
        res,
        {
          period,
          unreconciledTransactions: transactions,
          manualReconciledTransactions: manualReconciled,
          unreconciledCount: transactions.length,
          manualReconciledCount: manualReconciled.length,
        },
        '获取未对账银行流水成功'
      );
    } catch (error) {
      logger.error('获取未对账银行流水失败:', error);
      ResponseHandler.error(
        res,
        error.message || '获取未对账银行流水失败',
        'SERVER_ERROR',
        500,
        error
      );
    }
  },

  /**
   * 执行期末结转
   */
  executeClosing: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      if (!id) {
        return ResponseHandler.error(res, '会计期间ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const PeriodEndService = require('../../../services/business/PeriodEndService'); // Lazy require or top level

      // 获取当前登录用户ID
      const operatorName = await getCurrentUserName(req); // PeriodEndService needs name for closed_by

      const result = await PeriodEndService.closePeriod({
        period_id: parseInt(id),
        closed_by: operatorName,
        closing_date: new Date(),
      });

      await financeCache.invalidatePeriods();
      ResponseHandler.success(res, result, '期末结转执行成功');
    } catch (error) {
      logger.error('执行期末结转失败:', error);
      const message = error.message || '执行期末结转失败';
      const statusCode = /不存在|已|未|不|不能|must|period|balance|closing/i.test(message)
        ? 400
        : 500;
      ResponseHandler.error(
        res,
        message,
        statusCode === 400 ? 'PERIOD_CLOSE_ERROR' : 'SERVER_ERROR',
        statusCode,
        error
      );
    }
  },

  /**
   * 获取期末结转历史
   */
  getClosingHistory: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '期间ID');

      if (!id) {
        return ResponseHandler.error(res, '会计期间ID为必填项', 'VALIDATION_ERROR', 400);
      }

      const entries = await financeModel.getClosingHistory(parseInt(id));

      ResponseHandler.success(res, { entries }, '获取期末结转历史成功');
    } catch (error) {
      logger.error('获取期末结转历史失败:', error);
      ResponseHandler.error(res, '获取期末结转历史失败', 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = financeController;
