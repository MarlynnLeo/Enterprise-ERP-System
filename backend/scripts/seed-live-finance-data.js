/**
 * seed-live-finance-data.js
 *
 * 为系统持久化播种全套符合生产规范的财务业务数据 (Commit 入库 mes 数据库)，
 * 确保前端各财务页面（如 /finance/ar/invoices、/finance/ap/invoices、出纳、固定资产、报销、总账等）
 * 均具备丰富且真实贯通的业务数据与凭证穿透链条。
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { assertSafeLiveDatabase } = require('./lib/assert-safe-live-database');

assertSafeLiveDatabase({
  enableFlag: 'RUN_DESTRUCTIVE_FINANCE_SEED',
  expectedFlag: 'I_UNDERSTAND_THIS_WRITES_DATA',
  scriptName: 'seed-live-finance-data',
});

const db = require('../src/config/db');
const entriesModel = require('../src/models/finance/entries');

async function seedLiveFinanceData() {
  console.log('====================================================');
  console.log('🚀 开始为 mes 数据库持久化播种生产级财务业务链数据');
  console.log('====================================================');

  const conn = await db.pool.getConnection();
  await conn.beginTransaction();

  try {
    // 1. 获取基础主数据 ID (期间、科目、客户、供应商、银行账户)
    const [periods] = await conn.execute(
      "SELECT id FROM gl_periods WHERE is_closed = 0 AND '2026-10-21' BETWEEN start_date AND end_date LIMIT 1"
    );
    const periodId = periods.length > 0 ? periods[0].id : 10;

    // 辅助核算科目获取
    const [accAr] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '1122' LIMIT 1"
    );
    const [accAp] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '2202' LIMIT 1"
    );
    const [accRev] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '6001' OR account_code = '5001' ORDER BY account_code DESC LIMIT 1"
    );
    const [accVatOut] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '222101005' OR account_code = '2221' LIMIT 1"
    );
    const [accVatIn] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '222101001' OR account_code = '2221' LIMIT 1"
    );
    const [accBank] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '1002' LIMIT 1"
    );
    const [accInv] = await conn.execute(
      "SELECT id FROM gl_accounts WHERE account_code = '1405' LIMIT 1"
    );

    const arAccountId = accAr[0]?.id || 3;
    const apAccountId = accAp[0]?.id || 8;
    const revAccountId = accRev[0]?.id || 13;
    const vatOutAccountId = accVatOut[0]?.id || 3607;
    const vatInAccountId = accVatIn[0]?.id || 3603;
    const bankAccountId = accBank[0]?.id || 2;
    const invAccountId = accInv[0]?.id || 5;

    console.log(
      `[配置] 会计期间 ID: ${periodId}, 应收科目: ${arAccountId}, 应付科目: ${apAccountId}, 收入科目: ${revAccountId}, 销项税科目: ${vatOutAccountId}`
    );

    // 清理本次脚本对应前缀的历史数据，确保幂等性
    const invoicePrefixes = [
      'AR-INV-202610-001',
      'AR-INV-202610-002',
      'AR-INV-202610-003',
      'AR-INV-202610-004',
    ];
    const apPrefixes = ['AP-INV-202610-001', 'AP-INV-202610-002'];
    const receiptPrefixes = ['REC-202610-001', 'REC-202610-002'];
    const docNumbers = [
      ...invoicePrefixes,
      ...apPrefixes,
      ...receiptPrefixes,
      'TX-202610-001',
      'TX-202610-002',
    ];

    // 清理旧凭证
    for (const docNo of docNumbers) {
      const [oldEntries] = await conn.execute(
        'SELECT id FROM gl_entries WHERE document_number = ?',
        [docNo]
      );
      for (const oe of oldEntries) {
        await conn.execute('DELETE FROM gl_entry_lines WHERE entry_id = ?', [oe.id]);
        await conn.execute('DELETE FROM gl_entries WHERE id = ?', [oe.id]);
      }
    }

    // 清理旧发票与单据
    for (const invNo of invoicePrefixes) {
      const [oldInvs] = await conn.execute('SELECT id FROM ar_invoices WHERE invoice_number = ?', [
        invNo,
      ]);
      for (const oi of oldInvs) {
        await conn.execute('DELETE FROM ar_receipt_items WHERE invoice_id = ?', [oi.id]);
        await conn.execute('DELETE FROM ar_invoice_items WHERE invoice_id = ?', [oi.id]);
        await conn.execute('DELETE FROM ar_invoices WHERE id = ?', [oi.id]);
      }
    }

    for (const recNo of receiptPrefixes) {
      await conn.execute('DELETE FROM ar_receipts WHERE receipt_number = ?', [recNo]);
      await conn.execute('DELETE FROM bank_transactions WHERE transaction_number = ?', [recNo]);
    }

    for (const apNo of apPrefixes) {
      const [oldAps] = await conn.execute('SELECT id FROM ap_invoices WHERE invoice_number = ?', [
        apNo,
      ]);
      for (const oa of oldAps) {
        await conn.execute('DELETE FROM ap_invoice_items WHERE invoice_id = ?', [oa.id]);
        await conn.execute('DELETE FROM ap_invoices WHERE id = ?', [oa.id]);
      }
    }

    await conn.execute(
      "DELETE FROM cash_transactions WHERE transaction_number IN ('TX-202610-001', 'TX-202610-002')"
    );
    await conn.execute(
      "DELETE FROM fixed_assets WHERE asset_code IN ('FA-202610-001', 'FA-202610-002')"
    );
    await conn.execute(
      "DELETE FROM expenses WHERE expense_number IN ('EXP-202610-001', 'EXP-202610-002')"
    );

    console.log('✅ 已完成历史数据幂等重置清理');

    // ------------------------------------------------------------------------
    // 2. 播种 4 笔 AR 销售发票与凭证
    // ------------------------------------------------------------------------
    console.log('\n--- 正在播种 AR 销售发票 ---');

    // 发票 1: 已确认发票 (11,300 元)
    const [inv1Res] = await conn.execute(`
      INSERT INTO ar_invoices
      (invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, updated_by, approved_by, approved_at, notes)
      VALUES ('AR-INV-202610-001', 1, '2026-10-21', '2026-11-20', 11300.00, 10000.00, 1300.00, 0.13,
       0.00, 11300.00, '已确认', '30天内电汇付款', 1, 16, 16, NOW(), '浙江利尔德继电器批量采购款')
    `);
    const inv1Id = inv1Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_invoice_items (invoice_id, product_id, description, quantity, unit_price, amount)
      VALUES (?, 6, '开关电源安装支架 (标准型)', 1000.00, 11.30, 11300.00)
    `,
      [inv1Id]
    );

    // 创建发票 1 的总账记账凭证
    const v1Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '转',
        voucher_number: 101,
        document_type: 'sales_invoice',
        document_number: 'AR-INV-202610-001',
        created_by: 1,
        description: '销售发票确认 - 浙江利尔德继电器有限公司 AR-INV-202610-001',
      },
      [
        {
          account_id: arAccountId,
          debit_amount: 11300.0,
          credit_amount: 0.0,
          customer_id: 1,
          description: '应收客户款项',
        },
        {
          account_id: revAccountId,
          debit_amount: 0.0,
          credit_amount: 10000.0,
          description: '主营业务收入',
        },
        {
          account_id: vatOutAccountId,
          debit_amount: 0.0,
          credit_amount: 1300.0,
          description: '应交增值税-销项税额',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([v1Id], '朱月双', conn);
    await entriesModel.batchPostEntries([v1Id], 16, conn);
    console.log(
      `  ✅ 发票 1 (AR-INV-202610-001, 已确认, 11300元) 创建成功，关联凭证 ID: ${v1Id} (转-101)`
    );

    // 发票 2: 部分付款发票 (22,600 元，已付 10,000 元，未结 12,600 元)
    const [inv2Res] = await conn.execute(`
      INSERT INTO ar_invoices
      (invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, updated_by, approved_by, approved_at, notes)
      VALUES ('AR-INV-202610-002', 2, '2026-10-21', '2026-11-20', 22600.00, 20000.00, 2600.00, 0.13,
       10000.00, 12600.00, '部分付款', '款到发货首付', 1, 16, 16, NOW(), '温州金宏电器定制电源支架款')
    `);
    const inv2Id = inv2Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_invoice_items (invoice_id, product_id, description, quantity, unit_price, amount)
      VALUES (?, 7, '开关电源安装支架 (定制加厚型)', 2000.00, 11.30, 22600.00)
    `,
      [inv2Id]
    );

    const v2Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '转',
        voucher_number: 102,
        document_type: 'sales_invoice',
        document_number: 'AR-INV-202610-002',
        created_by: 1,
        description: '销售发票确认 - 温州金宏电器有限公司 AR-INV-202610-002',
      },
      [
        {
          account_id: arAccountId,
          debit_amount: 22600.0,
          credit_amount: 0.0,
          customer_id: 2,
          description: '应收客户款项',
        },
        {
          account_id: revAccountId,
          debit_amount: 0.0,
          credit_amount: 20000.0,
          description: '主营业务收入',
        },
        {
          account_id: vatOutAccountId,
          debit_amount: 0.0,
          credit_amount: 2600.0,
          description: '应交增值税-销项税额',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([v2Id], '朱月双', conn);
    await entriesModel.batchPostEntries([v2Id], 16, conn);

    // 插入发票 2 的收款单 (10,000 元)
    const [rec1Res] = await conn.execute(`
      INSERT INTO ar_receipts
      (receipt_number, customer_id, receipt_date, total_amount, payment_method, bank_account_id, reference_number, notes, created_by)
      VALUES ('REC-202610-001', 2, '2026-10-21', 10000.00, '银行转账', 2, 'WT202610219988', '温州金宏电器首期电汇款到账', 1)
    `);
    const rec1Id = rec1Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_receipt_items (receipt_id, invoice_id, amount, discount_amount, base_settlement_amount)
      VALUES (?, ?, 10000.00, 0.00, 10000.00)
    `,
      [rec1Id, inv2Id]
    );

    // 收款凭证
    const vRec1Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '收',
        voucher_number: 101,
        document_type: 'sales_collection',
        document_number: 'REC-202610-001',
        created_by: 1,
        description: '收到温州金宏电器货款 - REC-202610-001',
      },
      [
        {
          account_id: bankAccountId,
          debit_amount: 10000.0,
          credit_amount: 0.0,
          description: '工行资本金账户收到货款',
        },
        {
          account_id: arAccountId,
          debit_amount: 0.0,
          credit_amount: 10000.0,
          customer_id: 2,
          description: '冲减应收客户账款',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([vRec1Id], '朱月双', conn);
    await entriesModel.batchPostEntries([vRec1Id], 16, conn);

    // 银行流水
    await conn.execute(
      `
      INSERT INTO bank_transactions
      (transaction_number, bank_account_id, transaction_date, transaction_type, amount, reference_number, description, is_reconciled, related_party, related_invoice_id, related_invoice_type, status)
      VALUES ('REC-202610-001', 2, '2026-10-21', '转入', 10000.00, 'WT202610219988', '应收账款收款 - 温州金宏电器有限公司', 1, '温州金宏电器有限公司', ?, 'AR', 'approved')
    `,
      [inv2Id]
    );
    console.log(
      `  ✅ 发票 2 (AR-INV-202610-002, 部分付款, 22600元) 及收款单 REC-202610-001 创建成功`
    );

    // 发票 3: 已付款发票 (5,650 元，全额付清，剩余 0 元)
    const [inv3Res] = await conn.execute(`
      INSERT INTO ar_invoices
      (invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, updated_by, approved_by, approved_at, notes)
      VALUES ('AR-INV-202610-003', 3, '2026-10-21', '2026-11-20', 5650.00, 5000.00, 650.00, 0.13,
       5650.00, 0.00, '已付款', '即期结清', 1, 16, 16, NOW(), '凯昆(温州)进出口结清款项')
    `);
    const inv3Id = inv3Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_invoice_items (invoice_id, product_id, description, quantity, unit_price, amount)
      VALUES (?, 8, '开关电源安装支架 (镀锌型)', 500.00, 11.30, 5650.00)
    `,
      [inv3Id]
    );

    const v3Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '转',
        voucher_number: 103,
        document_type: 'sales_invoice',
        document_number: 'AR-INV-202610-003',
        created_by: 1,
        description: '销售发票确认 - 凯昆(温州)进出口有限公司 AR-INV-202610-003',
      },
      [
        {
          account_id: arAccountId,
          debit_amount: 5650.0,
          credit_amount: 0.0,
          customer_id: 3,
          description: '应收客户款项',
        },
        {
          account_id: revAccountId,
          debit_amount: 0.0,
          credit_amount: 5000.0,
          description: '主营业务收入',
        },
        {
          account_id: vatOutAccountId,
          debit_amount: 0.0,
          credit_amount: 650.0,
          description: '应交增值税-销项税额',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([v3Id], '朱月双', conn);
    await entriesModel.batchPostEntries([v3Id], 16, conn);

    const [rec2Res] = await conn.execute(`
      INSERT INTO ar_receipts
      (receipt_number, customer_id, receipt_date, total_amount, payment_method, bank_account_id, reference_number, notes, created_by)
      VALUES ('REC-202610-002', 3, '2026-10-21', 5650.00, '银行转账', 2, 'WT202610217733', '凯昆进出口全额付清款', 1)
    `);
    const rec2Id = rec2Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_receipt_items (receipt_id, invoice_id, amount, discount_amount, base_settlement_amount)
      VALUES (?, ?, 5650.00, 0.00, 5650.00)
    `,
      [rec2Id, inv3Id]
    );

    const vRec2Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '收',
        voucher_number: 102,
        document_type: 'sales_collection',
        document_number: 'REC-202610-002',
        created_by: 1,
        description: '收到凯昆进出口全额货款 - REC-202610-002',
      },
      [
        {
          account_id: bankAccountId,
          debit_amount: 5650.0,
          credit_amount: 0.0,
          description: '工行资本金账户收到货款',
        },
        {
          account_id: arAccountId,
          debit_amount: 0.0,
          credit_amount: 5650.0,
          customer_id: 3,
          description: '冲减应收客户账款',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([vRec2Id], '朱月双', conn);
    await entriesModel.batchPostEntries([vRec2Id], 16, conn);
    console.log(`  ✅ 发票 3 (AR-INV-202610-003, 已付款结清, 5650元) 创建成功`);

    // 发票 4: 草稿发票 (8,475 元，供用户在前端界面点击操作确认/编辑)
    const [inv4Res] = await conn.execute(`
      INSERT INTO ar_invoices
      (invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, notes)
      VALUES ('AR-INV-202610-004', 1, '2026-10-21', '2026-11-20', 8475.00, 7500.00, 975.00, 0.13,
       0.00, 8475.00, '草稿', '现款提货', 1, '待财务审核的新销售发票')
    `);
    const inv4Id = inv4Res.insertId;
    await conn.execute(
      `
      INSERT INTO ar_invoice_items (invoice_id, product_id, description, quantity, unit_price, amount)
      VALUES (?, 9, '开关电源安装支架 (强化型)', 750.00, 11.30, 8475.00)
    `,
      [inv4Id]
    );
    console.log(`  ✅ 发票 4 (AR-INV-202610-004, 草稿, 8475元) 创建成功，可供前端体验确认操作`);

    // ------------------------------------------------------------------------
    // 3. 播种 2 笔 AP 采购发票与凭证
    // ------------------------------------------------------------------------
    console.log('\n--- 正在播种 AP 采购发票 ---');
    const [ap1Res] = await conn.execute(`
      INSERT INTO ap_invoices
      (invoice_number, supplier_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, updated_by, notes)
      VALUES ('AP-INV-202610-001', 3, '2026-10-21', '2026-11-20', 5650.00, 5000.00, 650.00, 0.13,
       0.00, 5650.00, '已确认', '月结30天', 1, 1, '采购兰鸟电子接插件物料发票')
    `);
    const ap1Id = ap1Res.insertId;
    await conn.execute(
      `
      INSERT INTO ap_invoice_items (invoice_id, material_id, description, quantity, unit_price, amount)
      VALUES (?, 6, '接插件与五金冲压件', 500.00, 11.30, 5650.00)
    `,
      [ap1Id]
    );

    const vAp1Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '转',
        voucher_number: 104,
        document_type: 'purchase_invoice',
        document_number: 'AP-INV-202610-001',
        created_by: 1,
        description: '采购发票入账 - 乐清市兰鸟电子有限公司 AP-INV-202610-001',
      },
      [
        {
          account_id: invAccountId,
          debit_amount: 5000.0,
          credit_amount: 0.0,
          description: '原材料采购入库',
        },
        {
          account_id: vatInAccountId,
          debit_amount: 650.0,
          credit_amount: 0.0,
          description: '应交增值税-进项税额',
        },
        {
          account_id: apAccountId,
          debit_amount: 0.0,
          credit_amount: 5650.0,
          supplier_id: 3,
          description: '应付供应商款项',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([vAp1Id], '朱月双', conn);
    await entriesModel.batchPostEntries([vAp1Id], 16, conn);
    console.log(
      `  ✅ 采购发票 1 (AP-INV-202610-001, 已确认, 5650元) 创建成功，关联凭证 ID: ${vAp1Id}`
    );

    const [ap2Res] = await conn.execute(`
      INSERT INTO ap_invoices
      (invoice_number, supplier_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate,
       paid_amount, balance_amount, status, terms, created_by, updated_by, notes)
      VALUES ('AP-INV-202610-002', 1, '2026-10-21', '2026-11-20', 11300.00, 10000.00, 1300.00, 0.13,
       11300.00, 0.00, '已付款', '即期结付', 1, 1, '采购外协继电器组件结清')
    `);
    const ap2Id = ap2Res.insertId;
    await conn.execute(
      `
      INSERT INTO ap_invoice_items (invoice_id, material_id, description, quantity, unit_price, amount)
      VALUES (?, 7, '继电器精密组件外购件', 1000.00, 11.30, 11300.00)
    `,
      [ap2Id]
    );

    const vAp2ConfirmId = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '转',
        voucher_number: 105,
        document_type: 'purchase_invoice',
        document_number: 'AP-INV-202610-002',
        created_by: 1,
        description: '采购发票入账 - 浙江利尔德继电器有限公司 AP-INV-202610-002',
      },
      [
        {
          account_id: invAccountId,
          debit_amount: 10000.0,
          credit_amount: 0.0,
          description: '原材料采购入库',
        },
        {
          account_id: vatInAccountId,
          debit_amount: 1300.0,
          credit_amount: 0.0,
          description: '应交增值税-进项税额',
        },
        {
          account_id: apAccountId,
          debit_amount: 0.0,
          credit_amount: 11300.0,
          supplier_id: 1,
          description: '应付供应商款项',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([vAp2ConfirmId], '朱月双', conn);
    await entriesModel.batchPostEntries([vAp2ConfirmId], 16, conn);

    const vAp2Id = await entriesModel.createEntry(
      {
        entry_date: '2026-10-21',
        period_id: periodId,
        voucher_word: '付',
        voucher_number: 101,
        document_type: 'purchase_invoice',
        document_number: 'AP-INV-202610-002',
        created_by: 1,
        description: '支付供应商货款 - 浙江利尔德继电器有限公司 AP-INV-202610-002',
      },
      [
        {
          account_id: apAccountId,
          debit_amount: 11300.0,
          credit_amount: 0.0,
          supplier_id: 1,
          description: '冲减应付账款',
        },
        {
          account_id: bankAccountId,
          debit_amount: 0.0,
          credit_amount: 11300.0,
          description: '银行转账付款',
        },
      ],
      conn
    );
    await entriesModel.batchApproveEntries([vAp2Id], '朱月双', conn);
    await entriesModel.batchPostEntries([vAp2Id], 16, conn);
    console.log(
      `  ✅ 采购发票 2 (AP-INV-202610-002, 已付款, 11300元) 创建成功，关联凭证 ID: ${vAp2ConfirmId}, ${vAp2Id}`
    );

    // ------------------------------------------------------------------------
    // 4. 播种 2 笔出纳日记账资金流水
    // ------------------------------------------------------------------------
    console.log('\n--- 正在播种出纳资金日记账流水 ---');
    await conn.execute(
      `
      INSERT INTO cash_transactions
      (transaction_number, transaction_type, category, counterparty, amount, transaction_date, status, gl_entry_id, description, created_by, created_at, updated_at)
      VALUES ('TX-202610-001', 'income', '销售收款', '温州金宏电器有限公司', 10000.00, '2026-10-21', 'approved', ?, '温州金宏电器定制货款电汇入账', 1, NOW(), NOW())
    `,
      [vRec1Id]
    );

    await conn.execute(
      `
      INSERT INTO cash_transactions
      (transaction_number, transaction_type, category, counterparty, amount, transaction_date, status, gl_entry_id, description, created_by, created_at, updated_at)
      VALUES ('TX-202610-002', 'expense', '采购付款', '浙江利尔德继电器有限公司', 11300.00, '2026-10-21', 'approved', ?, '支付浙江利尔德组件外购款项', 1, NOW(), NOW())
    `,
      [vAp2Id]
    );
    console.log('  ✅ 成功播种 2 笔出纳银行日记账流水 (TX-202610-001 & TX-202610-002)');

    // ------------------------------------------------------------------------
    // 5. 播种 2 笔固定资产卡片
    // ------------------------------------------------------------------------
    console.log('\n--- 正在播种固定资产卡片 ---');
    await conn.execute(`
      INSERT INTO fixed_assets
      (asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method,
       useful_life, salvage_value, current_value, accumulated_depreciation, net_value, status, audit_status, custodian, audited_by, audited_at, notes, created_by)
      VALUES ('FA-202610-001', '海天精密全电动注塑机 MA1200', '机器设备', 12, '2026-01-15', 120000.00, '直线法',
       120, 6000.00, 114000.00, 6000.00, 114000.00, '在用', 'approved', '注塑车间主任', '朱月双', NOW(), '生产车间一号主力机', 'admin')
    `);

    await conn.execute(`
      INSERT INTO fixed_assets
      (asset_code, asset_name, asset_type, category_id, acquisition_date, acquisition_cost, depreciation_method,
       useful_life, salvage_value, current_value, accumulated_depreciation, net_value, status, audit_status, custodian, audited_by, audited_at, notes, created_by)
      VALUES ('FA-202610-002', '通快数控冲床 TruPunch 1000', '机器设备', 12, '2026-10-10', 280000.00, '直线法',
       120, 14000.00, 280000.00, 0.00, 280000.00, '在用', 'approved', '冲压车间技术主管', '朱月双', NOW(), '五金冲压冲孔关键装备', 'admin')
    `);
    console.log('  ✅ 成功播种 2 笔固定资产设备卡片 (FA-202610-001 & FA-202610-002)');

    // ------------------------------------------------------------------------
    // 6. 播种 2 笔费用报销单
    // ------------------------------------------------------------------------
    console.log('\n--- 正在播种费用报销单 ---');
    await conn.execute(`
      INSERT INTO expenses
      (expense_number, category_id, title, amount, expense_date, payee, description, status, submitted_by, submitted_at, approved_by, approved_at, created_by, created_at, updated_at)
      VALUES ('EXP-202610-001', 25, '华东客户技术交流与验厂差旅费', 1520.00, '2026-10-21', '张伟', '拜访利尔德与金宏电器差旅住宿高铁费', 'approved', 1, NOW(), 16, NOW(), 1, NOW(), NOW())
    `);

    await conn.execute(`
      INSERT INTO expenses
      (expense_number, category_id, title, amount, expense_date, payee, description, status, submitted_by, submitted_at, created_by, created_at, updated_at)
      VALUES ('EXP-202610-002', 26, '模具车间五金备品备件采购', 480.00, '2026-10-21', '李明', '冲压模具易损弹簧及顶针采购', 'draft', 1, NOW(), 1, NOW(), NOW())
    `);
    console.log('  ✅ 成功播种 2 笔费用报销单 (EXP-202610-001 & EXP-202610-002)');

    // ------------------------------------------------------------------------
    // 7. 正式执行事务 COMMIT，数据永久留存！
    // ------------------------------------------------------------------------
    await conn.commit();
    console.log('\n🎉 [Success] 所有财务业务数据已永久 Commit 留存至 mes 生产数据库！');
  } catch (error) {
    await conn.rollback();
    console.error('❌ 数据播种失败，已回滚事务:', error);
    throw error;
  } finally {
    conn.release();
  }

  // ------------------------------------------------------------------------
  // 8. 实时核对入库后各财务表数据条数
  // ------------------------------------------------------------------------
  console.log('\n====================================================');
  console.log('📊 数据持久化入库后的表行数核验:');
  const [ar] = await db.pool.execute('SELECT COUNT(*) as cnt FROM ar_invoices');
  const [ap] = await db.pool.execute('SELECT COUNT(*) as cnt FROM ap_invoices');
  const [receipts] = await db.pool.execute('SELECT COUNT(*) as cnt FROM ar_receipts');
  const [cash] = await db.pool.execute('SELECT COUNT(*) as cnt FROM cash_transactions');
  const [assets] = await db.pool.execute('SELECT COUNT(*) as cnt FROM fixed_assets');
  const [exp] = await db.pool.execute('SELECT COUNT(*) as cnt FROM expenses');
  const [entries] = await db.pool.execute('SELECT COUNT(*) as cnt FROM gl_entries');

  console.log(`  - 应收发票 (ar_invoices):        ${ar[0].cnt} 条`);
  console.log(`  - 采购发票 (ap_invoices):        ${ap[0].cnt} 条`);
  console.log(`  - 客户收款单 (ar_receipts):      ${receipts[0].cnt} 条`);
  console.log(`  - 出纳日记账 (cash_transactions): ${cash[0].cnt} 条`);
  console.log(`  - 固定资产卡片 (fixed_assets):    ${assets[0].cnt} 条`);
  console.log(`  - 费用报销单 (expenses):         ${exp[0].cnt} 条`);
  console.log(`  - 总账会计凭证 (gl_entries):      ${entries[0].cnt} 条`);
  console.log('====================================================\n');

  process.exit(0);
}

seedLiveFinanceData().catch((err) => {
  console.error('播种脚本异常终止:', err);
  process.exit(1);
});
