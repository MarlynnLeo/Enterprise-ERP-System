const db = require('../../../config/db');
const pool = db.pool;
const { logger } = require('../../../utils/logger');
const { resolveActorUserId } = require('../../../utils/userUtils');
const { attendanceRuleValue } = require('./attendanceRuleInput');

class SalaryService {
  static async assertReusableSalaryVoucher(connection, salary, entry, gross) {
    const hasSalaryIdentity =
      entry.transaction_type === 'salary' && Number(entry.transaction_id) === Number(salary.id);
    // 历史计提未写来源ID/员工维度，只允许工资记录已经明确绑定的旧凭证。
    const isLinkedLegacyVoucher =
      Number(salary.gl_entry_id) === Number(entry.id) &&
      !entry.transaction_id &&
      (!entry.transaction_type || entry.transaction_type === 'adjustment');
    if (
      entry.document_type !== 'adjustment' ||
      entry.document_number !== `SAL-${salary.id}` ||
      (!hasSalaryIdentity && !isLinkedLegacyVoucher)
    ) {
      throw new Error('工资凭证来源不匹配，不能按单据号复用其他业务凭证');
    }
    if (
      Number(entry.is_posted) !== 1 ||
      Number(entry.is_reversed) === 1 ||
      entry.status === 'reversed'
    ) {
      throw new Error('工资关联凭证必须已过账且未冲销');
    }
    const [items] = await connection.execute(
      'SELECT account_id, debit_amount, credit_amount, employee_id FROM gl_entry_items WHERE entry_id = ? FOR UPDATE',
      [entry.id]
    );
    let debit = 0;
    let credit = 0;
    if (items.length < 2) throw new Error('工资凭证明细不完整');
    for (const item of items) {
      const debitAmount = Number(item.debit_amount || 0);
      const creditAmount = Number(item.credit_amount || 0);
      if (
        !Number.isFinite(debitAmount) ||
        !Number.isFinite(creditAmount) ||
        debitAmount < 0 ||
        creditAmount < 0 ||
        (debitAmount > 0 && creditAmount > 0)
      ) {
        throw new Error('工资凭证明细金额无效');
      }
      if (
        (item.employee_id != null && Number(item.employee_id) !== Number(salary.employee_id)) ||
        (hasSalaryIdentity && Number(item.employee_id) !== Number(salary.employee_id))
      ) {
        throw new Error('工资凭证员工与工资单不一致');
      }
      debit += Math.round(debitAmount * 100);
      credit += Math.round(creditAmount * 100);
    }
    if (debit !== Math.round(gross * 100) || credit !== Math.round(gross * 100)) {
      throw new Error('工资凭证金额与应发工资不一致');
    }
  }

  /**
   * 薪酬核算引擎 (Salary Calculation Engine)
   * 基于 hr_attendance_rules 表动态加载规则，不硬编码业务参数。
   *
   * @param {string} period 'YYYY-MM'
   */
  static async calculatePeriodSalary(period, calculatedBy = null) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // 0. 加载考勤规则配置
      const [rulesRows] = await connection.query(
        'SELECT rule_key, rule_value FROM hr_attendance_rules'
      );
      const ruleMap = {};
      for (const r of rulesRows) {
        ruleMap[r.rule_key] = attendanceRuleValue(r.rule_value, { ruleKey: r.rule_key });
      }

      // 从规则表读取关键参数（提供默认值兜底）
      const fullAttBonus = ruleMap.full_attendance_bonus?.amount ?? 100;
      const lateMaxCount = ruleMap.late_max_count?.count ?? 3;
      const lateTiers = [
        {
          min: ruleMap.late_fine_tier1?.min_minutes ?? 1,
          max: ruleMap.late_fine_tier1?.max_minutes ?? 15,
          fine: ruleMap.late_fine_tier1?.fine ?? 10,
        },
        {
          min: ruleMap.late_fine_tier2?.min_minutes ?? 15,
          max: ruleMap.late_fine_tier2?.max_minutes ?? 30,
          fine: ruleMap.late_fine_tier2?.fine ?? 20,
        },
        {
          min: ruleMap.late_fine_tier3?.min_minutes ?? 30,
          max: ruleMap.late_fine_tier3?.max_minutes ?? 120,
          fine: ruleMap.late_fine_tier3?.fine ?? 30,
        },
      ];
      const cancelOnLate = ruleMap.late_cancel_allowance?.cancel ?? true;
      logger.info(
        `[薪酬] 加载规则: 满勤奖=${fullAttBonus}元, 迟到上限=${lateMaxCount}次, 迟到每次罚款=${lateTiers.map((t) => t.fine).join('/')}`
      );

