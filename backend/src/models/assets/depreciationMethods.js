const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const financeModel = require('../finance');
const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');
const CodeGeneratorService = require('../../services/business/CodeGeneratorService');
const DocumentLinkService = require('../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { accountingConfig } = require('../../config/accountingConfig');
const { toLocalDateString } = require('../../utils/dateUtils');
const { calculateDepreciationSnapshot } = require('../../utils/finance/assetDepreciation');

const {
  getOpenAccountingPeriodId,
  requirePositiveInteger,
  normalizeDepreciationMonth,
  toLocalMonthString,
  roundMoney,
  calculateAssetNetBookValue,
  ensureAssetReadyForFinanceAction,
} = require('./shared');

const methods = {
  /**
   * 计算固定资产折旧
   * @param {Object} params 折旧参数
   * @param {Number} params.assetId 资产ID
   * @param {Number} params.periodId 会计期间ID
   * @param {String} params.depreciationDate 折旧日期
   * @param {Object} params.glEntry 会计分录信息
   */
  calculateDepreciation: async (params) => {
    const connection = await db.pool.getConnection();
    try {
      logger.info('开始计算折旧，参数:', params);
      await connection.beginTransaction();
      const depreciationDate = toLocalDateString(params.depreciationDate);
      const depreciationMonth = toLocalMonthString(depreciationDate);

      // 获取资产信息
      const [assets] = await connection.query(
        'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
        [params.assetId]
      );
      if (assets.length === 0) {
        throw new Error('资产不存在或已被删除');
      }

      const asset = assets[0];
      ensureAssetReadyForFinanceAction(asset, '折旧计提');
      if (asset.status !== '在用') {
        throw new Error(`折旧计提失败：资产状态为${asset.status}`);
      }
      logger.info('获取到资产信息:', {
        id: asset.id,
        name: asset.asset_name,
        cost: asset.acquisition_cost,
      });

      // 检查当前期间是否已计提折旧
      try {
        const [existingDepreciation] = await connection.query(
          'SELECT id, asset_id, period_id, depreciation_date, depreciation_amount, book_value_before, book_value_after, is_posted, voucher_no, notes, created_at FROM asset_depreciation WHERE asset_id = ? AND period_id = ?',
          [params.assetId, params.periodId]
        );

        if (existingDepreciation.length > 0) {
          throw new Error('该资产在当前会计期间已计提折旧');
        }
      } catch (depError) {
        // 如果查询失败，检查是否是表不存在的错误
        if (depError.code === 'ER_NO_SUCH_TABLE') {
          // 表结构由 migrations/20260312000008_baseline_asset_bank_tables.js 管理
          // 如果表不存在，说明迁移尚未执行
          logger.error('asset_depreciation 表不存在，请确认 Knex 迁移已执行');
          throw new Error('asset_depreciation 表不存在，请先运行 npm run migrate', {
            cause: depError,
          });
        } else if (depError.message !== '该资产在当前会计期间已计提折旧') {
          throw depError;
        }
      }

      // 计算折旧金额
      let depreciationAmount = 0;
      const depreciableValue = asset.acquisition_cost - (asset.salvage_value || 0);
      logger.info('可计提折旧价值:', depreciableValue);

      switch (asset.depreciation_method) {
        case '直线法':
        case 'straight_line':
          // 每月折旧金额 = (原值 - 残值) / 使用年限(月)
          depreciationAmount = depreciableValue / (asset.useful_life || 60); // 默认5年
          break;

        case '双倍余额递减法':
        case 'double_declining': {
          // 每月折旧率 = 2 / 使用年限(月)
          // 每月折旧金额 = 账面净值 * 折旧率
          const monthlyRate = 2 / (asset.useful_life || 60);
          depreciationAmount = (asset.current_value - asset.accumulated_depreciation) * monthlyRate;

          // 确保不会折旧到低于残值
          if (
            asset.current_value - asset.accumulated_depreciation - depreciationAmount <
            asset.salvage_value
          ) {
            depreciationAmount =
              asset.current_value - asset.accumulated_depreciation - asset.salvage_value;
          }
          break;
        }

        case '年数总和法':
        case 'sum_of_years':
          depreciationAmount = calculateDepreciationSnapshot(
            asset,
            depreciationDate
          ).depreciationAmount;
          break;

        case '工作量法':
        case 'units_of_production':
          // 工作量法需要额外参数，这里暂不实现
          logger.warn('工作量法暂不支持自动计算，使用直线法替代');
          depreciationAmount = depreciableValue / (asset.useful_life || 60);
          break;

        case '不计提':
        case 'no_depreciation':
          depreciationAmount = 0;
          break;

        default:
          logger.warn(`未知的折旧方法 ${asset.depreciation_method}，使用直线法`);
          depreciationAmount = depreciableValue / (asset.useful_life || 60);
      }

      // 确保折旧金额不为负
      depreciationAmount = Math.max(0, depreciationAmount);

      // 四舍五入到2位小数
      depreciationAmount = Math.round(depreciationAmount * 100) / 100;
      logger.info('计算出的折旧金额:', depreciationAmount);

      // 计算折旧前后的账面价值
      const bookValueBefore = calculateAssetNetBookValue(asset);
      const bookValueAfter = bookValueBefore - depreciationAmount;
      logger.info('折旧前账面价值:', bookValueBefore, '折旧后账面价值:', bookValueAfter);

      try {
        // 插入折旧记录
        const [depResult] = await connection.query(
          `INSERT INTO asset_depreciation
          (asset_id, period_id, depreciation_date, depreciation_amount,
           book_value_before, book_value_after, is_posted, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            params.assetId,
            params.periodId,
            depreciationDate,
            depreciationAmount,
            bookValueBefore,
            bookValueAfter,
            false, // 初始未过账
            params.notes || null,
          ]
        );

        const depreciationId = depResult.insertId;
        logger.info('折旧记录已创建，ID:', depreciationId);

        // 更新资产的累计折旧和当前价值 (当前价值 = 原值 - 新累计折旧 - 减值准备)
        await connection.query(
          `UPDATE fixed_assets
           SET accumulated_depreciation = accumulated_depreciation + ?,
               current_value = acquisition_cost - (accumulated_depreciation + ?) - IFNULL(impairment_amount, 0),
               net_value = acquisition_cost - (accumulated_depreciation + ?) - IFNULL(impairment_amount, 0)
           WHERE id = ?`,
          [depreciationAmount, depreciationAmount, depreciationAmount, params.assetId]
        );
        logger.info('资产记录已更新');

        // 如果提供了会计分录信息，创建折旧会计分录
        if (params.glEntry) {
          const entryData = {
            entry_number: params.glEntry.entry_number,
            entry_date: depreciationDate,
            posting_date: depreciationDate,
            document_type: '折旧单',
            document_number: `DEP-${asset.asset_code}-${depreciationMonth}`,
            period_id: params.periodId,
            description: `固定资产折旧: ${asset.asset_name}`,
            created_by: params.glEntry.created_by,
            status: 'posted',
            is_posted: 1,
          };

          // 折旧分录明细
          const entryItems = [
            // 借：折旧费用
            {
              account_id: params.glEntry.expense_account_id,
              department_id: asset.department_id || null,
              debit_amount: depreciationAmount,
              credit_amount: 0,
              description: `折旧费用 - ${asset.asset_name}`,
            },
            // 贷：累计折旧
            {
              account_id: params.glEntry.accumulated_depreciation_account_id,
              department_id: asset.department_id || null,
              debit_amount: 0,
              credit_amount: depreciationAmount,
              description: `累计折旧 - ${asset.asset_name}`,
            },
          ];

          // 创建会计分录
          const entryId = await financeModel.createEntry(entryData, entryItems, connection);
          await DocumentLinkService.tryAutoLink(
            DocType.ASSET,
            params.assetId,
            asset.asset_code,
            DocType.FINANCE_VOUCHER,
            entryId,
            entryData.entry_number,
            params.glEntry.created_by || null,
            connection
          );
          await DocumentLinkService.tryAutoLink(
            DocType.ASSET_DEPRECIATION,
            depreciationId,
            `${asset.asset_code}-${depreciationMonth}`,
            DocType.FINANCE_VOUCHER,
            entryId,
            entryData.entry_number,
            params.glEntry.created_by || null,
            connection
          );

          // 将折旧记录标记为已过账
          await connection.query('UPDATE asset_depreciation SET is_posted = true WHERE id = ?', [
            depreciationId,
          ]);
        }

        await connection.commit();
        logger.info('事务已提交，折旧计算完成');
        return depreciationId;
      } catch (error) {
        logger.error('插入折旧记录时出错:', error);
        throw error;
      }
    } catch (error) {
      await connection.rollback();
      logger.error('计算固定资产折旧失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 批量试算折旧，不落库。
   * @param {string} depreciationDate 折旧年月或日期
   * @param {string|number|null} categoryId 资产类别
   * @param {string|null} department 部门名称
   */
  calculateBatchDepreciation: async (depreciationDate, categoryId = null, department = null) => {
    const month = normalizeDepreciationMonth(depreciationDate);
    const depreciationMonthStart = `${month}-01`;
    const queryParams = [];
    const where = [
      "fa.status = '在用'",
      "fa.audit_status = 'approved'",
      "fa.depreciation_method <> '不计提'",
    ];

    if (categoryId) {
      where.push('fa.category_id = ?');
      queryParams.push(categoryId);
    }
    if (department) {
      where.push('d.name = ?');
      queryParams.push(department);
    }

    const [assets] = await db.pool.query(
      `SELECT fa.id, fa.asset_code, fa.asset_name, fa.category_id,
              ac.name as category_name, fa.acquisition_date, fa.depreciation_start_date, fa.acquisition_cost,
              fa.current_value, fa.accumulated_depreciation, fa.impairment_amount, fa.salvage_value,
              fa.useful_life, fa.depreciation_method, fa.location_id,
              fa.department_id, d.name as department_name, fa.status,
              fad.id as depreciation_detail_id
       FROM fixed_assets fa
       LEFT JOIN asset_categories ac ON fa.category_id = ac.id
       LEFT JOIN departments d ON fa.department_id = d.id
       LEFT JOIN fixed_asset_depreciation_details fad
              ON fad.asset_id = fa.id
             AND DATE_FORMAT(fad.depreciation_date, '%Y-%m') = ?
       WHERE ${where.join(' AND ')}
       ORDER BY fa.asset_code`,
      [month, ...queryParams]
    );

    return assets.map((asset) => {
      const snapshot = calculateDepreciationSnapshot(
        asset,
        depreciationMonthStart,
        Boolean(asset.depreciation_detail_id)
      );

      return {
        id: asset.id,
        assetCode: asset.asset_code,
        assetName: asset.asset_name,
        categoryId: asset.category_id,
        categoryName: asset.category_name || '',
        department: asset.department_name || '',
        location: asset.location_id || '',
        purchaseDate: asset.acquisition_date,
        originalValue: snapshot.originalValue,
        netValueBefore: snapshot.netValueBefore,
        depreciationAmount: snapshot.depreciationAmount,
        netValueAfter: snapshot.netValueAfter,
        usedMonths: snapshot.usedMonths,
        usefulLife: Math.ceil(snapshot.usefulLifeMonths / 12),
        salvageRate:
          snapshot.originalValue > 0
            ? roundMoney((snapshot.residualValue / snapshot.originalValue) * 100)
            : 0,
        depreciationMethod: snapshot.normalizedMethod,
        status: asset.status,
        submitted: Boolean(asset.depreciation_detail_id),
      };
    });
  },

  /**
   * 批量提交折旧计提
   * @param {string} depreciationDate 折旧日期 (YYYY-MM格式)
   * @param {Array} assets 资产列表
   */
  submitDepreciation: async (depreciationDate, assets, options = {}) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      logger.info('开始批量提交折旧计提:', { depreciationDate, assetsCount: assets.length });

      const depreciationMonth = normalizeDepreciationMonth(depreciationDate);
      const depreciationDateFormatted = `${depreciationMonth}-01`;
      const periodId = await getOpenAccountingPeriodId(connection, depreciationDateFormatted);
      const createdBy = requirePositiveInteger(options.created_by, 'created_by');

      // 获取折旧相关的会计科目（通过配置获取，避免硬编码）
      await accountingConfig.loadFromDatabase(db);
      const depExpCode = accountingConfig.getAccountCode('DEPRECIATION_EXPENSE');
      const accDepCode = accountingConfig.getAccountCode('ACCUMULATED_DEPRECIATION');

      const [expenseAccount] = await connection.execute(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true',
        [depExpCode]
      );

      const [accumulatedDepreciationAccount] = await connection.execute(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = true',
        [accDepCode]
      );

      if (expenseAccount.length === 0 || accumulatedDepreciationAccount.length === 0) {
        throw new Error('未找到折旧相关的会计科目，请检查科目设置');
      }

      const expenseAccountId = expenseAccount[0].id;
      const accumulatedDepreciationAccountId = accumulatedDepreciationAccount[0].id;

      let totalDepreciationAmount = 0;
      const depreciationRecords = [];
      const skippedAssets = [];

      // 处理每个资产的折旧
      for (const assetData of assets) {
        const { id: assetId, depreciationAmount, netValueAfter } = assetData;

        if (!assetId) {
          skippedAssets.push({ assetId: null, reason: '缺少资产ID' });
          continue;
        }

        // 获取资产信息
        const [assetInfo] = await connection.execute(
          'SELECT id, asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, accumulated_depreciation, impairment_amount, location_id, department_id, custodian, status, audit_status, audited_by, audited_at, notes, created_at, updated_at, depreciation_start_date, depreciation_end_date, last_depreciation_date, net_value FROM fixed_assets WHERE id = ? FOR UPDATE',
          [assetId]
        );

        if (assetInfo.length === 0) {
          skippedAssets.push({ assetId, reason: '资产不存在' });
          continue;
        }

        const asset = assetInfo[0];
        if (asset.audit_status !== 'approved') {
          skippedAssets.push({ assetId, assetName: asset.asset_name, reason: '资产未审核' });
          continue;
        }
        if (asset.status !== '在用') {
          skippedAssets.push({
            assetId,
            assetName: asset.asset_name,
            reason: `资产状态为${asset.status}`,
          });
          continue;
        }

        // 检查是否已经计提过当月折旧
        const [existingDepreciation] = await connection.execute(
          `SELECT id FROM fixed_asset_depreciation_details
           WHERE asset_id = ? AND DATE_FORMAT(depreciation_date, '%Y-%m') = ?`,
          [assetId, depreciationMonth]
        );

        if (existingDepreciation.length > 0) {
          skippedAssets.push({
            assetId,
            assetName: asset.asset_name,
            reason: `${depreciationMonth}已计提折旧`,
          });
          continue;
        }

        const snapshot = calculateDepreciationSnapshot(asset, depreciationDateFormatted);
        if (snapshot.depreciationAmount <= 0) {
          skippedAssets.push({ assetId, assetName: asset.asset_name, reason: '无可计提折旧金额' });
          continue;
        }

        const requestedDepreciationAmount = Number(depreciationAmount);
        if (
          Number.isFinite(requestedDepreciationAmount) &&
          requestedDepreciationAmount > 0 &&
          Math.abs(roundMoney(requestedDepreciationAmount) - snapshot.depreciationAmount) > 0.01
        ) {
          throw new Error(
            `资产 ${asset.asset_name} 折旧金额与服务端试算不一致：提交 ${roundMoney(requestedDepreciationAmount).toFixed(2)}，应为 ${snapshot.depreciationAmount.toFixed(2)}`
          );
        }

        const validDepreciationAmount = snapshot.depreciationAmount;
        const bookValueBefore = snapshot.netValueBefore;
        const newAccumulatedDepreciation = parseFloat(
          (parseFloat(asset.accumulated_depreciation || 0) + validDepreciationAmount).toFixed(2)
        );
        const bookValueAfter = snapshot.netValueAfter;
        const newNetValue = bookValueAfter;

        if (
          netValueAfter !== undefined &&
          Number.isFinite(Number(netValueAfter)) &&
          Math.abs(Number(netValueAfter) - bookValueAfter) > 0.01
        ) {
          throw new Error(
            `资产 ${asset.asset_name} 折旧后净值与服务端试算不一致：提交 ${roundMoney(netValueAfter).toFixed(2)}，应为 ${bookValueAfter.toFixed(2)}`
          );
        }

        // 插入折旧明细记录
        const [depResult] = await connection.execute(
          `INSERT INTO fixed_asset_depreciation_details
           (asset_id, depreciation_date, depreciation_amount, accumulated_depreciation,
            net_value, book_value_before, book_value_after, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            assetId,
            depreciationDateFormatted,
            validDepreciationAmount,
            newAccumulatedDepreciation,
            newNetValue,
            bookValueBefore,
            bookValueAfter,
            `${depreciationDate}月度折旧计提`,
          ]
        );

        await connection.execute(
          `UPDATE fixed_assets
           SET accumulated_depreciation = ?, current_value = ?, net_value = ?, last_depreciation_date = ?
           WHERE id = ?`,
          [newAccumulatedDepreciation, newNetValue, newNetValue, depreciationDateFormatted, assetId]
        );

        totalDepreciationAmount += validDepreciationAmount;
        depreciationRecords.push({
          assetId,
          assetName: asset.asset_name,
          assetCode: asset.asset_code,
          departmentId: asset.department_id || null,
          depreciationAmount: validDepreciationAmount,
          depreciationId: depResult.insertId,
        });

        logger.info(`资产 ${asset.asset_name} 折旧计提完成: ${validDepreciationAmount}元`);
      }

      totalDepreciationAmount = roundMoney(totalDepreciationAmount);
      if (depreciationRecords.length === 0) {
        throw new Error('没有可计提折旧的资产');
      }

      let depreciationEntry = null;

      // 如果有折旧金额，创建汇总的会计分录
      if (totalDepreciationAmount > 0) {
        const entryNumber = await CodeGeneratorService.nextCode('asset_depreciation', connection);

        const entryData = {
          entry_number: entryNumber,
          entry_date: depreciationDateFormatted,
          posting_date: depreciationDateFormatted,
          document_type: DOCUMENT_TYPE_MAPPING.ASSET_DEPRECIATION,
          document_number: entryNumber,
          period_id: periodId,
          description: `${depreciationDate}月度折旧计提汇总`,
          created_by: createdBy,
          status: 'posted',
          is_posted: 1,
        };

        // Keep each asset's actual department when summarizing a mixed batch.
        const departmentTotals = new Map();
        for (const record of depreciationRecords) {
          const key = record.departmentId;
          departmentTotals.set(
            key,
            roundMoney((departmentTotals.get(key) || 0) + record.depreciationAmount)
          );
        }
        const entryItems = [...departmentTotals.entries()].flatMap(([departmentId, amount]) => [
          {
            account_id: expenseAccountId,
            debit_amount: amount,
            credit_amount: 0,
            department_id: departmentId,
            description: `${depreciationDate}月度折旧费用`,
          },
          {
            account_id: accumulatedDepreciationAccountId,
            debit_amount: 0,
            credit_amount: amount,
            department_id: departmentId,
            description: `${depreciationDate}月度累计折旧`,
          },
        ]);

        // 创建会计分录
        const financeModel = require('../finance');
        const entryId = await financeModel.createEntry(entryData, entryItems, connection);
        depreciationEntry = { entryId, entryNumber };

        logger.info(`创建折旧会计分录: ${entryNumber}, 金额: ${totalDepreciationAmount}元`);

        // 将生成的有效凭证号和分录主键回写到明细表，保证折旧明细到总账凭证可追溯
        const depIds = depreciationRecords.map((r) => r.depreciationId);
        if (depIds.length > 0) {
          const placeholders = depIds.map(() => '?').join(',');
          await connection.execute(
            `UPDATE fixed_asset_depreciation_details
             SET voucher_no = ?, entry_id = ?
             WHERE id IN (${placeholders})`,
            [entryNumber, entryId, ...depIds]
          );

          for (const record of depreciationRecords) {
            await DocumentLinkService.tryAutoLink(
              DocType.ASSET,
              record.assetId,
              record.assetCode,
              DocType.FINANCE_VOUCHER,
              entryId,
              entryNumber,
              createdBy,
              connection
            );
            await DocumentLinkService.tryAutoLink(
              DocType.ASSET_DEPRECIATION,
              record.depreciationId,
              `${record.assetCode}-${depreciationMonth}`,
              DocType.FINANCE_VOUCHER,
              entryId,
              entryNumber,
              createdBy,
              connection
            );
          }
        }
      }

      await connection.commit();
      logger.info('批量折旧计提完成:', {
        processedAssets: depreciationRecords.length,
        totalAmount: totalDepreciationAmount,
      });

      return {
        success: true,
        processedAssets: depreciationRecords.length,
        totalAmount: totalDepreciationAmount,
        records: depreciationRecords,
        skippedAssets,
        entry: depreciationEntry,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('批量提交折旧计提失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 获取折旧历史记录
   */
  getDepreciationHistory: async (assetId) => {
    try {
      const [records] = await db.pool.query(
        `SELECT id, asset_id, depreciation_date, depreciation_amount,
                book_value_before, book_value_after, entry_id, voucher_no, notes, created_at
         FROM fixed_asset_depreciation_details
         WHERE asset_id = ? ORDER BY depreciation_date DESC`,
        [assetId]
      );
      return records;
    } catch (error) {
      logger.error('获取折旧历史记录失败:', error);
      throw error;
    }
  },

  /**
   * 折旧预测 (未来N个月的折旧预测)
   */
  getDepreciationForecast: async (months = 6) => {
    try {
      const [assets] = await db.pool.query(
        `SELECT id, asset_name, acquisition_cost, current_value, accumulated_depreciation,
                impairment_amount, useful_life, salvage_value, depreciation_method, status,
                acquisition_date, depreciation_start_date
         FROM fixed_assets
         WHERE status = '在用' AND audit_status = 'approved' AND current_value > 0`
      );

      const forecast = [];
      const currentDate = new Date();
      currentDate.setDate(1); // Set to 1st of month to avoid edge case issues

      for (let i = 1; i <= months; i++) {
        const forecastDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + i, 1);
        const monthStr = toLocalMonthString(forecastDate); // YYYY-MM

        let monthTotal = 0;

        assets.forEach((asset) => {
          const snapshot = calculateDepreciationSnapshot(asset, `${monthStr}-01`);
          monthTotal += snapshot.depreciationAmount;
          asset.accumulated_depreciation = roundMoney(
            Number(asset.accumulated_depreciation || 0) + snapshot.depreciationAmount
          );
        });

        forecast.push({
          month: monthStr,
          amount: Math.round(monthTotal * 100) / 100,
        });
      }

      return forecast;
    } catch (error) {
      logger.error('获取折旧预测失败:', error);
      throw error;
    }
  },
};

module.exports = methods;
