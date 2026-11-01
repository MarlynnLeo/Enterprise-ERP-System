'use strict';

// Compatibility entry point: all 13 domains use real API/model lifecycle
// evidence, including salary and cash GL checks.
// node scripts/audit-13-finance-modules.js --database erp_finance_audit_test_YYYYMMDD_name --write
const audit = require('./test-finance-e2e-closure');
module.exports = audit;
if (require.main === module) audit.cli();
