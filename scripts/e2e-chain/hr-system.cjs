'use strict';

// All business writes go through visible browser controls; SQL only verifies
// persisted records. Re-running resumes the synthetic employee and period.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRuntime } = require('./runtime.cjs');
const { requireBackend } = require('./config.cjs');
const { requestByButton, dataRow } = require('./sales.cjs');
const { clickRecordAction, openRecord } = require('./ui-record-actions.cjs');
const dialogOf = ctx => ctx.page.locator('.el-dialog:visible').last();
const field = (dialog, name) => dialog.locator('.el-form-item').filter({ has: dialog.page().getByText(name, { exact: true }) }).first();
const query = async (ctx, sql, args = []) => (await ctx.db.query(sql, args))[0];
const fill = async (locator, value) => { await locator.fill(String(value)); await locator.press('Tab'); };

async function main() {
  const ctx = await createRuntime('hr-system');
  const prefix = ctx.fixture.prefix;
  const employeeNo = `${prefix}HR`;
  const employeeName = `${prefix}测试员工`;
  const period = ctx.fixture.today.slice(0, 7);
  try {
    let [department] = await query(ctx, 'SELECT id,name,code,status FROM departments WHERE code=?', [`${prefix}HR`]);
    await ctx.step('系统机构前端创建并作为人事辅助维度', async () => {
      if (!department) {
        await ctx.navigate(`${ctx.baseUrl}/system/departments`);
        await ctx.page.getByRole('button', { name: '新增一级机构', exact: true }).first().click();
        const dialog = dialogOf(ctx);
        await dialog.getByPlaceholder('请输入部门名称').fill(`${prefix}测试机构`);
        await dialog.getByPlaceholder('请输入部门编码').fill(`${prefix}HR`);
        await dialog.getByPlaceholder('请输入备注信息').fill('全流程隔离测试机构');
        await requestByButton(ctx, 'POST', '^/api/system/departments$', () => dialog.getByRole('button', { name: '确认', exact: true }).click());
        await dialog.waitFor({ state: 'hidden' });
        [department] = await query(ctx, 'SELECT id,name,code,status FROM departments WHERE code=?', [`${prefix}HR`]);
      }
      assert.ok(department?.id);
      assert.equal(Number(department.status), 1);
      await ctx.record('hr-department', department);
    });

    let [employee] = await query(ctx, 'SELECT * FROM hr_employees WHERE employee_no=?', [employeeNo]);
    await ctx.step('员工档案前端新增与薪酬基数持久化', async () => {
      await ctx.navigate(`${ctx.baseUrl}/hr/employees`);
      if (!employee) {
        await ctx.page.getByRole('button', { name: '手动新增', exact: true }).click();
        const dialog = dialogOf(ctx);
        await field(dialog, '姓名').locator('input').fill(employeeName);
        await field(dialog, '工号').locator('input').fill(employeeNo);
        await field(dialog, '所属部门').getByRole('combobox').click();
        await ctx.page.getByRole('option', { name: department.name, exact: true }).click();
        await field(dialog, '社保类型').locator('.el-select').click();
        await ctx.page.getByRole('option', { name: '无社无公', exact: true }).click();
        for (const [label, value] of Object.entries({ 基本工资: 4350, 拆分报税基数: 1215, '职位/外补': 150, '房补/交补': 100, 餐补: 100, 加班时薪: 20 })) {
          await fill(field(dialog, label).getByRole('spinbutton'), value);
        }
        await requestByButton(ctx, 'POST', '^/api/hr/employees$', () => dialog.getByRole('button', { name: '保存', exact: true }).click());
        await dialog.waitFor({ state: 'hidden' });
        [employee] = await query(ctx, 'SELECT * FROM hr_employees WHERE employee_no=?', [employeeNo]);
      }
      assert.equal(employee.name, employeeName);
      assert.equal(Number(employee.department_id), Number(department.id));
      assert.equal(Number(employee.base_salary), 4350);
      await ctx.page.reload();
      const row = dataRow(ctx.page, employeeNo);
      await clickRecordAction(ctx.page, row, '编辑');
      const dialog = dialogOf(ctx);
      assert.equal(await field(dialog, '基本工资').getByRole('spinbutton').inputValue(), '4350.00');
      await dialog.getByRole('button', { name: '取消', exact: true }).click();
      await ctx.record('hr-employee', { id: employee.id, employeeNo, name: employee.name, departmentId: employee.department_id, baseSalary: employee.base_salary });
    });

    await ctx.step('考勤Excel通过前端导入并核对合计、计薪天数与重复导入', async () => {
      const ExcelJS = requireBackend('exceljs');
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('月度考勤');
      sheet.addRow(['工号', '姓名', '全勤天数', '在勤天数', '不在职天数', '事假天数', '病假天数', '天数合计', '公休天数', '迟到次数', '缺卡次数', '次数合计', '正常加班', '周六加班', '周末加班', '备注']);
      sheet.addRow([employeeNo, employeeName, 21.75, 20.25, 0, 1, 0.5, 0, 0, 2, 1, 0, 2, 4, 0, `${prefix}考勤流转`]);
      const filePath = path.join(ctx.evidenceDir, 'synthetic-attendance.xlsx');
      await workbook.xlsx.writeFile(filePath);
      for (let repeat = 0; repeat < 2; repeat++) {
        await ctx.navigate(`${ctx.baseUrl}/hr/attendance`);
        await requestByButton(ctx, 'POST', '^/api/hr/attendance/import$', async () => {
          await ctx.page.locator('input[type="file"]').setInputFiles(filePath);
          await ctx.page.locator('.el-message-box:visible').getByRole('button', { name: '确定', exact: true }).click();
        });
        await ctx.page.locator('.el-message-box:visible').waitFor({ state: 'hidden' });
        await ctx.page.locator('.el-upload button.is-loading').waitFor({ state: 'hidden' });
      }
      const records = await query(ctx, 'SELECT * FROM hr_attendance WHERE employee_id=? AND period=?', [employee.id, period]);
      assert.equal(records.length, 1, '重复导入更新同一月表，不新增重复记录');
      const record = records[0];
      assert.equal(Number(record.total_leave_days), 1.5);
      assert.equal(Number(record.leave_days), 1.5);
      assert.equal(Number(record.total_violation_count), 3);
      assert.equal(Number(record.days_in_month), 21.75);
      assert.equal(Number(record.overtime_hours), 6);
      assert.equal(Number(record.full_attendance), 0);
      await dataRow(ctx.page, employeeName).waitFor({ state: 'visible' });
      await ctx.record('hr-attendance', record);
    });

    await ctx.step('薪酬前端核算、导出与异人财审生成平衡凭证', async () => {
      await ctx.navigate(`${ctx.baseUrl}/hr/salary`);
      let [salary] = await query(ctx, 'SELECT * FROM hr_salary_records WHERE employee_id=? AND period=?', [employee.id, period]);
      if (!salary) {
        await requestByButton(ctx, 'POST', '^/api/hr/salary/calculate$', async () => {
          await ctx.page.getByRole('button', { name: '一键自动核算', exact: true }).click();
          await ctx.page.locator('.el-message-box:visible').getByRole('button', { name: '确定', exact: true }).click();
        });
        [salary] = await query(ctx, 'SELECT * FROM hr_salary_records WHERE employee_id=? AND period=?', [employee.id, period]);
      }
      assert.ok(salary?.id);
      assert.equal(Number(salary.base_salary), 4350);
      // The monthly deduction column includes leave and lateness; the export
      // exposes lateness separately in split_details.
      assert.equal(Number(salary.leave_deduction), -320);
      assert.equal(Number((typeof salary.split_details === 'string' ? JSON.parse(salary.split_details) : salary.split_details)['迟到罚款']), -20);
      assert.equal(Number(salary.overtime_pay), 120);
      assert.notEqual(Number(salary.calculated_by), Number(ctx.actors.finance.id));
      const downloadPromise = ctx.page.waitForEvent('download');
      await ctx.page.getByRole('button', { name: '导出Excel', exact: true }).click();
      const download = await downloadPromise;
      const downloadPath = path.join(ctx.evidenceDir, download.suggestedFilename());
      await download.saveAs(downloadPath);
      const ExcelJS = requireBackend('exceljs');
      const exported = new ExcelJS.Workbook();
      await exported.xlsx.readFile(downloadPath);
      assert.ok(exported.worksheets[0].getSheetValues().flat(2).some(value => String(value) === employeeNo), '薪资导出包含当前员工');
      await ctx.asActor('finance');
      await ctx.navigate(`${ctx.baseUrl}/finance/salary-approval`);
      if (salary.status === 'draft') await requestByButton(ctx, 'PUT', `^/api/hr/salary/${salary.id}/confirm$`, () => clickRecordAction(ctx.page, dataRow(ctx.page, employeeNo), '确认'));
      [salary] = await query(ctx, 'SELECT * FROM hr_salary_records WHERE id=?', [salary.id]);
      assert.equal(salary.status, 'approved');
      assert.equal(Number(salary.approved_by), Number(ctx.actors.finance.id));
      assert.ok(salary.gl_entry_id);
      const [[entry], lines] = await Promise.all([
        query(ctx, 'SELECT id,entry_number,is_posted FROM gl_entries WHERE id=?', [salary.gl_entry_id]),
        query(ctx, 'SELECT * FROM gl_entry_items WHERE entry_id=?', [salary.gl_entry_id]),
      ]);
      assert.equal(Number(entry.is_posted), 1);
      const debit = lines.reduce((sum, line) => sum + Number(line.debit_amount), 0);
      const credit = lines.reduce((sum, line) => sum + Number(line.credit_amount), 0);
      assert.ok(Math.abs(debit - credit) < 0.005);
      assert.ok(Math.abs(debit - Number(salary.gross_salary)) < 0.005);
      await ctx.record('hr-salary-voucher', { salary, entry, lines });
      await ctx.asActor('business');
    });

    await ctx.step('绩效指标、周期、发起评估、逐项评分与周期完成', async () => {
      await ctx.navigate(`${ctx.baseUrl}/hr/performance`);
      let [indicator] = await query(ctx, 'SELECT id,name FROM performance_indicators WHERE code=? AND deleted_at IS NULL', [`${prefix}KPI`]);
      if (!indicator) {
        await ctx.page.getByRole('button', { name: '新建指标', exact: true }).click();
        const dialog = dialogOf(ctx);
        await field(dialog, '编码').locator('input').fill(`${prefix}KPI`);
        await field(dialog, '名称').locator('input').fill(`${prefix}合格率`);
        await fill(field(dialog, '权重(%)').getByRole('spinbutton'), 100);
        await fill(field(dialog, '目标值').getByRole('spinbutton'), 100);
        await requestByButton(ctx, 'POST', '^/api/enhanced/performance/indicators$', () => dialog.getByRole('button', { name: '保存', exact: true }).click());
        await dialog.waitFor({ state: 'hidden' });
        [indicator] = await query(ctx, 'SELECT id,name FROM performance_indicators WHERE code=? AND deleted_at IS NULL', [`${prefix}KPI`]);
      }
      await ctx.page.getByRole('tab', { name: '考核周期', exact: true }).click();
      let [cycle] = await query(ctx, 'SELECT * FROM performance_periods WHERE name=?', [`${prefix}月度考核`]);
      if (!cycle) {
        await ctx.page.getByRole('button', { name: '新建周期', exact: true }).click();
        const dialog = dialogOf(ctx);
        await field(dialog, '名称').locator('input').fill(`${prefix}月度考核`);
        await fill(field(dialog, '开始日期').locator('input'), `${period}-01`);
        await fill(field(dialog, '结束日期').locator('input'), ctx.fixture.today);
        await requestByButton(ctx, 'POST', '^/api/enhanced/performance/periods$', () => dialog.getByRole('button', { name: '保存', exact: true }).click());
        await dialog.waitFor({ state: 'hidden' });
        [cycle] = await query(ctx, 'SELECT * FROM performance_periods WHERE name=?', [`${prefix}月度考核`]);
      }
      if (cycle.status === 'draft') {
        await requestByButton(ctx, 'PUT', `^/api/enhanced/performance/periods/${cycle.id}/status$`, () => clickRecordAction(ctx.page, dataRow(ctx.page, cycle.name), '开始'));
        cycle.status = 'in_progress';
      }
      let [evaluation] = await query(ctx, 'SELECT * FROM performance_evaluations WHERE period_id=? AND employee_id=?', [cycle.id, employee.id]);
      if (!evaluation) {
        await clickRecordAction(ctx.page, dataRow(ctx.page, cycle.name), '发起评估');
        const dialog = dialogOf(ctx);
        await field(dialog, '员工').getByRole('combobox').fill(employeeNo);
        await ctx.page.getByRole('option').filter({ hasText: employeeNo }).click();
        await field(dialog, '考核指标').locator('.el-select').click();
        await ctx.page.getByRole('option', { name: indicator.name, exact: true }).click();
        await dialog.getByText('考核人为当前登录用户。', { exact: true }).click();
        await requestByButton(ctx, 'POST', '^/api/enhanced/performance/evaluations$', () => dialog.getByRole('button', { name: '发起评估', exact: true }).click());
        await dialog.waitFor({ state: 'hidden' });
        [evaluation] = await query(ctx, 'SELECT * FROM performance_evaluations WHERE period_id=? AND employee_id=?', [cycle.id, employee.id]);
      }
      if (cycle.status === 'in_progress') {
        await ctx.page.getByRole('tab', { name: '考核周期', exact: true }).click();
        await requestByButton(ctx, 'PUT', `^/api/enhanced/performance/periods/${cycle.id}/status$`, () => clickRecordAction(ctx.page, dataRow(ctx.page, cycle.name), '评分'));
        cycle.status = 'scoring';
      }
      await ctx.page.getByRole('tab', { name: '绩效评估', exact: true }).click();
      const row = dataRow(ctx.page, employeeName);
      if (evaluation.status !== 'completed') {
        await clickRecordAction(ctx.page, row, '评分');
        const dialog = dialogOf(ctx);
        await fill(field(dialog, '总分').getByRole('spinbutton'), 90);
        await field(dialog, '等级').locator('.el-select').click();
        await ctx.page.getByRole('option', { name: 'A', exact: true }).click();
        await field(dialog, '考核评语').locator('textarea').fill('全流程测试：评分与最终合计一致');
        const line = dialog.locator('.el-table__body-wrapper tbody > tr').filter({ hasText: indicator.name });
        for (const input of await line.getByRole('spinbutton').all()) await fill(input, 90);
        await requestByButton(ctx, 'PUT', `^/api/enhanced/performance/evaluations/${evaluation.id}/score$`, () => dialog.getByRole('button', { name: '保存评分', exact: true }).click());
        await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      }
      await openRecord(ctx.page, dataRow(ctx.page, employeeName));
      await dialogOf(ctx).getByText('90', { exact: true }).first().waitFor();
      await dialogOf(ctx).getByRole('button', { name: '关闭', exact: true }).click();
      await ctx.page.getByRole('tab', { name: '考核周期', exact: true }).click();
      if (cycle.status !== 'completed') await requestByButton(ctx, 'PUT', `^/api/enhanced/performance/periods/${cycle.id}/status$`, () => clickRecordAction(ctx.page, dataRow(ctx.page, cycle.name), '完成'));
      [cycle] = await query(ctx, 'SELECT * FROM performance_periods WHERE id=?', [cycle.id]);
      [evaluation] = await query(ctx, 'SELECT * FROM performance_evaluations WHERE id=?', [evaluation.id]);
      const items = await query(ctx, 'SELECT * FROM performance_evaluation_items WHERE evaluation_id=?', [evaluation.id]);
      assert.equal(cycle.status, 'completed');
      assert.equal(evaluation.status, 'completed');
      assert.equal(Number(evaluation.total_score), 90);
      assert.equal(evaluation.grade, 'A');
      assert.equal(items.length, 1);
      assert.equal(Number(items[0].final_score), 90);
      await ctx.record('hr-performance-closure', { cycle, evaluation, items });
    });
  } finally { await ctx.close(); }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
