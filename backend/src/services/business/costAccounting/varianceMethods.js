/**
 * CostAccountingService — variance methods (mixin)
 * Attached via Object.assign so `this` resolves to CostAccountingService.
 * @module services/business/costAccounting/varianceMethods
 */

const { logger, db, globalConfigManager, Precision } = require('./runtime');
const { calculateProcessEfficiency } = require('../../../utils/productionEfficiency');

module.exports = {
  /**
   * 成本差异分析
   * @param {number} productionOrderId 生产订单ID
   * @returns {Object} 差异分析结果
   */
  async analyzeCostVariance(productionOrderId) {
    try {
      // 获取生产任务信息
      const [orderInfo] = await db.pool.execute(
        'SELECT id, code, plan_id, product_id, quantity, completed_quantity, start_date, expected_end_date, actual_start_time, actual_end_date, manager, status, remarks, created_at, updated_at, batch_number, actual_cost, material_cost, labor_cost, overhead_cost, pause_reason, pause_time, completed_at, cost_center_id, progress, deleted_at FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
        [productionOrderId]
      );

      if (orderInfo.length === 0) {
        throw new Error('生产任务不存在');
      }

      const order = orderInfo[0];

      // 计算标准成本
      const standardCost = await this.calculateStandardCost(order.product_id, order.quantity, {
        taskId: productionOrderId,
      });

      // 获取实际成本
      const [actualCostRecord] = await db.pool.execute(
        'SELECT id, production_order_id, product_id, quantity, material_cost, labor_cost, overhead_cost, total_cost, calculated_at, calculated_by FROM actual_costs WHERE production_order_id = ?',
        [productionOrderId]
      );

      let actualCost;
      if (actualCostRecord.length === 0) {
        // 如果没有实际成本记录，仅做只读预计算（严禁在差异分析查询中写库或生成总账凭证）
        actualCost = await this.calculateActualCost(productionOrderId, null, {
          postToGL: false,
          persist: false,
          requireInventoryApproval: false,
        });
      } else {
        const record = actualCostRecord[0];
        actualCost = {
          actualCost: {
            materialCost: record.material_cost,
            laborCost: record.labor_cost,
            overheadCost: record.overhead_cost,
            totalCost: record.total_cost,
            unitCost: record.total_cost / record.quantity,
          },
        };
      }

      // 计算差异
      const materialVariance =
        actualCost.actualCost.materialCost - standardCost.standardCost.materialCost;
      const laborVariance = actualCost.actualCost.laborCost - standardCost.standardCost.laborCost;
      const overheadVariance =
        actualCost.actualCost.overheadCost - standardCost.standardCost.overheadCost;
      const totalVariance = actualCost.actualCost.totalCost - standardCost.standardCost.totalCost;

      // 计算差异率
      const materialVarianceRate =
        standardCost.standardCost.materialCost > 0
          ? (materialVariance / standardCost.standardCost.materialCost) * 100
          : 0;
      const laborVarianceRate =
        standardCost.standardCost.laborCost > 0
          ? (laborVariance / standardCost.standardCost.laborCost) * 100
          : 0;
      const overheadVarianceRate =
        standardCost.standardCost.overheadCost > 0
          ? (overheadVariance / standardCost.standardCost.overheadCost) * 100
          : 0;
      const totalVarianceRate =
        standardCost.standardCost.totalCost > 0
          ? (totalVariance / standardCost.standardCost.totalCost) * 100
          : 0;

      return {
        productionOrderId,
        productId: order.product_id,
        quantity: order.quantity,
        standardCost: standardCost.standardCost,
        actualCost: actualCost.actualCost,
        variance: {
          material: {
            amount: materialVariance,
            rate: materialVarianceRate,
            favorable: materialVariance <= 0,
          },
          labor: {
            amount: laborVariance,
            rate: laborVarianceRate,
            favorable: laborVariance <= 0,
          },
          overhead: {
            amount: overheadVariance,
            rate: overheadVarianceRate,
            favorable: overheadVariance <= 0,
          },
          total: {
            amount: totalVariance,
            rate: totalVarianceRate,
            favorable: totalVariance <= 0,
          },
        },
      };
    } catch (error) {
      logger.error('成本差异分析失败:', error);
      throw error;
    }
  },

  /**
   * 计算效率差异（标准工时 vs 实际工时）
   * @param {number} taskId 生产任务ID
   * @returns {Promise<Object>} 效率差异分析结果
   */
  async calculateEfficiencyVariance(taskId) {
    const connection = await db.pool.getConnection();
    try {
      // 获取任务的工序信息
      const [processes] = await connection.execute(
        `
          SELECT
            pp.id,
            pp.process_name,
            pp.standard_hours,
            COALESCE(pp.quantity, pt.quantity) AS quantity,
            TIMESTAMPDIFF(SECOND, pp.actual_start_time, pp.actual_end_time) / 3600 as actual_hours,
            pp.efficiency_rate,
            pp.status
          FROM production_processes pp
          JOIN production_tasks pt ON pt.id = pp.task_id AND pt.deleted_at IS NULL
          WHERE pp.task_id = ?
          ORDER BY pp.id
        `,
        [taskId]
      );

      if (processes.length === 0) {
        return {
          taskId,
          hasData: false,
          message: '未找到工序记录',
        };
      }

      // 计算汇总数据
      let totalStandardHours = 0;
      let totalActualHours = 0;
      let comparableProcessCount = 0;
      const processDetails = [];

      for (const proc of processes) {
        const { standardHours, actualHours, hoursVariance, efficiencyRate, comparable } =
          calculateProcessEfficiency(proc);

        if (comparable) {
          totalStandardHours = Precision.add(totalStandardHours, standardHours);
          totalActualHours = Precision.add(totalActualHours, actualHours);
          comparableProcessCount += 1;
        }

        processDetails.push({
          processId: proc.id,
          processName: proc.process_name,
          standardHours,
          actualHours,
          hoursVariance,
          efficiencyRate: comparable ? Precision.round(efficiencyRate, 6) : null,
          favorable: comparable ? hoursVariance <= 0 : null,
          comparable,
          status: proc.status,
        });
      }

      // 从全局配置统一读取人工费率，严禁硬编码
      const costConfig = globalConfigManager.getConfig().cost;
      const laborRate = costConfig.laborRate;

      // 计算效率差异金额
      const hoursVariance = Precision.sub(totalActualHours, totalStandardHours);
      const efficiencyVarianceAmount = Precision.mul(hoursVariance, laborRate);
      const overallEfficiencyRate =
        totalStandardHours > 0 ? Precision.div(totalActualHours, totalStandardHours) : null;

      return {
        taskId,
        hasData: true,
        summary: {
          totalStandardHours: Math.round(totalStandardHours * 100) / 100,
          totalActualHours: Math.round(totalActualHours * 100) / 100,
          hoursVariance: comparableProcessCount ? Precision.round(hoursVariance, 2) : null,
          efficiencyRate: comparableProcessCount ? Precision.round(overallEfficiencyRate, 6) : null,
          efficiencyVarianceAmount: comparableProcessCount
            ? Precision.round(efficiencyVarianceAmount, 2)
            : null,
          laborRate,
          favorable: comparableProcessCount ? hoursVariance <= 0 : null,
          comparableProcessCount,
        },
        processDetails,
      };
    } catch (error) {
      logger.error('[CostAccounting] 效率差异分析失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 按产品分摊成本差异
   * 差异分摊率 = 产品产量 / 总产量
   *
   * @param {number} periodId 会计期间ID
   * @returns {Promise<Object>} 分摊结果
   */
  async allocateVariance(periodId) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      await this.assertOpenPeriod(connection, periodId);

      // 获取本期完工产品及其成本
      const [completedProducts] = await connection.execute(
        `
          SELECT
            pt.product_id,
            m.name as product_name,
            SUM(pt.quantity) as total_quantity,
            SUM(ac.material_cost) as actual_material,
            SUM(ac.labor_cost) as actual_labor,
            SUM(ac.overhead_cost) as actual_overhead,
            SUM(ac.total_cost) as actual_total
          FROM production_tasks pt
          JOIN actual_costs ac ON pt.id = ac.production_order_id
          JOIN materials m ON pt.product_id = m.id
          WHERE pt.status = 'completed'
            AND EXISTS (
              SELECT 1 FROM gl_periods gp
              WHERE gp.id = ?
              AND pt.completed_at >= gp.start_date
              AND pt.completed_at < DATE_ADD(gp.end_date, INTERVAL 1 DAY)
            )
          GROUP BY pt.product_id, m.name
        `,
        [periodId]
      );

      if (completedProducts.length === 0) {
        logger.info(`[Variance] 期间 ${periodId} 无完工产品，跳过差异分摊`);
        await connection.commit();
        return { skipped: true, reason: '无完工产品' };
      }

      // 计算总产量
      const totalQuantity = completedProducts.reduce(
        (sum, p) => Precision.add(sum, p.total_quantity || 0),
        0
      );

      // 计算各产品的标准成本
      const allocationDetails = [];
      let totalMaterialVariance = 0;
      let totalLaborVariance = 0;
      let totalOverheadVariance = 0;

      for (const product of completedProducts) {
        // 获取标准成本
        const stdCost = await this.calculateStandardCost(
          product.product_id,
          product.total_quantity
        );

        // 计算差异
        const materialVariance = Precision.sub(
          product.actual_material,
          stdCost.standardCost.materialCost
        );
        const laborVariance = Precision.sub(product.actual_labor, stdCost.standardCost.laborCost);
        const overheadVariance = Precision.sub(
          product.actual_overhead,
          stdCost.standardCost.overheadCost
        );
        const totalVariance = Precision.sumRound2(
          materialVariance,
          laborVariance,
          overheadVariance
        );

        // 计算分摊比例
        const allocationRate =
          totalQuantity > 0
            ? Precision.round(Precision.div(product.total_quantity, totalQuantity), 4)
            : 0;

        totalMaterialVariance = Precision.add(totalMaterialVariance, materialVariance);
        totalLaborVariance = Precision.add(totalLaborVariance, laborVariance);
        totalOverheadVariance = Precision.add(totalOverheadVariance, overheadVariance);

        allocationDetails.push({
          productId: product.product_id,
          productName: product.product_name,
          quantity: product.total_quantity,
          allocationRate,
          standardCost: stdCost.standardCost,
          actualCost: {
            materialCost: product.actual_material,
            laborCost: product.actual_labor,
            overheadCost: product.actual_overhead,
            totalCost: product.actual_total,
          },
          variance: {
            material: materialVariance,
            labor: laborVariance,
            overhead: overheadVariance,
            total: totalVariance,
          },
        });
      }

      const totalVarianceAmount = Precision.sumRound2(
        totalMaterialVariance,
        totalLaborVariance,
        totalOverheadVariance
      );

      // 查询期间信息及当期销售出库占比（用于将差异与制造费用池残余在 1405 库存商品与 6401 主营业务成本间合理分摊）
      const [periodRows] = await connection.execute(
        'SELECT id, period_name, start_date, end_date FROM gl_periods WHERE id = ? LIMIT 1',
        [periodId]
      );
      const period = periodRows[0] || {
        id: periodId,
        period_name: `P${periodId}`,
        start_date: null,
        end_date: null,
      };
      const entryDate = period.end_date
        ? String(period.end_date).slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      const startDate = period.start_date ? String(period.start_date).slice(0, 10) : entryDate;

      // 1) 核算出库占比（当期已发运销量 / 当期完工总产量，介于 0~1）
      let soldRatio = 0;
      if (totalQuantity > 0 && period.start_date && period.end_date) {
        const productIds = completedProducts.map((p) => Number(p.product_id)).filter(Boolean);
        if (productIds.length > 0) {
          try {
            const ph = productIds.map(() => '?').join(',');
            const [soldRows] = await connection.execute(
              `SELECT COALESCE(SUM(ABS(quantity)), 0) AS sold_qty
                 FROM inventory_ledger
                WHERE transaction_type = 'sales_outbound'
                  AND material_id IN (${ph})
                  AND created_at >= ?
                  AND created_at < DATE_ADD(?, INTERVAL 1 DAY)`,
              [...productIds, startDate, entryDate]
            );
            const soldQty = Number(soldRows[0]?.sold_qty || 0);
            soldRatio = Math.min(1, Math.max(0, Precision.round(soldQty / totalQuantity, 6)));
          } catch {
            soldRatio = 0;
          }
        }
      }

      // 2) 归集当期 5101（及旧 4101）制造费用科目池未结平残余（借方实际发生 - 贷方工单已吸收）
      let overheadResidualItems = [];
      let totalOverheadPoolResidual = 0;
      const financeModel = require('../../../models/finance');
      const { accountingConfig } = require('../../../config/accountingConfig');
      const LeafAccountResolver = require('../../finance/LeafAccountResolver');
      await accountingConfig.loadFromDatabase(db).catch(() => {});

      const docNo = `COSTVAR-${period.period_name || periodId}`;
      try {
        const [priorVarEntries] = await connection.execute(
          `SELECT id FROM gl_entries
            WHERE document_number = ?
              AND transaction_type = 'COST_VARIANCE_ALLOCATION'
              AND is_posted = 1
              AND COALESCE(is_reversed, 0) = 0
            FOR UPDATE`,
          [docNo]
        );
        for (const prior of priorVarEntries) {
          await financeModel.reverseEntry(
            prior.id,
            {
              entry_date: entryDate,
              posting_date: entryDate,
              period_id: periodId,
              description: `重算前冲回成本差异与制造费用分摊凭证 #${prior.id}`,
              created_by: 1,
            },
            connection
          );
        }

        const mfgPrefix = accountingConfig.getAccountCode('MANUFACTURING_EXPENSE') || '5101';
        const [mfgBalances] = await connection.execute(
          `SELECT ei.account_id, a.account_code, a.account_name, ei.department_id,
                  ROUND(SUM(ei.debit_amount - ei.credit_amount), 2) AS net_debit
             FROM gl_entry_items ei
             INNER JOIN gl_entries e ON e.id = ei.entry_id
             INNER JOIN gl_accounts a ON a.id = ei.account_id
            WHERE e.period_id = ?
              AND e.is_posted = 1
              AND COALESCE(e.is_reversed, 0) = 0
              AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = e.id)
              AND (a.account_code LIKE ? OR a.account_code LIKE '5101%' OR a.account_code LIKE '4101%')
            GROUP BY ei.account_id, a.account_code, a.account_name, ei.department_id
           HAVING ABS(ROUND(SUM(ei.debit_amount - ei.credit_amount), 2)) >= 0.01`,
          [periodId, `${mfgPrefix}%`]
        );
        overheadResidualItems = mfgBalances || [];
        totalOverheadPoolResidual = Precision.round2(
          overheadResidualItems.reduce((sum, row) => sum + Number(row.net_debit || 0), 0)
        );
      } catch (poolErr) {
        logger.warn('[Variance] 制造费用池残余扫描跳过:', poolErr.message);
      }

      // 3) 生成月度制造费用结平与成本差异分摊总账凭证（清零 5101 制造费用，并结转 5001 成本差异至 1405/6401）
      let voucherEntryId = null;
      const voucherLines = [];
      try {
        const fgAcc = await LeafAccountResolver.resolveLeafAccount(connection, {
          accountCode: accountingConfig.getAccountCode('INVENTORY_GOODS') || '1405',
        });
        const cogsAcc = await LeafAccountResolver.resolveLeafAccount(connection, {
          accountCode: accountingConfig.getAccountCode('COST_OF_GOODS_SOLD') || '6401',
        });
        const prodCostAcc = await LeafAccountResolver.resolveLeafAccount(connection, {
          accountCode: accountingConfig.getAccountCode('PRODUCTION_COST') || '5001',
        });

        let netAbsorptionToInventoryAndCogs = 0;

        // 3a. 结平 5101 制造费用所有末级科目残余（CAS 1 要求制造费用月末结转归零）
        for (const mfgRow of overheadResidualItems) {
          const netDebit = Precision.round2(mfgRow.net_debit);
          if (Math.abs(netDebit) < 0.01) continue;
          voucherLines.push({
            account_id: Number(mfgRow.account_id),
            department_id: mfgRow.department_id || null,
            debit_amount: netDebit < 0 ? Math.abs(netDebit) : 0,
            credit_amount: netDebit > 0 ? netDebit : 0,
            description: `${period.period_name}结平制造费用(${mfgRow.account_code} ${mfgRow.account_name})`,
          });
          netAbsorptionToInventoryAndCogs = Precision.round2(
            netAbsorptionToInventoryAndCogs + netDebit
          );
        }

        // 3b. 若存在当期生产成本标准与实际未吸收差异且 5001 有残余，同步结转 5001 差异
        if (prodCostAcc && Math.abs(totalVarianceAmount) >= 0.01) {
          const [prodResidualRows] = await connection
            .execute(
              `SELECT ROUND(COALESCE(SUM(ei.debit_amount - ei.credit_amount), 0), 2) AS net_debit
                 FROM gl_entry_items ei
                 INNER JOIN gl_entries e ON e.id = ei.entry_id
                 INNER JOIN gl_accounts a ON a.id = ei.account_id
                WHERE e.period_id = ?
                  AND e.is_posted = 1
                  AND COALESCE(e.is_reversed, 0) = 0
                  AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = e.id)
                  AND (a.account_code LIKE '5001%' OR a.account_code LIKE '4001%')`,
              [periodId]
            )
            .catch(() => [[{ net_debit: 0 }]]);
          const prodResidual = Precision.round2(prodResidualRows[0]?.net_debit || 0);
          if (Math.abs(prodResidual) >= 0.01) {
            voucherLines.push({
              account_id: Number(prodCostAcc.id),
              debit_amount: prodResidual < 0 ? Math.abs(prodResidual) : 0,
              credit_amount: prodResidual > 0 ? prodResidual : 0,
              description: `${period.period_name}结转生产成本差异`,
            });
            netAbsorptionToInventoryAndCogs = Precision.round2(
              netAbsorptionToInventoryAndCogs + prodResidual
            );
          }
        }

        // 3c. 按当期已销比例 (soldRatio) 与期末留存比例 (1 - soldRatio) 分摊入 6401 主营业务成本 与 1405 库存商品
        if (fgAcc && cogsAcc && Math.abs(netAbsorptionToInventoryAndCogs) >= 0.01) {
          const toCogs = Precision.round2(netAbsorptionToInventoryAndCogs * soldRatio);
          const toFg = Precision.round2(netAbsorptionToInventoryAndCogs - toCogs);
          if (Math.abs(toFg) >= 0.01) {
            voucherLines.push({
              account_id: Number(fgAcc.id),
              debit_amount: toFg > 0 ? toFg : 0,
              credit_amount: toFg < 0 ? Math.abs(toFg) : 0,
              description: `${period.period_name}完工产成品分摊制造费用及成本差异`,
            });
          }
          if (Math.abs(toCogs) >= 0.01) {
            voucherLines.push({
              account_id: Number(cogsAcc.id),
              debit_amount: toCogs > 0 ? toCogs : 0,
              credit_amount: toCogs < 0 ? Math.abs(toCogs) : 0,
              description: `${period.period_name}当期已销产品分摊制造费用及成本差异`,
            });
          }

          if (voucherLines.length >= 2) {
            voucherEntryId = await financeModel.createEntry(
              {
                voucher_word: '转',
                entry_date: entryDate,
                posting_date: entryDate,
                period_id: periodId,
                document_type: '成本结转',
                document_number: docNo,
                transaction_type: 'COST_VARIANCE_ALLOCATION',
                description: `${period.period_name} 制造费用结平及产品成本差异分摊`,
                created_by: 1,
                status: 'posted',
                is_posted: 1,
              },
              voucherLines,
              connection
            );
          }
        }

        await connection
          .execute(
            `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
             VALUES ('finance', 'cost_variance_allocation', 'system', ?, NOW())`,
            [
              JSON.stringify({
                periodId,
                periodName: period.period_name,
                voucherEntryId,
                soldRatio,
                overheadPoolResidual: totalOverheadPoolResidual,
                totalVariance: totalVarianceAmount,
              }),
            ]
          )
          .catch(() => {});
      } catch (glErr) {
        logger.warn('[Variance] 生成成本差异结转凭证跳过或回退:', glErr.message);
      }

      await connection.commit();

      logger.info(
        `[Variance] 期间 ${periodId} 差异分摊完成: 产品数=${allocationDetails.length}, 总差异=${totalVarianceAmount}, 制造费用结平=${totalOverheadPoolResidual}, 凭证=${voucherEntryId || '无'}`
      );

      return {
        periodId,
        voucherEntryId,
        soldRatio,
        overheadPoolResidual: totalOverheadPoolResidual,
        productCount: allocationDetails.length,
        totalQuantity,
        summary: {
          materialVariance: totalMaterialVariance,
          laborVariance: totalLaborVariance,
          overheadVariance: totalOverheadVariance,
          totalVariance: totalVarianceAmount,
        },
        details: allocationDetails,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('[Variance] 成本差异分摊失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },
};
