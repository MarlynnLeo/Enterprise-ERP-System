'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DATABASE, dbConfig, requireBackend, evidenceDir } = require('./config.cjs');
const { prepareManufacturingFixture, prepareIncomingFixture } = require('./manufacturing-fixture.cjs');
const { prepareFinanceFixture } = require('./finance-fixture.cjs');

async function main() {
  const fixturePath = path.join(evidenceDir, 'fixture.private.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  assert.equal(fixture.database, DATABASE);
  const manufacturingPath = path.join(evidenceDir, 'manufacturing-fixture.json');
  const financePath = path.join(evidenceDir, 'finance-fixture.json');
  const db = await requireBackend('mysql2/promise').createConnection(dbConfig);
  try {
    const [[identity]] = await db.query('SELECT DATABASE() AS name');
    assert.equal(identity.name, DATABASE);
    if (!fs.existsSync(manufacturingPath)) {
      const manufacturing = await prepareManufacturingFixture(db, fixture);
      manufacturing.incoming = await prepareIncomingFixture(db, fixture);
      fs.writeFileSync(manufacturingPath, JSON.stringify(manufacturing, null, 2), { flag: 'wx' });
    }
    if (!fs.existsSync(financePath)) {
      const finance = await prepareFinanceFixture(db, fixture);
      fs.writeFileSync(financePath, JSON.stringify(finance, null, 2), { flag: 'wx' });
    }
    console.log(JSON.stringify({ database: DATABASE, manufacturing: manufacturingPath, finance: financePath }));
  } finally { await db.end(); }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
