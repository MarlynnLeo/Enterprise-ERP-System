'use strict';
process.env.CHAIN_MOBILE = '1';
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');
const { requestByButton } = require('./sales.cjs');
const unwrap = body => body?.data ?? body;
const query = async (ctx, sql, args = []) => (await ctx.db.query(sql, args))[0];
const field = (page, label) => page.locator('.van-field').filter({ has: page.locator('.van-field__label').getByText(label, { exact: true }) }).first();
const confirm = page => page.locator('.van-dialog:visible').getByRole('button', { name: '确认', exact: true }).click();

async function main() {
  const ctx = await createRuntime('mobile-operations');
  const prefix = ctx.fixture.prefix;
  const employeeNo = `${prefix}MOB`;
  const description = `${prefix}手机现金闭环${process.env.CHAIN_MOBILE_CASH_SUFFIX || ''}`;
  try {
    await ctx.step('手机前端员工入职、当天默认日期与持久化', async () => {
      const page = ctx.page;
      await ctx.navigate(ctx.baseUrl + '/hr/employees');
      let [employee] = await query(ctx, 'SELECT * FROM hr_employees WHERE employee_no=?', [employeeNo]);
      if (!employee) {
        await ctx.navigate(ctx.baseUrl + '/hr/employees/create');
        const localToday = await page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
        assert.equal(await field(page, '入职日期').locator('input').inputValue(), localToday);
        await page.getByPlaceholder('请输入员工工号').fill(employeeNo);
        await page.getByPlaceholder('请输入员工姓名').fill(`${prefix}移动员工`);
        await field(page, '基本工资').locator('input').fill('3200');
        await field(page, '拆分基数').locator('input').fill('1600');
        const [department] = await query(ctx, 'SELECT id,name FROM departments WHERE code=?', [`${prefix}HR`]);
        assert.ok(department, 'Complete HR department creation before mobile employee test');
        await page.locator('.van-cell').filter({ has: page.locator('.van-cell__title').getByText('部门', { exact: true }) }).click();
        await page.getByPlaceholder('搜索部门').fill(department.name);
        await page.locator('.van-popup:visible').getByText(department.name, { exact: true }).click();
        await requestByButton(ctx, 'POST', '^/api/hr/employees$', () => page.getByRole('button', { name: '保存员工', exact: true }).click());
        [employee] = await query(ctx, 'SELECT * FROM hr_employees WHERE employee_no=?', [employeeNo]);
        assert.equal(employee.join_date, localToday);
        assert.equal(Number(employee.department_id), Number(department.id));
      }
      assert.equal(Number(employee.base_salary), 3200);
      assert.equal(Number(employee.split_base_salary), 1600);
      await ctx.navigate(ctx.baseUrl + '/hr/employees');
      await page.getByPlaceholder('搜索员工姓名或工号').fill(employeeNo);
      await page.getByText(employee.name, { exact: true }).first().waitFor();
      await ctx.record('mobile-employee', { id: employee.id, employeeNo, joinDate: employee.join_date, baseSalary: employee.base_salary, departmentId: employee.department_id });
    });

    let [cash] = await query(ctx, 'SELECT * FROM cash_transactions WHERE description=?', [description]);
    await ctx.step('手机前端现金交易创建与辅助核算', async () => {
      await ctx.asActor('business');
      if (!cash) {
        const optionsResponse = ctx.page.waitForResponse(r => new URL(r.url()).pathname === '/api/finance/cash-transactions/options' && r.request().method() === 'GET');
        await ctx.navigate(ctx.baseUrl + '/finance/cash/cash-transactions/create');
        const response = await optionsResponse;
        assert.equal(response.status(), 200);
        const options = unwrap(await response.json());
        await field(ctx.page, '交易分类').click();
        await ctx.page.getByRole('button', { name: '其他收入', exact: true }).click();
        const localToday = await ctx.page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
        assert.equal(await field(ctx.page, '交易日期').locator('input').inputValue(), localToday);
        await ctx.page.getByPlaceholder('请输入金额').fill('12.50');
        await ctx.page.getByPlaceholder('请输入交易说明').fill(description);
        const accounts = [options.accounts.cash, options.accounts.income.otherIncome];
        for (const [label, flag, list, name] of [
          ['部门', 'hasDepartment', 'departments', 'departmentName'], ['员工', 'hasEmployee', 'employees', 'realName'],
          ['客户', 'hasCustomer', 'customers', 'customerName'], ['供应商', 'hasSupplier', 'suppliers', 'supplierName'],
        ]) {
          if (!accounts.some(account => [true, 1, '1', 'true'].includes(account?.[flag]))) continue;
          const selected = options[list].find(item => Object.values(item).some(value => String(value).includes(prefix))) || options[list][0];
          assert.ok(selected, `Required mobile ${label} must have a selectable option`);
          await field(ctx.page, label).click();
          await ctx.page.locator('.van-action-sheet:visible').getByRole('button', { name: selected[name] || selected.name || selected.username || selected.code || `#${selected.id}`, exact: true }).click();
        }
        if (accounts.some(account => [true, 1, '1', 'true'].includes(account?.hasProject))) await ctx.page.getByPlaceholder('填写实际项目名称').fill(prefix + '手机项目');
        await requestByButton(ctx, 'POST', '^/api/finance/cash-transactions$', () => ctx.page.getByRole('button', { name: '保存交易', exact: true }).click());
        [cash] = await query(ctx, 'SELECT * FROM cash_transactions WHERE description=?', [description]);
        assert.equal(cash.transaction_date, localToday);
      }
      assert.equal(Number(cash.amount), 12.5);
      assert.equal(Number(cash.created_by), Number(ctx.actors.business.id));
      await ctx.navigate(ctx.baseUrl + '/finance/cash/cash-transactions/' + cash.id);
      await ctx.page.getByText(description, { exact: true }).waitFor();
      await ctx.record('mobile-cash-created', { id: cash.id, number: cash.transaction_number, amount: cash.amount, status: cash.status, date: cash.transaction_date });
    });

    const reload = async actor => {
      await ctx.asActor(actor);
      await ctx.navigate(ctx.baseUrl + '/finance/cash/cash-transactions/' + cash.id);
      [cash] = await query(ctx, 'SELECT * FROM cash_transactions WHERE id=?', [cash.id]);
      await ctx.page.getByText(description, { exact: true }).waitFor();
    };
    await ctx.step('手机前端提交、异人驳回及重新提交', async () => {
      await reload('business');
      if (cash.status === 'draft') {
        await requestByButton(ctx, 'PUT', `^/api/finance/cash-transactions/${cash.id}/submit$`, async () => { await ctx.page.getByRole('button', { name: '提交审核', exact: true }).click(); await confirm(ctx.page); });
        await reload('business');
        assert.equal(cash.status, 'pending');
      }
      if (cash.status === 'pending' && cash.reject_reason !== '手机端实测驳回后修正') {
        await reload('finance');
        await ctx.page.getByRole('button', { name: '驳回', exact: true }).click();
        await ctx.page.getByPlaceholder('请输入原因').fill('手机端实测驳回后修正');
        await requestByButton(ctx, 'PUT', `^/api/finance/cash-transactions/${cash.id}/reject$`, async () => { await ctx.page.getByRole('button', { name: '确认驳回', exact: true }).click(); await confirm(ctx.page); });
        await reload('business');
        assert.equal(cash.status, 'rejected');
        await ctx.record('mobile-cash-rejected', { id: cash.id, status: cash.status, reason: cash.reject_reason });
      }
      if (cash.status === 'rejected') {
        await requestByButton(ctx, 'PUT', `^/api/finance/cash-transactions/${cash.id}/submit$`, async () => { await ctx.page.getByRole('button', { name: '提交审核', exact: true }).click(); await confirm(ctx.page); });
        await reload('business');
        assert.equal(cash.status, 'pending');
        await ctx.record('mobile-cash-resubmitted', { id: cash.id, status: cash.status });
      }
      if (cash.status === 'pending') {
        const denied = await ctx.api('PUT', `/api/finance/cash-transactions/${cash.id}/approve`, {}, 'business');
        assert.ok([400, 403, 409, 422].includes(denied.status), 'Same maker audit must be rejected');
        const [[current]] = await ctx.db.query('SELECT status,gl_entry_id FROM cash_transactions WHERE id=?', [cash.id]);
        assert.equal(current.status, 'pending');
        assert.equal(current.gl_entry_id, null);
        await ctx.record('mobile-cash-same-maker-rejected', { id: cash.id, status: denied.status });
      }
    });

    await ctx.step('手机前端独立财审、凭证平衡、作废冲销', async () => {
      await reload('finance');
      if (cash.status === 'pending') {
        await requestByButton(ctx, 'PUT', `^/api/finance/cash-transactions/${cash.id}/approve$`, async () => { await ctx.page.getByRole('button', { name: '审核通过', exact: true }).click(); await confirm(ctx.page); });
        await reload('finance');
      }
      if (cash.status === 'approved') {
        assert.equal(Number(cash.approved_by), Number(ctx.actors.finance.id));
        assert.ok(cash.gl_entry_id);
        const lines = await query(ctx, 'SELECT * FROM gl_entry_items WHERE entry_id=?', [cash.gl_entry_id]);
        assert.equal(lines.reduce((total, line) => total + Number(line.debit_amount), 0), 12.5);
        assert.equal(lines.reduce((total, line) => total + Number(line.credit_amount), 0), 12.5);
        await ctx.record('mobile-cash-approved', { id: cash.id, entryId: cash.gl_entry_id, lines });
        await ctx.page.getByRole('button', { name: '作废交易', exact: true }).click();
        await ctx.page.getByPlaceholder('请输入原因').fill('手机端全流程测试完成冲销');
        const result = await requestByButton(ctx, 'POST', `^/api/finance/cash-transactions/${cash.id}/void$`, async () => { await ctx.page.getByRole('button', { name: '确认作废', exact: true }).click(); await confirm(ctx.page); });
        assert.ok(result.reversalEntryId, 'Void must return its actual reversal voucher');
        await reload('finance');
      }
      assert.equal(cash.status, 'void');
      assert.equal(cash.gl_entry_id, null);
      const entries = await query(ctx, 'SELECT id,entry_number,is_posted,is_reversed FROM gl_entries WHERE document_number=? ORDER BY id', [cash.transaction_number]);
      assert.ok(entries.some(entry => Number(entry.is_reversed) === 1));
      await ctx.record('mobile-cash-closure', { id: cash.id, status: cash.status, entries });
      assert.equal(await ctx.page.getByRole('button', { name: '提交审核', exact: true }).count(), 0);
      assert.equal(await ctx.page.getByRole('button', { name: '审核通过', exact: true }).count(), 0);
      const width = await ctx.page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
      assert.ok(width.scroll <= width.client + 1, 'Mobile operation layout must not overflow');
    });
  } finally { await ctx.close(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
