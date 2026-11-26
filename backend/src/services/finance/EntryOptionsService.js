const db = require('../../config/db');
const { toGlAccountApi } = require('../../utils/finance/glFieldMap');
const financeCache = require('../../utils/finance/financeCache');

// Purpose-limited voucher references: names and IDs only, without contact,
// payroll or login details from the source master records.
async function getEntryOptions() {
  return financeCache.getOrSet(
    financeCache.KEYS.ENTRY_OPTIONS,
    async () => {
      const [accounts, customers, suppliers, departments, costCenters, employees] =
        await Promise.all([
          db.pool
            .execute(`SELECT a.id, a.account_code, a.account_name, a.account_type, a.parent_id, a.is_debit,
      a.is_active, a.currency_code, a.has_customer, a.has_supplier, a.has_employee, a.has_department, a.has_project
      FROM gl_accounts a
      WHERE a.is_active = 1
        AND NOT EXISTS (
          SELECT 1 FROM gl_accounts child
          WHERE child.parent_id = a.id AND child.is_active = 1
        )
      ORDER BY a.account_code, a.id`),
          db.pool.execute(
            "SELECT id, code, name FROM customers WHERE status IN ('1','active') AND deleted_at IS NULL ORDER BY code, id"
          ),
          db.pool.execute(
            'SELECT id, code, name FROM suppliers WHERE status = 1 AND deleted_at IS NULL ORDER BY code, id'
          ),
          db.pool.execute(
            'SELECT id, code, name, parent_id FROM departments WHERE status = 1 ORDER BY code, id'
          ),
          db.pool.execute(
            'SELECT id, code, name, department_id FROM cost_centers WHERE is_active = 1 AND deleted_at IS NULL ORDER BY code, id'
          ),
          db.pool.execute(
            'SELECT id, username, real_name, department_id FROM users WHERE status = 1 ORDER BY real_name, username, id'
          ),
        ]);
      return {
        accounts: accounts[0].map(toGlAccountApi),
        customers: customers[0],
        suppliers: suppliers[0],
        departments: departments[0].map(({ parent_id, ...row }) => ({
          ...row,
          parentId: parent_id,
        })),
        costCenters: costCenters[0].map(({ department_id, ...row }) => ({
          ...row,
          departmentId: department_id,
        })),
        employees: employees[0].map(({ real_name, department_id, ...row }) => ({
          ...row,
          realName: real_name || row.username,
          departmentId: department_id,
          employeeSource: 'user',
        })),
        currencies: [
          { code: 'CNY', name: '人民币' },
          { code: 'USD', name: '美元' },
        ],
        baseCurrency: 'CNY',
      };
    },
    financeCache.TTL.ENTRY_OPTIONS
  );
}

module.exports = { getEntryOptions };
