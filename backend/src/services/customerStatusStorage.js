const { pool } = require('../config/db');

let statusValues;

// 旧库使用 ENUM，新建基线库使用 TINYINT；按实际列类型写入，避免把 0 当作 ENUM 索引。
async function getCustomerStatusValues() {
  if (!statusValues) {
    statusValues = pool
      .execute(
        `
      SELECT DATA_TYPE AS data_type, COLUMN_TYPE AS column_type
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'status'
    `
      )
      .then(([rows]) => {
        const column = rows[0];
        if (
          column?.data_type === 'enum' &&
          /'active'/.test(column.column_type) &&
          /'inactive'/.test(column.column_type)
        ) {
          return { active: 'active', inactive: 'inactive' };
        }
        if (['tinyint', 'smallint', 'mediumint', 'int', 'bigint'].includes(column?.data_type)) {
          return { active: 1, inactive: 0 };
        }
        throw new Error('客户状态字段类型不受支持');
      })
      .catch((error) => {
        statusValues = undefined;
        throw error;
      });
  }
  return statusValues;
}

module.exports = { getCustomerStatusValues };
