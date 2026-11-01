'use strict';
// Configure missing base numbering through the administrator UI, only in the
// isolated runtime. Do not create completed business records or change mes.
const assert = require('node:assert/strict');
const { createRuntime } = require('./runtime.cjs');
const { requestByButton } = require('./sales.cjs');

async function main() {
  const ctx = await createRuntime('finance-numbering');
  try {
    await ctx.step('系统编码规则前端配置采购三单匹配', async () => {
      const [rows] = await ctx.db.query('SELECT * FROM coding_rules WHERE business_type=?', ['ap_match']);
      if (!rows.length) {
        await ctx.navigate(ctx.baseUrl + '/system/coding-rules');
        await ctx.page.getByRole('button', { name: '新增规则', exact: true }).click();
        const d = ctx.page.locator('.el-dialog:visible').last();
        await d.getByRole('combobox').first().fill('ap_match');
        await ctx.page.getByRole('option').filter({ hasText: 'ap_match' }).first().click();
        const field = name => d.locator('.el-form-item').filter({ has: ctx.page.getByText(name, { exact: true }) }).first();
        await field('规则名称').locator('input').fill('采购三单匹配');
        await field('前缀').locator('input').fill('APM');
        await field('日期格式').locator('.el-select').click();
        await ctx.page.getByRole('option', { name: 'YYMMDD (261012)', exact: true }).click();
        await field('重置周期').locator('.el-select').click();
        await ctx.page.getByRole('option', { name: '每日', exact: true }).click();
        await requestByButton(ctx, 'POST', '^/api/enhanced/coding-rules$', () => d.getByRole('button', { name: '保存', exact: true }).click());
        await d.waitFor({ state: 'hidden' });
      }
      const [[rule]] = await ctx.db.query('SELECT business_type,name,prefix,date_format,is_active FROM coding_rules WHERE business_type=?', ['ap_match']);
      assert.equal(Number(rule.is_active), 1);
      assert.equal(rule.prefix, 'APM');
      await ctx.record('ap-match-numbering', rule);
    });
  } finally { await ctx.close(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
