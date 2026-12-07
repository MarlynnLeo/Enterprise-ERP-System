const db = require('../../../config/db');
const pool = db.pool;
const { logger } = require('../../../utils/logger');
const { resolveActorUserId } = require('../../../utils/userUtils');
const { attendanceRuleValue } = require('./attendanceRuleInput');
const { getMonthRange } = require('../../../utils/dateOnly');

class SalaryService {
  static resolveSalaryDebitAccountMapping(salary = {}) {
    const deptCode = String(salary.dept_code || '').trim();
    const parentDeptCode = String(salary.parent_dept_code || '').trim();
    const deptName = String(salary.dept_name || '').trim();
    const parentDeptName = String(salary.parent_dept_name || '').trim();
    const combinedName = `${deptName} ${parentDeptName}`;

    const isProductionDept =
      deptCode === '10005' ||
      parentDeptCode === '10005' ||
      deptCode.startsWith('10005') ||
      parentDeptCode.startsWith('10005') ||
      /生产|车间|制造/.test(combinedName);

    if (isProductionDept) {
      if (/制造费用|车间管理|生产管理|设备|质检|品管|工艺/.test(deptName)) {
        return { key: 'MANUFACTURING_EXPENSE', label: '制造费用', isProductionDirect: false };
      }
      return { key: 'PRODUCTION_COST', label: '生产成本', isProductionDirect: true };
    }

    if (/销售|贸易|营销|业务|外贸|市场/.test(combinedName)) {
      return { key: 'SALES_EXPENSE', label: '销售费用', isProductionDirect: false };
    }

    return { key: 'ADMIN_EXPENSE', label: '管理费用', isProductionDirect: false };
  }

  static async resolveProductionLaborOffset(connection, salary, gross, employeePayableAccountId) {
    if (!salary?.period || !/^\d{4}-\d{2}$/.test(String(salary.period))) {
      return { offsetAmount: 0, netAmount: gross, poolEntryId: null, poolEntryNumber: null };
    }

    const [laborRows] = await connection.execute(
      `SELECT COALESCE(SUM(gei.credit_amount), 0) AS accrued_labor,
              MAX(ge.id) AS latest_entry_id,
              MAX(ge.entry_number) AS latest_entry_number
       FROM gl_entries ge
       INNER JOIN gl_entry_items gei ON gei.entry_id = ge.id
       WHERE ge.transaction_type = 'PRODUCTION_LABOR'
         AND COALESCE(ge.is_reversed, 0) = 0
         AND DATE_FORMAT(ge.entry_date, '%Y-%m') = ?
         AND gei.account_id = ?`,
      [salary.period, employeePayableAccountId]
    );
    const accruedLabor = Number(laborRows?.[0]?.accrued_labor || 0);
    if (!Number.isFinite(accruedLabor) || accruedLabor <= 0) {
      return { offsetAmount: 0, netAmount: gross, poolEntryId: null, poolEntryNumber: null };
    }

    const [consumedRows] = await connection.execute(
      `SELECT COALESCE(SUM(s2.gross_salary), 0) AS approved_prod_gross,
              COALESCE(SUM(CASE
                WHEN ge.transaction_type = 'salary' AND COALESCE(ge.is_reversed, 0) = 0
                THEN COALESCE(sal_credit.credit_total, 0)
                ELSE 0
              END), 0) AS posted_salary_credit
       FROM hr_salary_records s2
       LEFT JOIN hr_employees e2 ON e2.id = s2.employee_id
       LEFT JOIN departments d2 ON d2.id = e2.department_id
       LEFT JOIN departments pd2 ON pd2.id = d2.parent_id
       LEFT JOIN gl_entries ge ON ge.id = s2.gl_entry_id
       LEFT JOIN (
         SELECT entry_id, SUM(credit_amount) AS credit_total
         FROM gl_entry_items
         WHERE account_id = ?
         GROUP BY entry_id
       ) sal_credit ON sal_credit.entry_id = ge.id
       WHERE s2.period = ?
         AND s2.status IN ('approved', 'paid')
         AND s2.id <> ?
         AND (
           d2.code = '10005'
           OR pd2.code = '10005'
           OR d2.code LIKE '10005%'
           OR pd2.code LIKE '10005%'
           OR CONCAT(COALESCE(d2.name, ''), ' ', COALESCE(pd2.name, '')) REGEXP '生产|车间|制造'
         )
         AND COALESCE(d2.name, '') NOT REGEXP '制造费用|车间管理|生产管理|设备|质检|品管|工艺'`,
      [employeePayableAccountId, salary.period, salary.id]
    );

    const approvedProdGross = Number(consumedRows?.[0]?.approved_prod_gross || 0);
    const postedSalaryCredit = Number(consumedRows?.[0]?.posted_salary_credit || 0);
    const alreadyOffset = Math.max(
      0,
      Math.round((approvedProdGross - postedSalaryCredit) * 100) / 100
    );
    const remainingPool = Math.max(0, Math.round((accruedLabor - alreadyOffset) * 100) / 100);
    const offsetAmount = Math.min(gross, remainingPool);
    const netAmount = Math.max(0, Math.round((gross - offsetAmount) * 100) / 100);

    return {
      offsetAmount,
      netAmount,
      poolEntryId: laborRows?.[0]?.latest_entry_id || null,
      poolEntryNumber: laborRows?.[0]?.latest_entry_number || null,
    };
  }