      // 1. 获取当月所有有效的考勤记录和对应的员工基数
      const [attendances] = await connection.query(
        `
        SELECT a.*, e.base_salary, e.split_base_salary, e.insurance_type, e.employment_status,
               e.position_allowance, e.housing_allowance, e.meal_allowance, e.overtime_rate
        FROM hr_attendance a
        JOIN hr_employees e ON a.employee_id = e.id
        WHERE a.period = ? AND e.employment_status = 'active'
      `,
        [period]
      );

      if (attendances.length === 0) {
        throw new Error('未找到该月相关的考勤基础数据，请先录入/确认考勤表。');
      }

      // 2. 清理当月未审批的旧账单（防止重复累加，幂等性）
      // [修复 B3] 删除所有非 approved 的记录，而非只删 draft
      await connection.query(
        `
        DELETE FROM hr_salary_records
        WHERE period = ? AND status != 'approved'
      `,
        [period]
      );

      // 获取已确认的员工ID列表（跳过已 approved 的工资单）
      const [approvedRows] = await connection.query(
        'SELECT employee_id FROM hr_salary_records WHERE period = ? AND status = ?',
        [period, 'approved']
      );
      const approvedEmpIds = new Set(approvedRows.map((r) => r.employee_id));

      // 3. 执行单条核算（跳过已确认的工资单）
      const salaryRecords = [];
      for (const att of attendances) {
        // 已审批的员工跳过，不重复生成
        if (approvedEmpIds.has(att.employee_id)) continue;

        // --- A. 基本常数转换 ---
        const base = parseFloat(att.base_salary || 0);
        const daysInMonth = parseFloat(att.days_in_month || 21.75);
        const dailyWage = daysInMonth > 0 ? base / daysInMonth : 0;
        const hourlyWage = parseFloat(att.overtime_rate ?? 20.0);

        // --- B. 请假扣款（仅扣请假天数，不扣公休天数） ---
        // [修复 L2+L3] vacation_days 是公休天数（周末/法定假日），不应扣工资
        const leaveDays = parseFloat(att.leave_days || 0);
        const leaveDeduction = -(leaveDays * dailyWage);

        // --- C. 迟到罚款计算（联动 hr_attendance_rules 三档规则） ---
        // [修复 L4] 从考勤表读取迟到次数，按规则梯度扣款
        const lateCount = parseInt(att.late_count) || 0;
        const missingCount = parseInt(att.missing_punch_count) || 0;
        const absentFromPosition = Number(att.absent_from_position ?? 0);
        // 注意：目前 Excel 只导入了「迟到次数」，无具体分钟数，暂按最低档罚款计算
        // 后续如有分钟级数据可按梯度细化
        const lateFine = lateCount > 0 ? -(lateCount * (lateTiers[0]?.fine ?? 10)) : 0;

        // --- D. 加项 ---
        const overtimePay = parseFloat(att.overtime_hours || 0) * hourlyWage;
        const positionAllowance = parseFloat(att.position_allowance ?? 150.0);
        const housingAllowance = parseFloat(att.housing_allowance ?? 78.57);
        const mealAllowance = parseFloat(att.meal_allowance ?? 102.14);
        const personalPerf = 0;
        const teamPerf = 0;

        // --- E. 满勤判断 ---
        // 以实际迟到、缺卡、请假及不在职天数判断，避免导入标记覆盖异常。
        let fullAttendance = 0;
        if (lateCount === 0 && missingCount === 0 && leaveDays === 0 && absentFromPosition === 0) {
          // 完全无异常：发满勤奖
          fullAttendance = fullAttBonus;
        } else if (
          lateCount > 0 &&
          lateCount <= lateMaxCount &&
          missingCount === 0 &&
          leaveDays === 0 &&
          absentFromPosition === 0
        ) {
          // 迟到在允许次数内：根据 cancelOnLate 规则决定是否发满勤
          fullAttendance = cancelOnLate ? 0 : fullAttBonus;
        }
        // 迟到超过上限 或 有缺卡：不发满勤 (fullAttendance 保持 0)

        // --- F. 汇总（四舍五入到分，防止浮点误差） ---
        const round2 = (v) => Math.round(v * 100) / 100;
        const grossSalary = round2(
          base +
            overtimePay +
            positionAllowance +
            housingAllowance +
            mealAllowance +
            fullAttendance +
            personalPerf +
            teamPerf +
            leaveDeduction +
            lateFine
        );

        // 五险一金：优先规则表 / 环境变量，避免写死
        const pensionRate = parseFloat(
          ruleMap.pension_personal_rate?.rate ?? process.env.HR_PENSION_RATE ?? 0.105
        );
        const housingRate = parseFloat(
          ruleMap.housing_fund_personal_rate?.rate ?? process.env.HR_HOUSING_FUND_RATE ?? 0.05
        );
        let pension = 0;
        let housingFund = 0;
        if (att.insurance_type === '有社有公') {
          pension = round2(-(base * pensionRate));
          housingFund = round2(-(base * housingRate));
        } else if (att.insurance_type === '有社无公') {
          pension = round2(-(base * pensionRate));
        }

        const netSalary = round2(grossSalary + pension + housingFund);

        // --- G. 拆分明细 ---
        const splitBase = parseFloat(att.split_base_salary ?? base / 2);
        const splitBonus = round2(
          grossSalary - splitBase - overtimePay - mealAllowance - housingAllowance
        );
        const splitDetails = JSON.stringify({
          '基本工资.1': splitBase.toFixed(2),
          加班费: overtimePay.toFixed(2),
          餐补: mealAllowance.toFixed(2),
          '交通补/房补': housingAllowance.toFixed(2),
          迟到罚款: lateFine.toFixed(2),
          奖金: splitBonus.toFixed(2),
          满勤奖: fullAttendance.toFixed(2),
          '应发工资.1': grossSalary.toFixed(2),
          代扣社保费: pension.toFixed(2),
          代扣住房公积金: housingFund.toFixed(2),
          '实发工资.1': netSalary.toFixed(2),
        });

        salaryRecords.push([
          att.employee_id,
          period,
          att.id,
          base,
          round2(dailyWage),
          hourlyWage,
          round2(overtimePay),
          positionAllowance,
          personalPerf,
          teamPerf,
          housingAllowance,
          0,
          mealAllowance,
          fullAttendance,
          0,
          round2(leaveDeduction + lateFine),
          pension,
          housingFund,
          0,
          0,
          grossSalary,
          netSalary,
          splitDetails,
          'draft',
        ]);
      }

