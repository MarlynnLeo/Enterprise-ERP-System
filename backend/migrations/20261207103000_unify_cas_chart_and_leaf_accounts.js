'use strict';

/**
 * 统一《企业会计准则》（5xxx成本 + 6xxx损益）科目编码体系、银行账户科目一对一绑定与历史非末级分录归位
 * 严格遵循最小无损迁移原则：不执行 DELETE / TRUNCATE / DROP，所有 UPDATE 均带明确 WHERE 条件。
 */
exports.up = async function up(knex) {
  const hasGlAccounts = await knex.schema.hasTable('gl_accounts');
  if (!hasGlAccounts) return;

  // 1. bank_accounts 增加 gl_account_id 字段并自动按 account_number 对齐末级科目
  const hasBankAccounts = await knex.schema.hasTable('bank_accounts');
  if (hasBankAccounts) {
    const hasGlAccountIdCol = await knex.schema.hasColumn('bank_accounts', 'gl_account_id');
    if (!hasGlAccountIdCol) {
      await knex.schema.alterTable('bank_accounts', (table) => {
        table.integer('gl_account_id').nullable().comment('绑定的总账末级会计科目ID');
      });
    }
    await knex.raw(`
      UPDATE bank_accounts b
      INNER JOIN gl_accounts a ON a.account_code = b.account_number AND a.is_active = 1
         SET b.gl_account_id = a.id
       WHERE b.gl_account_id IS NULL AND b.id > 0
    `);
  }

  await knex.transaction(async (trx) => {
    const findIdByCode = async (code) => {
      const rows = await trx('gl_accounts').select('id').where({ account_code: code }).limit(1);
      return rows[0]?.id || null;
    };

    // 仅在仍处于旧版 4001=生产成本 且 5001=主营业务收入（收入类）时执行体系重编码（幂等保护）
    const oldRevRoot = await trx('gl_accounts')
      .select('id', 'account_type')
      .where({ account_code: '5001' })
      .first();
    const isLegacySmallEnterpriseChart =
      oldRevRoot && ['收入', 'revenue'].includes(String(oldRevRoot.account_type || '').trim());

    // 2. 将历史误记入父级科目或重复 6001 桩科目的分录归位至对应末级明细科目
    const hasEntryItems = await trx.schema.hasTable('gl_entry_items');
    if (hasEntryItems) {
      const repointParentItems = async (fromCode, toCode, extraSql = '') => {
        const fromId = await findIdByCode(fromCode);
        const toId = await findIdByCode(toCode);
        if (fromId && toId && fromId !== toId) {
          await trx.raw(
            `UPDATE gl_entry_items ei
              INNER JOIN gl_entries e ON e.id = ei.entry_id
                SET ei.account_id = ?
              WHERE ei.account_id = ? ${extraSql}`,
            [toId, fromId]
          );
        }
      };

      await repointParentItems('1002', '100203');
      await repointParentItems('1122', '112201', "AND COALESCE(ei.currency_code, 'CNY') = 'CNY'");
      await repointParentItems('1122', '112202', "AND ei.currency_code = 'USD'");
      await repointParentItems('2202', '220202', "AND COALESCE(ei.currency_code, 'CNY') = 'CNY'");
      await repointParentItems('2202', '220203', "AND ei.currency_code = 'USD'");
      await repointParentItems(
        '2221',
        '222101005',
        "AND e.document_type IN ('sales_invoice', '销售发票')"
      );
      await repointParentItems(
        '2221',
        '222101001',
        "AND e.document_type IN ('purchase_invoice', '采购发票', 'invoice')"
      );

      if (isLegacySmallEnterpriseChart) {
        const domesticSalesLeaf =
          (await findIdByCode('500101002')) || (await findIdByCode('500101'));
        const stub6001Id = await findIdByCode('6001');
        if (stub6001Id && domesticSalesLeaf) {
          await trx('gl_entry_items')
            .where({ account_id: stub6001Id })
            .update({ account_id: domesticSalesLeaf });
        }
        await repointParentItems('5401', '540101');
      } else {
        await repointParentItems('6401', '640101');
      }
    }

    if (isLegacySmallEnterpriseChart) {
      // 3. 停用并归档无发生额的重复桩科目，释放 6xxx / 5xxx 标准编码空间
      const stubCodesToArchive = [
        '4002',
        '4103',
        '4104',
        '5101',
        '6001',
        '6051',
        '6101',
        '6201',
        '6301',
        '6401',
        '6402',
        '6501',
        '6601',
        '6602',
        '660201',
        '660203',
        '6603',
        '6701',
        '6801',
        '9999',
      ];
      for (const stubCode of stubCodesToArchive) {
        const row = await trx('gl_accounts').select('id').where({ account_code: stubCode }).first();
        if (!row) continue;
        const used = hasEntryItems
          ? await trx('gl_entry_items').where({ account_id: row.id }).first()
          : null;
        if (!used) {
          await trx('gl_accounts')
            .where({ id: row.id })
            .update({
              account_code: `LEGACY_${stubCode}_${row.id}`,
              is_active: 0,
            });
        }
      }

      // 4. 将原 5xxx 损益科目树整体无损平移至《企业会计准则》6xxx 损益编码
      const pnlPrefixMappings = [
        ['5001', '6001'],
        ['5051', '6051'],
        ['5111', '6111'],
        ['5201', '6101'],
        ['5604', '6117'],
        ['5301', '6301'],
        ['5401', '6401'],
        ['5402', '6402'],
        ['5403', '6403'],
        ['5601', '6601'],
        ['5602', '6602'],
        ['5603', '6603'],
        ['5711', '6711'],
        ['5801', '6801'],
      ];
      for (const [oldPrefix, newPrefix] of pnlPrefixMappings) {
        await trx.raw(
          `UPDATE gl_accounts
              SET account_code = CONCAT(?, SUBSTRING(account_code, ?))
            WHERE account_code = ? OR account_code LIKE ?`,
          [newPrefix, oldPrefix.length + 1, oldPrefix, `${oldPrefix}%`]
        );
      }

      // 税金及附加（6403*）在《企业会计准则》下归属损益费用类，避免混入毛利营业成本
      await trx('gl_accounts')
        .where('account_code', 'like', '6403%')
        .update({ account_type: '费用' });

      // 5. 将原 4xxx 成本科目树整体无损平移至《企业会计准则》5xxx 成本编码
      const costPrefixMappings = [
        ['4001', '5001'],
        ['4101', '5101'],
        ['4201', '5201'],
        ['4301', '5301'],
        ['4401', '5401'],
        ['4403', '5403'],
      ];
      for (const [oldPrefix, newPrefix] of costPrefixMappings) {
        await trx.raw(
          `UPDATE gl_accounts
              SET account_code = CONCAT(?, SUBSTRING(account_code, ?))
            WHERE account_code = ? OR account_code LIKE ?`,
          [newPrefix, oldPrefix.length + 1, oldPrefix, `${oldPrefix}%`]
        );
      }

      // 同步更新费用类别中的科目编码引用
      if (await trx.schema.hasTable('expense_categories')) {
        for (const [oldPrefix, newPrefix] of [
          ['5601', '6601'],
          ['5602', '6602'],
          ['5603', '6603'],
          ['4101', '5101'],
        ]) {
          await trx.raw(
            `UPDATE expense_categories
                SET gl_account_code = CONCAT(?, SUBSTRING(gl_account_code, ?))
              WHERE gl_account_code LIKE ? AND id > 0`,
            [newPrefix, oldPrefix.length + 1, `${oldPrefix}%`]
          );
        }
      }
    }

    // 6. 确保《企业会计准则》核心缺失科目齐全启用
    const hasEnTypeCol = await trx.schema.hasColumn('gl_accounts', 'type');
    const ensureStandardAccounts = [
      { code: '6115', name: '资产处置损益', type: '收入', enType: 'revenue', isDebit: 0 },
      { code: '6701', name: '资产减值损失', type: '费用', enType: 'expense', isDebit: 1 },
      { code: '6702', name: '信用减值损失', type: '费用', enType: 'expense', isDebit: 1 },
      { code: '6901', name: '以前年度损益调整', type: '费用', enType: 'expense', isDebit: 1 },
      { code: '1409', name: '期末在制品', type: '资产', enType: 'asset', isDebit: 1 },
    ];
    for (const spec of ensureStandardAccounts) {
      const existing = await trx('gl_accounts')
        .select('id')
        .where({ account_code: spec.code })
        .first();
      if (!existing) {
        const insertPayload = {
          account_code: spec.code,
          account_name: spec.name,
          account_type: spec.type,
          is_debit: spec.isDebit,
          is_active: 1,
          currency_code: 'CNY',
        };
        if (hasEnTypeCol) insertPayload.type = spec.enType;
        await trx('gl_accounts').insert(insertPayload);
      } else {
        const updatePayload = {
          account_name: spec.name,
          account_type: spec.type,
          is_active: 1,
        };
        if (hasEnTypeCol) updatePayload.type = spec.enType;
        await trx('gl_accounts').where({ id: existing.id }).update(updatePayload);
      }
    }

    // 7. 同步更新 system_settings 中的 accounting.account_codes 配置（确保生产成本与 WIP 分属不同末级科目）
    if (await trx.schema.hasTable('system_settings')) {
      const settingRow = await trx('system_settings')
        .select('value')
        .where({ key: 'accounting.account_codes' })
        .first();
      const prodLeafCode = (await findIdByCode('500108')) ? '500108' : '5001';
      const deprLeafCode = (await findIdByCode('660209')) ? '660209' : '6602';
      const fxLeafCode = (await findIdByCode('660304')) ? '660304' : '6603';
      const casOverrides = {
        PRODUCTION_COST: prodLeafCode,
        MANUFACTURING_EXPENSE: '5101',
        SERVICE_COST: '5201',
        RD_EXPENDITURE: '5301',
        WORK_IN_PROCESS: '1409',
        WIP: '1409',
        PENDING_PROPERTY_LOSS: (await findIdByCode('190101')) ? '190101' : '1901',
        SALES_REVENUE: '6001',
        OTHER_REVENUE: '6051',
        ASSET_DISPOSAL_GAIN_LOSS: '6115',
        NON_OPERATING_INCOME: '6301',
        SALES_COST: '6401',
        COST_OF_GOODS_SOLD: '6401',
        OTHER_COST: '6402',
        TAX_AND_SURCHARGES: '6403',
        CITY_MAINTENANCE_TAX_EXPENSE: (await findIdByCode('640302')) ? '640302' : '6403',
        EDUCATION_SURCHARGE_EXPENSE: (await findIdByCode('640306')) ? '640306' : '6403',
        LOCAL_EDU_SURCHARGE_EXPENSE: (await findIdByCode('640307')) ? '640307' : '6403',
        SALES_EXPENSE: '6601',
        ADMIN_EXPENSE: '6602',
        DEPRECIATION_EXPENSE: deprLeafCode,
        FINANCE_EXPENSE: '6603',
        EXCHANGE_GAIN_LOSS: fxLeafCode,
        ASSET_IMPAIRMENT_LOSS: '6701',
        CREDIT_IMPAIRMENT_LOSS: '6702',
        NON_OPERATING_EXPENSE: '6711',
        INCOME_TAX_EXPENSE: '6801',
      };

      if (settingRow?.value) {
        let parsed;
        try {
          parsed = JSON.parse(settingRow.value);
        } catch {
          parsed = {};
        }
        const merged = { ...parsed, ...casOverrides };
        await trx('system_settings')
          .where({ key: 'accounting.account_codes' })
          .update({ value: JSON.stringify(merged) });
      }
    }
  });
};

exports.down = async function down() {
  // 会计准则科目树升级为单向前向演进，回滚通过发布前全量加密备份恢复
};
