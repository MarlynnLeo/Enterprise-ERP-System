const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { parsePagination, appendPaginationSQL } = require('../../utils/safePagination');
const financeModel = require('../finance');
const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');
const CodeGeneratorService = require('../../services/business/CodeGeneratorService');
const DocumentLinkService = require('../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { accountingConfig } = require('../../config/accountingConfig');
const { toLocalDateString } = require('../../utils/dateUtils');
const { toCents, fromCents } = require('../../utils/finance/settlementMath');
const { assertCnyBankAccount } = require('../../services/finance/BankCurrencyGuard');

const {
  getOpenAccountingPeriodId,
  requirePositiveInteger,
  roundMoney,
  IMPAIRABLE_ASSET_STATUSES,
  calculateAssetNetBookValue,
  ensureAssetReadyForFinanceAction,
  hasPositiveAmount,
} = require('./shared');

const methods = {
  /**
   * 资产处置（自动生成标准会计凭证）
   * 标准三步处理：①转入清理 ②收到变卖款 ③结转损益
   */
  disposeAsset: async (id, disposalData) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      disposalData.disposal_date = toLocalDateString(disposalData.disposal_date);

      // 获取资产信息
      const [assets] = await connection.query(
        'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
        [id]
      );
      if (assets.length === 0) {
        throw new Error('资产不存在或已被删除');
      }

      const asset = assets[0];
      ensureAssetReadyForFinanceAction(asset, '资产处置');

      // 根据处置方式设置对应状态
      const statusMap = {
        报废: '报废',
        出售: '已出售',
        转让: '已转让',
        捐赠: '已捐赠',
        其他: '已处置',
      };
      const newStatus = statusMap[disposalData.disposal_method] || '已处置';

      // ========== 自动生成会计凭证 ==========
      const acquisitionCost = parseFloat(asset.acquisition_cost || 0);
      const accumulatedDep = parseFloat(asset.accumulated_depreciation || 0);
      const impairmentAmount = parseFloat(asset.impairment_amount || 0);
      const netBookValue = calculateAssetNetBookValue(asset); // 净值
      const disposalAmount = roundMoney(disposalData.disposal_amount || 0);
      const gainLoss = roundMoney(disposalAmount - netBookValue); // 正值=收益, 负值=损失

      // Disposal amounts are CNY book values; validate the locked receipt account
      // before changing the asset or creating any accounting/bank entries.
      if (disposalAmount > 0) {
        if (!disposalData.bank_account_id) {
          throw new Error('资产处置有收款金额时必须选择实际收款银行账户');
        }
        disposalData.bank_account_id = requirePositiveInteger(
          disposalData.bank_account_id,
          'bank_account_id'
        );
        const [bankAccounts] = await connection.execute(
          'SELECT id, account_name, bank_name, currency_code FROM bank_accounts WHERE id = ? AND is_active = 1 FOR UPDATE',
          [disposalData.bank_account_id]
        );
        if (bankAccounts.length === 0) {
          throw new Error('资产处置收款银行账户不存在或已停用');
        }
        assertCnyBankAccount(bankAccounts[0], '资产处置收款');
      }

      // 动态查找会计科目
      const findAccount = async (code) => {
        const [rows] = await connection.query(
          'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true LIMIT 1',
          [code]
        );
        return rows.length > 0 ? rows[0].id : null;
      };

      await accountingConfig.loadFromDatabase(db);
      const getConfiguredAccount = async (configKey, label) => {
        const accountCode = accountingConfig.getAccountCode(configKey);
        const id = accountCode ? await findAccount(accountCode) : null;
        return { id, code: accountCode, label };
      };

      const fixedAssetAccount = await getConfiguredAccount('FIXED_ASSETS', '固定资产');
      const accDepAccount = await getConfiguredAccount('ACCUMULATED_DEPRECIATION', '累计折旧');
      const impairmentAccount = await getConfiguredAccount(
        'FIXED_ASSET_IMPAIRMENT_ALLOWANCE',
        '固定资产减值准备'
      );
      const clearingAccount = await getConfiguredAccount('FIXED_ASSET_CLEARING', '固定资产清理');
      const bankGlAccount = await getConfiguredAccount('BANK_DEPOSIT', '银行存款');
      const nonOpIncomeAccount = await getConfiguredAccount('NON_OPERATING_INCOME', '营业外收入');
      const nonOpExpenseAccount = await getConfiguredAccount('NON_OPERATING_EXPENSE', '营业外支出');

      const fixedAssetAccountId = fixedAssetAccount.id;
      const accDepAccountId = accDepAccount.id;
      const impairmentAccountId = impairmentAccount.id;
      const clearingAccountId = clearingAccount.id;
      const bankGlAccountId = bankGlAccount.id;
      const nonOpIncomeId = nonOpIncomeAccount.id;
      const nonOpExpenseId = nonOpExpenseAccount.id;

      // 检查必要科目是否存在
      if (!fixedAssetAccountId || !accDepAccountId || !clearingAccountId) {
        throw new Error(
          `固定资产处置缺少必要会计科目(${fixedAssetAccount.code || 'FIXED_ASSETS未配置'}/${accDepAccount.code || 'ACCUMULATED_DEPRECIATION未配置'}/${clearingAccount.code || 'FIXED_ASSET_CLEARING未配置'})`
        );
      }

      if (impairmentAmount > 0 && !impairmentAccountId) {
        throw new Error(
          `固定资产处置缺少固定资产减值准备科目(${impairmentAccount.code || 'FIXED_ASSET_IMPAIRMENT_ALLOWANCE未配置'})`
        );
      }

      if (disposalAmount > 0 && !bankGlAccountId) {
        throw new Error(
          `固定资产处置收款缺少银行存款科目(${bankGlAccount.code || 'BANK_DEPOSIT未配置'})`
        );
      }

      if (gainLoss > 0.01 && !nonOpIncomeId) {
        throw new Error(
          `固定资产处置收益缺少营业外收入科目(${nonOpIncomeAccount.code || 'NON_OPERATING_INCOME未配置'})`
        );
      }

      if (gainLoss < -0.01 && !nonOpExpenseId) {
        throw new Error(
          `固定资产处置损失缺少营业外支出科目(${nonOpExpenseAccount.code || 'NON_OPERATING_EXPENSE未配置'})`
        );
      }

      await connection.query(
        'UPDATE fixed_assets SET status = ?, current_value = 0, net_value = 0 WHERE id = ?',
        [newStatus, id]
      );

      {
        const periodId = await getOpenAccountingPeriodId(connection, disposalData.disposal_date);
        const createdBy = requirePositiveInteger(disposalData.created_by, 'created_by');

        const docNumber = await CodeGeneratorService.nextCode('asset_disposal', connection);
        const generatedEntries = [];
        let bankTransactionId = null;
        let bankTransactionNumber = null;

        // ① 凭证一：转入固定资产清理
        // 借：固定资产清理（净值）
        // 借：累计折旧（累计折旧金额）
        // 贷：固定资产（原值）
        const entry1Data = {
          entry_number: `${docNumber}-01`,
          entry_date: disposalData.disposal_date,
          posting_date: disposalData.disposal_date,
          document_type: '处置单',
          document_number: `${docNumber}-01`,
          period_id: periodId,
          description: `固定资产转入清理: ${asset.asset_name} (${asset.asset_code})`,
          created_by: createdBy,
          status: 'posted',
          is_posted: 1,
        };
        const entry1Items = [
          {
            account_id: clearingAccountId,
            debit_amount: netBookValue,
            credit_amount: 0,
            description: `固定资产清理-净值转入 - ${asset.asset_name}`,
          },
          {
            account_id: accDepAccountId,
            debit_amount: accumulatedDep,
            credit_amount: 0,
            description: `累计折旧转出 - ${asset.asset_name}`,
          },
          ...(impairmentAmount > 0
            ? [
                {
                  account_id: impairmentAccountId,
                  debit_amount: impairmentAmount,
                  credit_amount: 0,
                  description: `固定资产减值准备转出 - ${asset.asset_name}`,
                },
              ]
            : []),
          {
            account_id: fixedAssetAccountId,
            debit_amount: 0,
            credit_amount: acquisitionCost,
            description: `固定资产转出 - ${asset.asset_name}`,
          },
        ].filter(hasPositiveAmount);
        const entry1Id = await financeModel.createEntry(
          entry1Data,
          entry1Items.map((item) => ({ department_id: asset.department_id || null, ...item })),
          connection
        );
        generatedEntries.push({ entryId: entry1Id, entryNumber: entry1Data.entry_number });
        await DocumentLinkService.tryAutoLink(
          DocType.ASSET_DISPOSAL,
          id,
          docNumber,
          DocType.FINANCE_VOUCHER,
          entry1Id,
          entry1Data.entry_number,
          createdBy,
          connection
        );
        await DocumentLinkService.tryAutoLink(
          DocType.ASSET,
          id,
          asset.asset_code,
          DocType.FINANCE_VOUCHER,
          entry1Id,
          entry1Data.entry_number,
          createdBy,
          connection
        );
        logger.info(`资产处置凭证①(转入清理)已生成: ${entry1Data.entry_number}`);

        // ② 凭证二：收到变卖款（仅当处置金额 > 0 时）
        if (disposalAmount > 0 && bankGlAccountId) {
          const entry2Data = {
            entry_number: `${docNumber}-02`,
            entry_date: disposalData.disposal_date,
            posting_date: disposalData.disposal_date,
            document_type: '处置单',
            document_number: `${docNumber}-02`,
            period_id: periodId,
            description: `固定资产${disposalData.disposal_method}收款: ${asset.asset_name}`,
            created_by: createdBy,
            status: 'posted',
            is_posted: 1,
          };
          const entry2Items = [
            {
              account_id: bankGlAccountId,
              debit_amount: disposalAmount,
              credit_amount: 0,
              description: `${disposalData.disposal_method}收款 - ${asset.asset_name}`,
            },
            {
              account_id: clearingAccountId,
              debit_amount: 0,
              credit_amount: disposalAmount,
              description: `固定资产清理-收到变卖款 - ${asset.asset_name}`,
            },
          ];
          const entry2Id = await financeModel.createEntry(
            entry2Data,
            entry2Items.map((item) => ({ department_id: asset.department_id || null, ...item })),
            connection
          );
          generatedEntries.push({ entryId: entry2Id, entryNumber: entry2Data.entry_number });

          bankTransactionNumber = `${docNumber}-BANK`;
          const [existingBankTransactions] = await connection.execute(
            'SELECT id FROM bank_transactions WHERE transaction_number = ? LIMIT 1 FOR UPDATE',
            [bankTransactionNumber]
          );
          if (existingBankTransactions.length > 0) {
            throw new Error(`资产处置收款流水已存在，不能重复入账: ${bankTransactionNumber}`);
          }

          const [bankTxResult] = await connection.execute(
            `INSERT INTO bank_transactions
             (transaction_number, bank_account_id, transaction_date, transaction_type,
              amount, reference_number, description, is_reconciled, related_party, category,
              payment_method, created_by, status, gl_entry_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              bankTransactionNumber,
              disposalData.bank_account_id,
              disposalData.disposal_date,
              '存款',
              disposalAmount,
              docNumber,
              `固定资产${disposalData.disposal_method}收款: ${asset.asset_name} (${asset.asset_code})`,
              false,
              disposalData.handler || '资产处置',
              '资产处置',
              'bank_transfer',
              createdBy,
              'approved',
              entry2Id,
            ]
          );
          bankTransactionId = bankTxResult.insertId;
          await connection.execute(
            'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
            [disposalAmount, disposalData.disposal_date, disposalData.bank_account_id]
          );

          await DocumentLinkService.tryAutoLink(
            DocType.ASSET_DISPOSAL,
            id,
            docNumber,
            DocType.BANK_TRANSACTION,
            bankTransactionId,
            bankTransactionNumber,
            createdBy,
            connection
          );
          await DocumentLinkService.tryAutoLink(
            DocType.ASSET_DISPOSAL,
            id,
            docNumber,
            DocType.FINANCE_VOUCHER,
            entry2Id,
            entry2Data.entry_number,
            createdBy,
            connection
          );
          await DocumentLinkService.tryAutoLink(
            DocType.BANK_TRANSACTION,
            bankTransactionId,
            bankTransactionNumber,
            DocType.FINANCE_VOUCHER,
            entry2Id,
            entry2Data.entry_number,
            createdBy,
            connection
          );
          await DocumentLinkService.tryAutoLink(
            DocType.ASSET,
            id,
            asset.asset_code,
            DocType.BANK_TRANSACTION,
            bankTransactionId,
            bankTransactionNumber,
            createdBy,
            connection
          );
          logger.info(`资产处置凭证②(收到变卖款)已生成: ${entry2Data.entry_number}`);
        }

        // ③ 凭证三：结转处置损益（当有差额时）
        if (Math.abs(gainLoss) > 0.01) {
          const entry3Data = {
            entry_number: `${docNumber}-03`,
            entry_date: disposalData.disposal_date,
            posting_date: disposalData.disposal_date,
            document_type: '处置单',
            document_number: `${docNumber}-03`,
            period_id: periodId,
            description: `固定资产处置${gainLoss > 0 ? '净收益' : '净损失'}: ${asset.asset_name} ¥${Math.abs(gainLoss).toFixed(2)}`,
            created_by: createdBy,
            status: 'posted',
            is_posted: 1,
          };
          let entry3Items;
          if (gainLoss > 0 && nonOpIncomeId) {
            // 处置收益: 借-固定资产清理, 贷-营业外收入
            entry3Items = [
              {
                account_id: clearingAccountId,
                debit_amount: gainLoss,
                credit_amount: 0,
                description: `固定资产清理-结转收益 - ${asset.asset_name}`,
              },
              {
                account_id: nonOpIncomeId,
                debit_amount: 0,
                credit_amount: gainLoss,
                description: `资产处置收益 - ${asset.asset_name}`,
              },
            ];
          } else if (gainLoss < 0 && nonOpExpenseId) {
            // 处置损失: 借-营业外支出, 贷-固定资产清理
            const lossAmount = Math.abs(gainLoss);
            entry3Items = [
              {
                account_id: nonOpExpenseId,
                debit_amount: lossAmount,
                credit_amount: 0,
                description: `资产处置损失 - ${asset.asset_name}`,
              },
              {
                account_id: clearingAccountId,
                debit_amount: 0,
                credit_amount: lossAmount,
                description: `固定资产清理-结转损失 - ${asset.asset_name}`,
              },
            ];
          }

          if (entry3Items) {
            const entry3Id = await financeModel.createEntry(
              entry3Data,
              entry3Items.map((item) => ({ department_id: asset.department_id || null, ...item })),
              connection
            );
            generatedEntries.push({ entryId: entry3Id, entryNumber: entry3Data.entry_number });
            await DocumentLinkService.tryAutoLink(
              DocType.ASSET_DISPOSAL,
              id,
              docNumber,
              DocType.FINANCE_VOUCHER,
              entry3Id,
              entry3Data.entry_number,
              createdBy,
              connection
            );
            await DocumentLinkService.tryAutoLink(
              DocType.ASSET,
              id,
              asset.asset_code,
              DocType.FINANCE_VOUCHER,
              entry3Id,
              entry3Data.entry_number,
              createdBy,
              connection
            );
            logger.info(
              `资产处置凭证③(结转损益)已生成: ${entry3Data.entry_number}, ${gainLoss > 0 ? '收益' : '损失'}: ¥${Math.abs(gainLoss).toFixed(2)}`
            );
          }
        }

        await connection.commit();
        return {
          success: true,
          documentNumber: docNumber,
          entries: generatedEntries,
          bankTransactionId,
          bankTransactionNumber,
        };
      }
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 资产调拨
   * @param {Object} transferData 调拨数据
   * @returns {Promise<boolean>} 是否成功
   */
  transferAsset: async (transferData) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      logger.info('开始执行资产调拨，参数:', transferData);

      const [assets] = await connection.query(
        'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
        [transferData.assetId]
      );
      if (assets.length === 0) {
        throw new Error('资产不存在或已被删除');
      }

      const asset = assets[0];
      ensureAssetReadyForFinanceAction(asset, '资产调拨');

      // 1. 更新资产表中的部门、责任人和存放地点
      const updateResult = await connection.query(
        `UPDATE fixed_assets
         SET department_id = ?,
             custodian = ?,
             location_id = ?
         WHERE id = ?`,
        [
          transferData.newDepartment,
          transferData.newResponsible,
          transferData.newLocation,
          transferData.assetId,
        ]
      );

      logger.info('资产表更新结果:', updateResult);

      // 2. 创建资产调拨历史记录
      try {
        // 首先检查asset_transfers表是否存在
        const [tables] = await connection.query("SHOW TABLES LIKE 'asset_transfers'");

        // 如果表不存在，创建它
        // 如果表不存在，说明迁移尚未执行
        if (tables.length === 0) {
          // 表结构由 migrations/20260312000008_baseline_asset_bank_tables.js 管理
          logger.error('asset_transfers 表不存在，请确认 Knex 迁移已执行');
          throw new Error('asset_transfers 表不存在，请先运行 npm run migrate');
        }

        // 插入调拨记录
        const [insertResult] = await connection.query(
          `INSERT INTO asset_transfers
           (asset_id, transfer_date, from_department_id, to_department_id,
            from_responsible, to_responsible, from_location, to_location,
            reason, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            transferData.assetId,
            transferData.transferDate,
            asset.department_id || null,
            transferData.newDepartment || null,
            asset.custodian,
            transferData.newResponsible,
            asset.location_id,
            transferData.newLocation,
            transferData.transferReason,
            transferData.notes,
          ]
        );

        await DocumentLinkService.tryAutoLink(
          DocType.ASSET,
          asset.id,
          asset.asset_code,
          DocType.ASSET_TRANSFER,
          insertResult.insertId,
          `${asset.asset_code}-${transferData.transferDate}`,
          transferData.created_by || null,
          connection
        );

        logger.info('调拨记录已创建, ID:', insertResult.insertId);
      } catch (historyError) {
        logger.error('创建调拨历史记录失败:', historyError);
        throw historyError;
      }

      await methods.addChangeLog(
        asset.id,
        '调拨',
        transferData.created_by,
        [
          { field: '使用部门', oldVal: asset.department_id, newVal: transferData.newDepartment },
          { field: '责任人', oldVal: asset.custodian, newVal: transferData.newResponsible },
          { field: '存放地点', oldVal: asset.location_id, newVal: transferData.newLocation },
        ],
        transferData.transferReason || '',
        connection
      );

      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      logger.error('资产调拨失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 添加资产变动记录
   */
  addChangeLog: async (assetId, changeType, changedBy, details = [], remarks = '', conn = null) => {
    const dbConn = conn || db.pool;
    try {
      const { resolveActorUserId } = require('../../utils/userUtils');
      const actor = await resolveActorUserId(dbConn, changedBy);
      if (details.length === 0) {
        await dbConn.execute(
          'INSERT INTO asset_change_logs (asset_id, change_type, changed_by, remarks) VALUES (?, ?, ?, ?)',
          [assetId, changeType, String(actor), remarks]
        );
      } else {
        for (const d of details) {
          await dbConn.execute(
            'INSERT INTO asset_change_logs (asset_id, change_type, changed_by, field_name, old_value, new_value, remarks) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [
              assetId,
              changeType,
              String(actor),
              d.field,
              String(d.oldVal ?? ''),
              String(d.newVal ?? ''),
              remarks,
            ]
          );
        }
      }
    } catch (error) {
      logger.error('添加资产变动记录失败:', error);
      if (conn) throw error;
    }
  },

  /**
   * 获取资产变动记录
   */
  getAssetChangeLogs: async (assetId, page = 1, pageSize = 50) => {
    try {
      const pagination = parsePagination(page, pageSize, { defaultPageSize: 50, maxPageSize: 100 });
      const [total] = await db.pool.query(
        'SELECT COUNT(*) as count FROM asset_change_logs WHERE asset_id = ?',
        [assetId]
      );
      const logSql = appendPaginationSQL(
        `SELECT id, asset_id, change_type, change_date, changed_by,
                field_name, old_value, new_value, remarks
         FROM asset_change_logs WHERE asset_id = ?
         ORDER BY change_date DESC`,
        pagination.limit,
        pagination.offset
      );
      const [logs] = await db.pool.query(logSql, [assetId]);
      return { logs, total: total[0].count };
    } catch (error) {
      logger.error('获取资产变动记录失败:', error);
      throw error;
    }
  },

  /**
   * 计提固定资产减值准备
   */
  createImpairment: async (assetId, impairmentData) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      impairmentData.impairment_date = toLocalDateString(impairmentData.impairment_date);

      // 验证资产是否存在
      const [assets] = await connection.query(
        'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
        [assetId]
      );
      if (assets.length === 0) {
        throw new Error('资产不存在或已被删除');
      }

      const asset = assets[0];
      ensureAssetReadyForFinanceAction(asset, '资产减值');
      if (!IMPAIRABLE_ASSET_STATUSES.has(String(asset.status || '').trim())) {
        throw new Error(`资产减值失败：资产状态为${asset.status}，只有在用或闲置资产允许计提减值`);
      }

      const amount = roundMoney(impairmentData.impairment_amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error('减值准备金额必须大于0');
      }

      // 当前净值
      const netValue = calculateAssetNetBookValue(asset);
      if (amount > netValue) {
        throw new Error('减值准备金额不能大于资产当前净值');
      }
      const newNetValue = roundMoney(netValue - amount);

      const [existingImpairments] = await connection.query(
        `SELECT id, voucher_no
         FROM asset_impairments
         WHERE asset_id = ? AND impairment_date = ? AND impairment_amount = ?
         LIMIT 1
         FOR UPDATE`,
        [assetId, impairmentData.impairment_date, amount]
      );
      if (existingImpairments.length > 0) {
        throw new Error(
          `该资产在 ${impairmentData.impairment_date} 已存在相同金额的减值记录，不能重复计提`
        );
      }

      // 1. 插入减值记录
      const [insertResult] = await connection.query(
        `INSERT INTO asset_impairments
         (asset_id, impairment_date, impairment_amount, reason, handled_by)
         VALUES (?, ?, ?, ?, ?)`,
        [
          assetId,
          impairmentData.impairment_date,
          amount,
          impairmentData.reason || null,
          impairmentData.handled_by || null,
        ]
      );

      // 2. 更新固定资产表：增加 impairment_amount，且降低 current_value
      await connection.query(
        `UPDATE fixed_assets
         SET impairment_amount = impairment_amount + ?,
             current_value = ?,
             net_value = ?
         WHERE id = ?`,
        [amount, newNetValue, newNetValue, assetId]
      );

      // 3. 记录变更日志
      const changeNotes = `计提减值准备：金额 ${amount}。原因：${impairmentData.reason || '无'}`;
      await methods.addChangeLog(
        assetId,
        '计提减值',
        impairmentData.handled_by || impairmentData.created_by,
        [{ field: 'current_value', oldVal: netValue, newVal: newNetValue }],
        changeNotes,
        connection
      );

      await accountingConfig.loadFromDatabase(db);
      const lossAccountCode = accountingConfig.getAccountCode('ASSET_IMPAIRMENT_LOSS');
      const allowanceAccountCode = accountingConfig.getAccountCode(
        'FIXED_ASSET_IMPAIRMENT_ALLOWANCE'
      );

      const [lossAccounts] = await connection.query(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true LIMIT 1',
        [lossAccountCode]
      );
      const [allowanceAccounts] = await connection.query(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true LIMIT 1',
        [allowanceAccountCode]
      );

      if (lossAccounts.length === 0 || allowanceAccounts.length === 0) {
        throw new Error(
          `Asset impairment is missing required GL accounts (${lossAccountCode || 'ASSET_IMPAIRMENT_LOSS未配置'}/${allowanceAccountCode || 'FIXED_ASSET_IMPAIRMENT_ALLOWANCE未配置'})`
        );
      }

      const periodId = await getOpenAccountingPeriodId(connection, impairmentData.impairment_date);
      const documentNumber = `AIMP-${insertResult.insertId}`;
      const glEntryId = await financeModel.createEntry(
        {
          entry_number: documentNumber,
          entry_date: impairmentData.impairment_date,
          posting_date: impairmentData.impairment_date,
          document_type:
            DOCUMENT_TYPE_MAPPING.ASSET_IMPAIRMENT || DOCUMENT_TYPE_MAPPING.ASSET_DEPRECIATION,
          document_number: documentNumber,
          period_id: periodId,
          description: `Fixed asset impairment: ${asset.asset_name} (${asset.asset_code})`,
          created_by: requirePositiveInteger(impairmentData.created_by || 1, 'created_by'),
          status: 'posted',
          is_posted: 1,
        },
        [
          {
            account_id: lossAccounts[0].id,
            department_id: asset.department_id || null,
            debit_amount: amount,
            credit_amount: 0,
            description: `Impairment loss - ${asset.asset_name}`,
          },
          {
            account_id: allowanceAccounts[0].id,
            department_id: asset.department_id || null,
            debit_amount: 0,
            credit_amount: amount,
            description: `Fixed asset impairment allowance - ${asset.asset_name}`,
          },
        ],
        connection
      );

      await connection.query(
        'UPDATE asset_impairments SET gl_entry_id = ?, voucher_no = ? WHERE id = ?',
        [glEntryId, documentNumber, insertResult.insertId]
      );

      const createdBy = requirePositiveInteger(impairmentData.created_by || 1, 'created_by');
      await DocumentLinkService.tryAutoLink(
        DocType.ASSET_IMPAIRMENT,
        insertResult.insertId,
        documentNumber,
        DocType.FINANCE_VOUCHER,
        glEntryId,
        documentNumber,
        createdBy,
        connection
      );
      await DocumentLinkService.tryAutoLink(
        DocType.ASSET,
        assetId,
        asset.asset_code,
        DocType.ASSET_IMPAIRMENT,
        insertResult.insertId,
        documentNumber,
        createdBy,
        connection
      );
      await DocumentLinkService.tryAutoLink(
        DocType.ASSET,
        assetId,
        asset.asset_code,
        DocType.FINANCE_VOUCHER,
        glEntryId,
        documentNumber,
        createdBy,
        connection
      );

      await connection.commit();
      return insertResult.insertId;
    } catch (error) {
      await connection.rollback();
      logger.error('计提减值准备失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 获取资产的减值准备记录
   */
  getImpairments: async (assetId) => {
    try {
      const [records] = await db.pool.query(
        `SELECT id, asset_id, impairment_date, impairment_amount, reason, handled_by, created_at,
                gl_entry_id, voucher_no
         FROM asset_impairments
         WHERE asset_id = ? ORDER BY impairment_date DESC`,
        [assetId]
      );
      return records;
    } catch (error) {
      logger.error('获取资产减值记录失败:', error);
      throw error;
    }
  },

  /**
   * 资产拆分业务
   * 拆分是将一个具有一定价值和数量（可选记录）的资产拆分成两个资产
   * 通常用于将大型资产(如整套设备)中的部分拆解出来作为独立资产使用或处置
   */
  splitAsset: async (assetId, splitData, userId) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      // 1. 获取原资产信息
      const [assets] = await connection.query(
        'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
        [assetId]
      );
      if (assets.length === 0) {
        throw new Error('资产不存在或已被删除');
      }

      const originalAsset = assets[0];
      ensureAssetReadyForFinanceAction(originalAsset, '资产拆分');

      // 拆分值计算
      const requestedCost = Number(splitData.split_cost);
      const splitCostCents = toCents(requestedCost);
      if (
        !Number.isFinite(requestedCost) ||
        !Number.isSafeInteger(splitCostCents) ||
        splitCostCents <= 0
      ) {
        throw new Error('拆分金额必须大于0');
      }
      const originalCostCents = toCents(originalAsset.acquisition_cost);
      if (splitCostCents >= originalCostCents) {
        throw new Error('拆分金额不能大于或等于原资产总价值');
      }
      const originalDepreciationCents = toCents(originalAsset.accumulated_depreciation);
      const originalImpairmentCents = toCents(originalAsset.impairment_amount);
      const originalSalvageCents = toCents(originalAsset.salvage_value);
      if (
        [
          originalCostCents,
          originalDepreciationCents,
          originalImpairmentCents,
          originalSalvageCents,
        ].some((value) => !Number.isSafeInteger(value) || value < 0) ||
        originalDepreciationCents + originalImpairmentCents > originalCostCents ||
        originalSalvageCents > originalCostCents
      )
        throw new Error('原资产账面金额不一致，请先核实原值、折旧、减值和残值');

      // 分币分配各账面组成，净值必须由原值减折旧和减值推导，不能另行按比例取整。
      const splitRatio = splitCostCents / originalCostCents;
      const splitDepreciationCents = Math.round(originalDepreciationCents * splitRatio);
      const splitImpairmentCents = Math.min(
        Math.round(originalImpairmentCents * splitRatio),
        splitCostCents - splitDepreciationCents
      );
      const splitSalvageCents = Math.round(originalSalvageCents * splitRatio);
      const splitCost = fromCents(splitCostCents);
      const splitDepreciation = fromCents(splitDepreciationCents);
      const splitImpairment = fromCents(splitImpairmentCents);
      const splitCurrentValue = fromCents(
        splitCostCents - splitDepreciationCents - splitImpairmentCents
      );
      const remainingCost = fromCents(originalCostCents - splitCostCents);
      const remainingDepreciation = fromCents(originalDepreciationCents - splitDepreciationCents);
      const remainingImpairment = fromCents(originalImpairmentCents - splitImpairmentCents);
      const remainingCurrentValue = fromCents(
        originalCostCents -
          splitCostCents -
          originalDepreciationCents +
          splitDepreciationCents -
          originalImpairmentCents +
          splitImpairmentCents
      );

      // 生成新资产编号
      const codePrefix = originalAsset.asset_code;
      // 找到这个资产已经拆分了多少次 (寻找类似 FA-2023-001-1 的编码)
      const [existingSplits] = await connection.query(
        'SELECT count(id) as count FROM fixed_assets WHERE asset_code LIKE ?',
        [`${codePrefix}-%`]
      );
      const splitSuffix = existingSplits[0].count + 1;
      const newAssetCode = `${codePrefix}-${splitSuffix}`;

      // 2. 创建新资产 (被拆分出来的新部分)
      const [insertResult] = await connection.query(
        `INSERT INTO fixed_assets
        (asset_code, asset_name, asset_type, category_id, acquisition_date,
         acquisition_cost, depreciation_method, useful_life, salvage_value,
         current_value, net_value, accumulated_depreciation, impairment_amount, location_id, department_id,
         custodian, status, notes, audit_status, audited_by, audited_at, created_by,
         depreciation_start_date, depreciation_end_date, last_depreciation_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newAssetCode,
          splitData.new_asset_name || `${originalAsset.asset_name}-拆分${splitSuffix}`,
          originalAsset.asset_type,
          originalAsset.category_id,
          originalAsset.acquisition_date,
          splitCost,
          originalAsset.depreciation_method,
          originalAsset.useful_life,
          fromCents(splitSalvageCents),
          splitCurrentValue,
          splitCurrentValue,
          splitDepreciation,
          splitImpairment,
          splitData.location_id || originalAsset.location_id,
          splitData.department_id || originalAsset.department_id,
          splitData.custodian || originalAsset.custodian,
          originalAsset.status,
          `自资产 ${originalAsset.asset_code} 拆分而来。原因：${splitData.reason || '无'}`,
          originalAsset.audit_status,
          originalAsset.audited_by || null,
          originalAsset.audited_at || null,
          userId || null,
          originalAsset.depreciation_start_date || null,
          originalAsset.depreciation_end_date || null,
          originalAsset.last_depreciation_date || null,
        ]
      );

      const newAssetId = insertResult.insertId;

      // 3. 更新原资产 (扣除拆分部分)
      await connection.query(
        `UPDATE fixed_assets
         SET acquisition_cost = ?,
             accumulated_depreciation = ?,
             impairment_amount = ?,
             current_value = ?,
             net_value = ?,
             salvage_value = ?
         WHERE id = ?`,
        [
          remainingCost,
          remainingDepreciation,
          remainingImpairment,
          remainingCurrentValue,
          remainingCurrentValue,
          fromCents(originalSalvageCents - splitSalvageCents),
          assetId,
        ]
      );

      // 4. 记录拆分变更日志
      const changeNotes = `执行资产拆分：拆分出价值 ${splitCost}，新资产为 ${newAssetCode}。原因：${splitData.reason || '无'}`;

      // 原资产变更日志
      await methods.addChangeLog(
        assetId,
        '资产拆分',
        userId,
        [
          {
            field: 'acquisition_cost',
            oldVal: originalAsset.acquisition_cost,
            newVal: remainingCost,
          },
        ],
        changeNotes,
        connection
      );

      // 新资产创建日志
      await methods.addChangeLog(
        newAssetId,
        '资产拆入',
        userId,
        [{ field: 'status', oldVal: '', newVal: originalAsset.status }],
        `由资产 ${originalAsset.asset_code} 拆分形成，新原值：${splitCost}`,
        connection
      );

      await DocumentLinkService.tryAutoLink(
        DocType.ASSET,
        assetId,
        originalAsset.asset_code,
        DocType.ASSET,
        newAssetId,
        newAssetCode,
        userId || null,
        connection
      );

      await connection.commit();
      return { newAssetId, newAssetCode };
    } catch (error) {
      await connection.rollback();
      logger.error('资产拆分失败模型层:', error);
      throw error;
    } finally {
      connection.release();
    }
  },
};

module.exports = methods;