      // 4. 批量保存到DB
      if (salaryRecords.length > 0) {
        const query = `
          INSERT INTO hr_salary_records (
            employee_id, period, attendance_id, base_salary, daily_wage, hourly_wage,
            overtime_pay, position_allowance, personal_performance, team_performance,
            housing_allowance, transport_allowance, meal_allowance, full_attendance_bonus,
            other_bonus, leave_deduction, pension, housing_fund, tax, other_deductions,
            gross_salary, net_salary, split_details, status
          ) VALUES ?
        `;
        await connection.query(query, [salaryRecords]);
      }

      if (calculatedBy) {
        await connection.query(
          `UPDATE hr_salary_records
              SET calculated_by = ?, calculated_at = NOW()
            WHERE period = ? AND status = 'draft' AND calculated_by IS NULL`,
          [calculatedBy, period]
        );
      }

      await connection.commit();
      return salaryRecords.length;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 确认工资单并生成计提凭证：
   * 借：管理费用(ADMIN_EXPENSE)  贷：应付职工薪酬(EMPLOYEE_PAYABLE)
   * 幂等：同一 salary 记录 document_number=SAL-{id} 已存在则跳过
   */
  static async confirmAndPostSalary(salaryId, userId = null, externalConnection = null) {
    const ownsTransaction = !externalConnection;
    const connection = externalConnection || (await pool.getConnection());
    try {
      if (ownsTransaction) await connection.beginTransaction();

      const [rows] = await connection.execute(
        `SELECT s.*, e.name AS employee_name, e.employee_no, e.department_id AS employee_department_id
         FROM hr_salary_records s
         LEFT JOIN hr_employees e ON e.id = s.employee_id
         WHERE s.id = ?
         FOR UPDATE`,
        [salaryId]
      );
      if (rows.length === 0) {
        throw new Error('工资单不存在');
      }
      const salary = rows[0];
      const approverId = await resolveActorUserId(connection, userId);
      if (salary.calculated_by && Number(salary.calculated_by) === Number(approverId)) {
        throw new Error('工资核算人与财务确认人必须分离');
      }
      const gross = Number(salary.gross_salary);
      if (!Number.isFinite(gross) || gross <= 0) {
        throw new Error('应发工资为0，不能生成计提凭证');
      }

      const FinanceIntegrationService = require('../../external/FinanceIntegrationService');
      const financeModel = require('../../../models/finance');
      const { currentDateString } = require('../../../utils/dateUtils');

      const docNumber = `SAL-${salary.id}`;
      const [existing] = await connection.execute(
        `SELECT id, entry_number, document_type, document_number, transaction_type, transaction_id,
                is_posted, is_reversed, status FROM gl_entries
         WHERE ${salary.gl_entry_id ? 'id = ?' : 'document_number = ? AND COALESCE(is_reversed, 0) = 0'}
         FOR UPDATE`,
        [salary.gl_entry_id || docNumber]
      );
      if (existing.length > 1) throw new Error('同一工资单存在多个凭证，请先核对');
      if (existing.length > 0) {
        await this.assertReusableSalaryVoucher(connection, salary, existing[0], gross);
        await connection.execute(
          `UPDATE hr_salary_records SET status = 'approved', gl_entry_id = ?,
             approved_by = COALESCE(approved_by, ?), approved_at = COALESCE(approved_at, NOW()) WHERE id = ?`,
          [existing[0].id, approverId, salaryId]
        );
        if (ownsTransaction) await connection.commit();
        return {
          salaryId: Number(salaryId),
          skipped: true,
          entryId: existing[0].id,
          entryNumber: existing[0].entry_number,
          message: '凭证已存在',
        };
      }
      if (salary.gl_entry_id || salary.status === 'approved') {
        throw new Error('已确认工资缺少有效关联凭证，请先核对修复');
      }
      const accountIds = await FinanceIntegrationService.resolveAccountIds([
        'ADMIN_EXPENSE',
        'EMPLOYEE_PAYABLE',
      ]);

      const entryDate =
        salary.period && /^\d{4}-\d{2}$/.test(salary.period)
          ? `${salary.period}-28`
          : currentDateString();

      const GLService = require('../../finance/GLService');
      let resolvedPeriodId = null;
      try {
        resolvedPeriodId = await GLService.getPeriodIdByDate(entryDate);
      } catch {
        resolvedPeriodId = null;
      }

      const entryData = {
        period_id: resolvedPeriodId,
        entry_date: entryDate,
        posting_date: entryDate,
        document_type: 'adjustment',
        document_number: docNumber,
        transaction_type: 'salary',
        transaction_id: salary.id,
        description: `工资计提 ${salary.period || ''} ${salary.employee_name || salary.employee_id}`,
        created_by: approverId,
        is_posted: 1,
        status: 'posted',
      };
      const entryItems = [
        {
          account_id: accountIds.ADMIN_EXPENSE,
          debit_amount: gross,
          credit_amount: 0,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `工资费用-${salary.employee_name || salary.employee_id}`,
        },
        {
          account_id: accountIds.EMPLOYEE_PAYABLE,
          debit_amount: 0,
          credit_amount: gross,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `应付职工薪酬-${salary.employee_name || salary.employee_id}`,
        },
      ];

      const entryId = await financeModel.createEntry(entryData, entryItems, connection);

      await connection.execute(
        `UPDATE hr_salary_records
         SET status = 'approved', gl_entry_id = ?, approved_by = ?, approved_at = NOW(), updated_at = NOW()
         WHERE id = ?`,
        [entryId, approverId, salaryId]
      );

      if (ownsTransaction) await connection.commit();
      if (ownsTransaction)
        logger.info(`[薪酬] 工资单 ${salaryId} 已确认并生成凭证 entryId=${entryId}`);
      return { salaryId: Number(salaryId), entryId, documentNumber: docNumber, amount: gross };
    } catch (error) {
      if (ownsTransaction) await connection.rollback();
      throw error;
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  static async batchConfirmAndPost(period, userId = null) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [drafts] = await connection.execute(
        "SELECT id FROM hr_salary_records WHERE period = ? AND status = 'draft' ORDER BY id FOR UPDATE",
        [period]
      );
      const results = [];
      for (const row of drafts) {
        results.push(await this.confirmAndPostSalary(row.id, userId, connection));
      }
      await connection.commit();
      logger.info('[薪酬] 批量确认已提交', {
        period,
        count: results.length,
        salaryIds: drafts.map((row) => row.id),
      });
      return { count: results.length, results };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = SalaryService;