  static async assertReusableSalaryVoucher(connection, salary, entry, gross) {
    // 若该生产工资单已全额冲抵当期生产完工预提人工凭证，允许重入幂等跳过
    if (
      Number(salary.gl_entry_id) === Number(entry.id) &&
      entry.transaction_type === 'PRODUCTION_LABOR' &&
      Number(entry.is_posted) === 1 &&
      Number(entry.is_reversed) !== 1 &&
      entry.status !== 'reversed'
    ) {
      return;
    }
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
      'SELECT account_id, debit_amount, credit_amount, employee_id, description FROM gl_entry_items WHERE entry_id = ? FOR UPDATE',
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
    const hasLaborOffsetNote = items.some((item) =>
      String(item.description || '').includes('已冲抵工单预提人工')
    );
    if (debit !== credit || debit <= 0) {
      throw new Error('工资凭证借贷不平衡');
    }
    if (!hasLaborOffsetNote && debit !== Math.round(gross * 100)) {
      throw new Error('工资凭证金额与应发工资不一致');
    }
    if (hasLaborOffsetNote && debit > Math.round(gross * 100)) {
      throw new Error('工资补差凭证金额超过应发工资');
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

      // 0a. 校验所属会计期间是否已结账或已锁定
      try {
        const [closedPeriods] = await connection.query(
          `SELECT period_name, is_closed, is_locked
           FROM gl_periods
           WHERE period_name = ?
             AND (COALESCE(is_closed, 0) = 1 OR COALESCE(is_locked, 0) = 1)
           LIMIT 1`,
          [period]
        );
        if (Array.isArray(closedPeriods) && closedPeriods.length > 0) {
          const err = new Error(`会计期间 ${period} 已结账或已锁定，不能重新核算工资`);
          err.statusCode = 400;
          throw err;
        }
      } catch (periodErr) {
        if (periodErr.statusCode === 400) throw periodErr;
      }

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

      // 1. 获取当月所有有效的考勤记录和对应的员工基数（含正式与试用期员工）
      const [attendances] = await connection.query(
        `
        SELECT a.*, e.base_salary, e.split_base_salary, e.insurance_type, e.employment_status,
               e.position_allowance, e.housing_allowance, e.meal_allowance, e.overtime_rate
        FROM hr_attendance a
        JOIN hr_employees e ON a.employee_id = e.id
        WHERE a.period = ? AND e.employment_status IN ('active', 'probation')
      `,
        [period]
      );

      if (attendances.length === 0) {
        throw new Error('未找到该月相关的考勤基础数据，请先录入/确认考勤表。');
      }

      // 2. 清理当月未审批/未发放的旧账单（防止重复累加，幂等性，严禁删除已确认 approved 或已发放 paid 工资单）
      await connection.query(
        `
        DELETE FROM hr_salary_records
        WHERE period = ? AND status NOT IN ('approved', 'paid')
      `,
        [period]
      );

      // 获取已确认或已发放的员工ID列表（跳过已 approved / paid 的工资单）
      const [approvedRows] = await connection.query(
        "SELECT employee_id FROM hr_salary_records WHERE period = ? AND status IN ('approved', 'paid')",
        [period]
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

        // 五险一金（个人+单位）与累计预扣个税：优先规则表 / 环境变量，避免写死
        const pensionRate = parseFloat(
          ruleMap.pension_personal_rate?.rate ?? process.env.HR_PENSION_RATE ?? 0.105
        );
        const housingRate = parseFloat(
          ruleMap.housing_fund_personal_rate?.rate ?? process.env.HR_HOUSING_FUND_RATE ?? 0.05
        );
        const employerSocialRate = parseFloat(
          ruleMap.pension_employer_rate?.rate ?? process.env.HR_EMPLOYER_SOCIAL_RATE ?? 0.24
        );
        const employerHousingRate = parseFloat(
          ruleMap.housing_fund_employer_rate?.rate ?? process.env.HR_EMPLOYER_HOUSING_RATE ?? 0.05
        );
        const taxThreshold = parseFloat(
          ruleMap.individual_income_tax_threshold?.amount ?? process.env.HR_IIT_THRESHOLD ?? 5000
        );
        let pension = 0;
        let housingFund = 0;
        let employerSocial = 0;
        let employerHousingFund = 0;
        if (att.insurance_type === '有社有公') {
          pension = round2(-(base * pensionRate));
          housingFund = round2(-(base * housingRate));
          employerSocial = round2(base * employerSocialRate);
          employerHousingFund = round2(base * employerHousingRate);
        } else if (att.insurance_type === '有社无公') {
          pension = round2(-(base * pensionRate));
          employerSocial = round2(base * employerSocialRate);
        }

        // 中国个人所得税月度七级超额累进预扣率（起征点默认 5000 元）
        const taxableIncome = Math.max(0, round2(grossSalary + pension + housingFund - taxThreshold));
        let personalTax = 0;
        if (taxableIncome > 0) {
          let rawTax = 0;
          if (taxableIncome <= 3000) rawTax = taxableIncome * 0.03;
          else if (taxableIncome <= 12000) rawTax = taxableIncome * 0.1 - 210;
          else if (taxableIncome <= 25000) rawTax = taxableIncome * 0.2 - 1410;
          else if (taxableIncome <= 35000) rawTax = taxableIncome * 0.25 - 2660;
          else if (taxableIncome <= 55000) rawTax = taxableIncome * 0.3 - 4410;
          else if (taxableIncome <= 80000) rawTax = taxableIncome * 0.35 - 7160;
          else rawTax = taxableIncome * 0.45 - 15160;
          personalTax = round2(-Math.max(0, rawTax));
        }

        const netSalary = round2(grossSalary + pension + housingFund + personalTax);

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
          代扣个人所得税: personalTax.toFixed(2),
          单位承担社保费: employerSocial.toFixed(2),
          单位承担住房公积金: employerHousingFund.toFixed(2),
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
          personalTax,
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
        `SELECT s.*, e.name AS employee_name, e.employee_no, e.department_id AS employee_department_id,
                d.code AS dept_code, d.name AS dept_name,
                pd.code AS parent_dept_code, pd.name AS parent_dept_name
         FROM hr_salary_records s
         LEFT JOIN hr_employees e ON e.id = s.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN departments pd ON pd.id = d.parent_id
         WHERE s.id = ?
         FOR UPDATE`,
        [salaryId]
      );
      if (rows.length === 0) {
        throw new Error('工资单不存在');
      }
      const salary = rows[0];
      const approverId = await resolveActorUserId(connection, userId);
      if (!salary.calculated_by || !approverId) {
        throw new Error('工资单缺少核算人或确认人记录，无法执行职责分离校验，请重新核算后再确认');
      }
      if (Number(salary.calculated_by) === Number(approverId)) {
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

      const debitMapping = this.resolveSalaryDebitAccountMapping(salary);
      const requiredKeys =
        debitMapping.key === 'ADMIN_EXPENSE'
          ? ['ADMIN_EXPENSE', 'EMPLOYEE_PAYABLE']
          : [debitMapping.key, 'ADMIN_EXPENSE', 'EMPLOYEE_PAYABLE'];
      const accountIds = await FinanceIntegrationService.resolveAccountIds(requiredKeys);
      const debitAccountId = accountIds[debitMapping.key] || accountIds.ADMIN_EXPENSE;

      let postingAmount = gross;
      let laborOffsetInfo = { offsetAmount: 0, poolEntryId: null, poolEntryNumber: null };
      if (debitMapping.isProductionDirect && accountIds.EMPLOYEE_PAYABLE) {
        laborOffsetInfo = await this.resolveProductionLaborOffset(
          connection,
          salary,
          gross,
          accountIds.EMPLOYEE_PAYABLE
        );
        postingAmount = laborOffsetInfo.netAmount;

        if (postingAmount <= 0 && laborOffsetInfo.poolEntryId) {
          await connection.execute(
            `UPDATE hr_salary_records
             SET status = 'approved', gl_entry_id = ?, approved_by = ?, approved_at = NOW(), updated_at = NOW()
             WHERE id = ?`,
            [laborOffsetInfo.poolEntryId, approverId, salaryId]
          );
          if (ownsTransaction) await connection.commit();
          if (ownsTransaction) {
            logger.info(
              `[薪酬] 生产工资单 ${salaryId} 全额冲抵当期工单预提人工 ${laborOffsetInfo.offsetAmount}，关联凭证 entryId=${laborOffsetInfo.poolEntryId}`
            );
          }
          return {
            salaryId: Number(salaryId),
            skipped: true,
            offsetAmount: laborOffsetInfo.offsetAmount,
            amount: 0,
            entryId: laborOffsetInfo.poolEntryId,
            entryNumber: laborOffsetInfo.poolEntryNumber,
            message: '已冲抵当期生产完工预提人工，避免重复贷记应付职工薪酬',
          };
        }
      }

      const entryDate =
        salary.period && /^\d{4}-\d{2}$/.test(salary.period)
          ? getMonthRange(salary.period).end
          : currentDateString();

      const GLService = require('../../finance/GLService');
      let resolvedPeriodId = null;
      try {
        resolvedPeriodId = await GLService.getPeriodIdByDate(entryDate);
      } catch (periodError) {
        if (/(已结账|已关闭|已锁定|年度结转|closed|locked)/i.test(periodError?.message || '')) {
          throw periodError;
        }
        resolvedPeriodId = null;
      }

      let parsedSplit = {};
      if (salary.split_details) {
        try {
          parsedSplit =
            typeof salary.split_details === 'string'
              ? JSON.parse(salary.split_details)
              : salary.split_details || {};
        } catch {
          parsedSplit = {};
        }
      }
      const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
      const employerSocial = round2(
        Math.max(0, Number(salary.employer_social_insurance ?? parsedSplit['单位承担社保费'] ?? 0))
      );
      const employerHousing = round2(
        Math.max(0, Number(salary.employer_housing_fund ?? parsedSplit['单位承担住房公积金'] ?? 0))
      );
      const totalEmployerBenefit = round2(employerSocial + employerHousing);

      let extraBenefitAccounts = {};
      if (totalEmployerBenefit > 0) {
        try {
          extraBenefitAccounts = await FinanceIntegrationService.resolveAccountIds([
            ...(employerSocial > 0 ? ['SOCIAL_INSURANCE_PAYABLE'] : []),
            ...(employerHousing > 0 ? ['HOUSING_FUND_PAYABLE'] : []),
          ]);
        } catch {
          extraBenefitAccounts = {};
        }
      }

      const offsetSuffix =
        laborOffsetInfo.offsetAmount > 0
          ? `（已冲抵工单预提人工 ${laborOffsetInfo.offsetAmount.toFixed(2)}）`
          : '';
      const totalDebitCost = round2(postingAmount + totalEmployerBenefit);
      const entryData = {
        period_id: resolvedPeriodId,
        entry_date: entryDate,
        posting_date: entryDate,
        document_type: 'adjustment',
        document_number: docNumber,
        transaction_type: 'salary',
        transaction_id: salary.id,
        description: `工资及五险一金计提(${debitMapping.label}) ${salary.period || ''} ${salary.employee_name || salary.employee_id}${offsetSuffix}`,
        created_by: approverId,
        is_posted: 1,
        status: 'posted',
      };
      const entryItems = [
        {
          account_id: debitAccountId,
          debit_amount: totalDebitCost,
          credit_amount: 0,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `${debitMapping.label}-${salary.employee_name || salary.employee_id}${offsetSuffix}`,
        },
        {
          account_id: accountIds.EMPLOYEE_PAYABLE,
          debit_amount: 0,
          credit_amount: postingAmount,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `应付职工薪酬(工资)-${salary.employee_name || salary.employee_id}${offsetSuffix}`,
        },
      ];
      if (employerSocial > 0) {
        entryItems.push({
          account_id: extraBenefitAccounts.SOCIAL_INSURANCE_PAYABLE || accountIds.EMPLOYEE_PAYABLE,
          debit_amount: 0,
          credit_amount: employerSocial,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `应付社会保险费(单位承担)-${salary.employee_name || salary.employee_id}`,
        });
      }
      if (employerHousing > 0) {
        entryItems.push({
          account_id: extraBenefitAccounts.HOUSING_FUND_PAYABLE || accountIds.EMPLOYEE_PAYABLE,
          debit_amount: 0,
          credit_amount: employerHousing,
          employee_id: salary.employee_id,
          employee_source: 'hr',
          department_id: salary.employee_department_id || null,
          description: `应付住房公积金(单位承担)-${salary.employee_name || salary.employee_id}`,
        });
      }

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
      return {
        salaryId: Number(salaryId),
        entryId,
        documentNumber: docNumber,
        amount: postingAmount,
        offsetAmount: laborOffsetInfo.offsetAmount || 0,
      };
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

  /**
   * 反确认工资单并红冲计提凭证（仅允许未发放 approved 状态且所在期间未结账）
   */
  static async unconfirmSalary(salaryId, userId = null, reason = '') {
    const connection = await pool.getConnection();
    const financeModel = require('../../../models/finance');
    const { currentDateString } = require('../../../utils/dateUtils');
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        'SELECT id, employee_id, period, status, gl_entry_id FROM hr_salary_records WHERE id = ? FOR UPDATE',
        [salaryId]
      );
      if (rows.length === 0) {
        throw new Error('工资单不存在');
      }
      const salary = rows[0];
      if (salary.status === 'paid') {
        throw new Error('已发放的工资单不能反确认');
      }
      if (salary.status !== 'approved') {
        throw new Error('仅已确认状态的工资单可以执行反确认');
      }

      const actorId = await resolveActorUserId(connection, userId);
      let reversalEntryId = null;
      if (salary.gl_entry_id) {
        const [entries] = await connection.execute(
          'SELECT id, entry_date, transaction_type, is_reversed FROM gl_entries WHERE id = ? FOR UPDATE',
          [salary.gl_entry_id]
        );
        const entry = entries[0];
        if (entry && entry.transaction_type !== 'PRODUCTION_LABOR' && Number(entry.is_reversed) !== 1) {
          const reversalDate =
            salary.period && /^\d{4}-\d{2}$/.test(salary.period)
              ? getMonthRange(salary.period).end
              : currentDateString();
          reversalEntryId = await financeModel.reverseEntry(
            entry.id,
            {
              entry_date: reversalDate,
              posting_date: reversalDate,
              description: `反确认冲销工资计提 ${salary.period || ''} #${salary.id}${reason ? ': ' + reason : ''}`,
              created_by: actorId,
            },
            connection
          );
        }
      }

      await connection.execute(
        `UPDATE hr_salary_records
            SET status = 'draft',
                gl_entry_id = NULL,
                approved_by = NULL,
                approved_at = NULL,
                updated_at = NOW()
          WHERE id = ? AND status = 'approved'`,
        [salaryId]
      );

      await connection.commit();
      return {
        salaryId: Number(salaryId),
        status: 'draft',
        reversalEntryId,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 发放已确认的工资单并生成付款凭证（闭环：借 2211 应付职工薪酬 / 贷 1002 银行存款）
   */
  static async paySalary(salaryId, options = {}, externalConnection = null) {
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
      if (salary.status === 'paid') {
        if (ownsTransaction) await connection.commit();
        return {
          salaryId: Number(salaryId),
          status: 'paid',
          skipped: true,
          paymentGlEntryId: salary.payment_gl_entry_id || null,
          message: '工资单已完成发放',
        };
      }
      if (salary.status !== 'approved') {
        throw new Error('仅已确认（approved）状态的工资单允许执行发放');
      }

      const payerId = await resolveActorUserId(connection, options.userId || null);
      if (!payerId) {
        throw new Error('缺少有效的薪资发放经办人');
      }

      const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
      const netPay = round2(Number(salary.net_salary));
      if (!Number.isFinite(netPay) || netPay <= 0) {
        throw new Error('实发工资必须大于0，不能生成薪资发放凭证');
      }
      const grossPay = round2(Math.max(netPay, Number(salary.gross_salary || netPay)));
      const personalSocialAndHf = round2(
        Math.abs(Number(salary.pension || 0)) + Math.abs(Number(salary.housing_fund || 0))
      );
      const personalTax = round2(Math.abs(Number(salary.tax || 0)));
      const residualDeduction = round2(
        Math.max(0, grossPay - netPay - personalSocialAndHf - personalTax)
      );
      const totalSocialAndOtherDeductions = round2(personalSocialAndHf + residualDeduction);

      let bankAccountRow = null;
      const bankAccountId =
        options.bankAccountId != null && options.bankAccountId !== ''
          ? Number(options.bankAccountId)
          : null;
      if (bankAccountId !== null) {
        if (!Number.isInteger(bankAccountId) || bankAccountId <= 0) {
          throw new Error('无效的银行账户ID');
        }
        const [bankRows] = await connection.execute(
          'SELECT id, account_number, account_name, bank_name, currency_code, current_balance, is_active, gl_account_id FROM bank_accounts WHERE id = ? LIMIT 1 FOR UPDATE',
          [bankAccountId]
        ).catch(async () =>
          connection.execute(
            'SELECT id, account_name, currency_code, current_balance, is_active FROM bank_accounts WHERE id = ? LIMIT 1 FOR UPDATE',
            [bankAccountId]
          )
        );
        if (!bankRows.length || Number(bankRows[0].is_active) === 0) {
          throw new Error('所选付款银行账户不存在或已停用');
        }
        bankAccountRow = bankRows[0];
        if (
          bankAccountRow.currency_code &&
          String(bankAccountRow.currency_code).toUpperCase() !== 'CNY'
        ) {
          throw new Error(`发薪银行账户 "${bankAccountRow.account_name}" 必须为人民币(CNY)账户`);
        }
        if (
          bankAccountRow.current_balance !== undefined &&
          bankAccountRow.current_balance !== null &&
          round2(bankAccountRow.current_balance) < netPay
        ) {
          throw new Error(`发薪银行账户 "${bankAccountRow.account_name}" 可用余额不足`);
        }
      }

      const FinanceIntegrationService = require('../../external/FinanceIntegrationService');
      const LeafAccountResolver = require('../../finance/LeafAccountResolver');
      const { accountingConfig } = require('../../../config/accountingConfig');
      const financeModel = require('../../../models/finance');
      const { currentDateString } = require('../../../utils/dateUtils');

      const docNumber = `SALPAY-${salary.id}`;
      const paymentDate =
        options.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(String(options.paymentDate).trim())
          ? String(options.paymentDate).trim()
          : currentDateString();
      const [existing] = await connection.execute(
        `SELECT id, entry_number FROM gl_entries
          WHERE document_number = ? AND COALESCE(is_reversed, 0) = 0
          LIMIT 1 FOR UPDATE`,
        [docNumber]
      );

      let paymentGlEntryId = existing[0]?.id || null;
      if (!paymentGlEntryId) {
        const neededKeys = [
          'EMPLOYEE_PAYABLE',
          'BANK_DEPOSIT',
          ...(totalSocialAndOtherDeductions > 0 ? ['EMPLOYEE_DEDUCTION_PAYABLE'] : []),
          ...(personalTax > 0 ? ['INDIVIDUAL_INCOME_TAX_PAYABLE'] : []),
        ];
        let accountIds;
        try {
          accountIds = await FinanceIntegrationService.resolveAccountIds(neededKeys);
        } catch {
          accountIds = await FinanceIntegrationService.resolveAccountIds([
            'EMPLOYEE_PAYABLE',
            'BANK_DEPOSIT',
          ]);
        }

        let bankGlAccountId = accountIds.BANK_DEPOSIT;
        if (bankAccountRow) {
          const resolvedBankGl = await LeafAccountResolver.resolveBankGlAccount(connection, {
            bankAccount: bankAccountRow,
            bankAccountId,
            currencyCode: 'CNY',
            accountingConfig,
          });
          if (resolvedBankGl?.id) bankGlAccountId = Number(resolvedBankGl.id);
        }

        const GLService = require('../../finance/GLService');
        let resolvedPeriodId = null;
        try {
          resolvedPeriodId = await GLService.getPeriodIdByDate(paymentDate);
        } catch (periodError) {
          if (/(已结账|已关闭|已锁定|年度结转|closed|locked)/i.test(periodError?.message || '')) {
            throw periodError;
          }
          resolvedPeriodId = null;
        }

        const remarkSuffix = options.remark ? `（${String(options.remark).trim()}）` : '';
        const entryData = {
          period_id: resolvedPeriodId,
          entry_date: paymentDate,
          posting_date: paymentDate,
          document_type: 'payment',
          document_number: docNumber,
          transaction_type: 'salary_payment',
          transaction_id: salary.id,
          description: `工资发放 ${salary.period || ''} ${salary.employee_name || salary.employee_id}${remarkSuffix}`,
          created_by: payerId,
          is_posted: 1,
          status: 'posted',
        };
        const entryItems = [
          {
            account_id: accountIds.EMPLOYEE_PAYABLE,
            debit_amount: grossPay,
            credit_amount: 0,
            employee_id: salary.employee_id,
            employee_source: 'hr',
            department_id: salary.employee_department_id || null,
            description: `冲销应付职工薪酬(应发)-${salary.employee_name || salary.employee_id}`,
          },
          {
            account_id: bankGlAccountId,
            debit_amount: 0,
            credit_amount: netPay,
            employee_id: salary.employee_id,
            employee_source: 'hr',
            department_id: salary.employee_department_id || null,
            description: `银行实发工资-${salary.employee_name || salary.employee_id}`,
          },
        ];

        if (totalSocialAndOtherDeductions > 0) {
          const deductionAccId =
            accountIds.EMPLOYEE_DEDUCTION_PAYABLE ||
            (await FinanceIntegrationService.getAccountIdByKey('OTHER_PAYABLES')) ||
            accountIds.EMPLOYEE_PAYABLE;
          entryItems.push({
            account_id: deductionAccId,
            debit_amount: 0,
            credit_amount: totalSocialAndOtherDeductions,
            employee_id: salary.employee_id,
            employee_source: 'hr',
            department_id: salary.employee_department_id || null,
            description: `结转个人代扣社保/公积金-${salary.employee_name || salary.employee_id}`,
          });
        }

        if (personalTax > 0) {
          const taxAccId =
            accountIds.INDIVIDUAL_INCOME_TAX_PAYABLE ||
            (await FinanceIntegrationService.getAccountIdByKey('TAX_PAYABLE')) ||
            accountIds.EMPLOYEE_PAYABLE;
          entryItems.push({
            account_id: taxAccId,
            debit_amount: 0,
            credit_amount: personalTax,
            employee_id: salary.employee_id,
            employee_source: 'hr',
            department_id: salary.employee_department_id || null,
            description: `代扣代缴个人所得税-${salary.employee_name || salary.employee_id}`,
          });
        }

        paymentGlEntryId = await financeModel.createEntry(entryData, entryItems, connection);
      }

      // 同步写入银行支出流水并重算银行账户余额（闭合银账对账断点）
      let bankTransactionId = null;
      if (bankAccountId !== null) {
        const [existingBankTx] = await connection.execute(
          'SELECT id FROM bank_transactions WHERE transaction_number = ? LIMIT 1 FOR UPDATE',
          [docNumber]
        );
        if (existingBankTx.length > 0) {
          bankTransactionId = existingBankTx[0].id;
        } else {
          const [bankTxRes] = await connection.execute(
            `INSERT INTO bank_transactions
               (transaction_number, bank_account_id, transaction_date, transaction_type,
                amount, reference_number, description, is_reconciled, related_party,
                category, payment_method, created_by, status, gl_entry_id)
             VALUES (?, ?, ?, '转出', ?, ?, ?, 0, ?, 'salary_expense', 'bank_transfer', ?, 'approved', ?)`,
            [
              docNumber,
              bankAccountId,
              paymentDate,
              netPay,
              docNumber,
              `工资代发 ${salary.period || ''} - ${salary.employee_name || salary.employee_id}`,
              salary.employee_name || String(salary.employee_id),
              payerId,
              paymentGlEntryId,
            ]
          );
          bankTransactionId = bankTxRes.insertId;
          const BankBalanceService = require('../BankBalanceService');
          await BankBalanceService.syncAccountBalance(connection, bankAccountId);
          try {
            const DocumentLinkService = require('../DocumentLinkService');
            const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
            await DocumentLinkService.tryAutoLink(
              DocType.BANK_TRANSACTION,
              bankTransactionId,
              docNumber,
              DocType.FINANCE_VOUCHER,
              paymentGlEntryId,
              docNumber,
              payerId,
              connection
            );
          } catch {
            // 忽略非阻断单据关联异常
          }
        }
      }

      await connection.execute(
        `UPDATE hr_salary_records
            SET status = 'paid',
                payment_gl_entry_id = ?,
                paid_by = ?,
                paid_at = NOW(),
                bank_account_id = ?,
                updated_at = NOW()
          WHERE id = ? AND status = 'approved'`,
        [paymentGlEntryId, payerId, bankAccountId, salaryId]
      );

      if (ownsTransaction) await connection.commit();
      if (ownsTransaction) {
        logger.info(`[薪酬] 工资单 ${salaryId} 已发放并生成付款凭证 entryId=${paymentGlEntryId}`);
      }
      return {
        salaryId: Number(salaryId),
        status: 'paid',
        paymentGlEntryId,
        documentNumber: docNumber,
        amount: netPay,
      };
    } catch (error) {
      if (ownsTransaction) await connection.rollback();
      throw error;
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /**
   * 批量发放当期所有已确认（approved）工资单
   */
  static async batchPaySalaries(period, options = {}) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [approvedRows] = await connection.execute(
        "SELECT id FROM hr_salary_records WHERE period = ? AND status = 'approved' ORDER BY id FOR UPDATE",
        [period]
      );
      const results = [];
      for (const row of approvedRows) {
        results.push(await this.paySalary(row.id, options, connection));
      }
      await connection.commit();
      return {
        count: results.length,
        salaryIds: approvedRows.map((row) => row.id),
        results,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = SalaryService;
