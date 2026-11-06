const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  quoteIdentifier: q,
  readBackupStatements,
  scanBackupSql,
  portableObjectSql,
  assertStatementScope,
  disableEventSql,
  MANIFEST_PREFIX,
  OBJECT_KINDS,
} = require('../../src/utils/backupSql');

describe('backup SQL preserves stored programs and recovery boundaries', () => {
  let directory;
  function file(content) {
    const destination = path.join(directory, 'sample.sql');
    fs.writeFileSync(destination, content);
    return destination;
  }
  async function statements(content) {
    const result = [];
    for await (const sql of readBackupStatements(file(content))) result.push(sql);
    return result;
  }
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-backup-sql-'));
  });
  afterEach(() => {
    const relative = path.relative(os.tmpdir(), directory);
    if (
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      !relative.startsWith('erp-backup-sql-')
    )
      throw new Error('Unsafe cleanup path');
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('keeps a multi-statement routine, literal delimiters and comments in one query', async () => {
    const routine = [
      'CREATE PROCEDURE ' + q('p') + '()',
      'BEGIN',
      '  -- internal ; and $$ are comments',
      '  INSERT INTO ' + q('sample') + " VALUES (1, 'a; $$ ''quote''');",
      '  /* $$ ; */ UPDATE ' + q('sample') + " SET note = 'b;';",
      'END',
    ].join('\n');
    const parsed = await statements(
      [
        '-- header with a ;',
        'SET FOREIGN_KEY_CHECKS=0;',
        'CREATE TABLE ' + q('sample') + ' (id int, note text);',
        'INSERT INTO ' + q('sample') + " VALUES (2, 'line\\n;\\'quote');",
        'DELIMITER $$',
        routine + '$$',
        'DELIMITER ;',
        'SET FOREIGN_KEY_CHECKS=1;',
      ].join('\n')
    );
    expect(parsed).toHaveLength(5);
    expect(parsed[3]).toBe(routine);
    expect(parsed[2]).toContain("'line\\n;\\'quote'");
    expect(parsed.some((sql) => /^DELIMITER/.test(sql))).toBe(false);
  });

  test('handles multiple statements on one line and quoted identifiers containing semicolons', async () => {
    const parsed = await statements(
      'CREATE TABLE ' +
        q('semi;colon') +
        ' (id int); INSERT INTO ' +
        q('semi;colon') +
        ' VALUES (1);'
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toContain(q('semi;colon'));
  });

  test('honors NO_BACKSLASH_ESCAPES for stored-program literals', async () => {
    const literal = "'ends" + String.fromCharCode(92) + "'";
    const parsed = await statements(
      [
        "SET SESSION SQL_MODE='NO_BACKSLASH_ESCAPES';",
        'DELIMITER $$',
        'CREATE PROCEDURE p() BEGIN SELECT ' + literal + '; END$$',
        'DELIMITER ;',
        'SET FOREIGN_KEY_CHECKS=1;',
      ].join('\n')
    );
    expect(parsed).toHaveLength(3);
    expect(parsed[1]).toContain(literal);
  });

  test.each([
    'CREATE TABLE sample (id int',
    "INSERT INTO sample VALUES ('unfinished);",
    'CREATE TABLE sample (id int));',
    '/* unfinished comment',
    'CREATE TABLE sample (id int)\nDELIMITER $$',
  ])('rejects malformed SQL before recovery: %s', async (sql) => {
    await expect(statements(sql)).rejects.toThrow();
  });

  test('rewrites schema identifiers while preserving aliases, comments and values', () => {
    const source =
      'CREATE DEFINER=' +
      q('old_user') +
      '@' +
      q('localhost') +
      ' SQL SECURITY DEFINER VIEW ' +
      q('mes') +
      '.' +
      q('v') +
      ' AS SELECT ' +
      q('mes') +
      '.' +
      q('items') +
      '.' +
      q('id') +
      ", mes.label, 'mes.items', 'DEFINER=untouched' FROM " +
      q('mes') +
      '.' +
      q('items') +
      ' AS mes /* mes.items */';
    const result = portableObjectSql(source, 'mes');
    expect(result).not.toContain(q('old_user'));
    expect(result).not.toContain(q('mes') + '.');
    expect(result).toContain("mes.label, 'mes.items', 'DEFINER=untouched'");
    expect(result).toContain('SQL SECURITY DEFINER VIEW ' + q('v'));
    expect(result).toContain('/* mes.items */');
    expect(() => assertStatementScope(result, 'erp_test_restore')).not.toThrow();
  });

  test('preserves OLD and NEW trigger row aliases', () => {
    const sql =
      'CREATE TRIGGER t BEFORE UPDATE ON ' +
      q('mes') +
      '.' +
      q('items') +
      ' FOR EACH ROW BEGIN SET NEW.quantity = OLD.quantity; END';
    const result = portableObjectSql(sql, 'mes');
    expect(result).toContain('SET NEW.quantity = OLD.quantity');
    expect(() => assertStatementScope(result, 'erp_test_restore')).not.toThrow();
  });

  test.each([
    'INSERT INTO mes.items VALUES (1)',
    'CREATE VIEW v AS SELECT * FROM erp_test_restore.items a, mes.items b',
    'CREATE PROCEDURE p() BEGIN UPDATE mes.items SET id=1; END',
    'CREATE FUNCTION f() RETURNS INT RETURN mes.other_function()',
    'USE mes',
    'DROP DATABASE mes',
    'SET GLOBAL event_scheduler=ON',
  ])('blocks references or settings outside the confirmed target: %s', (sql) => {
    expect(() => assertStatementScope(sql, 'erp_test_restore')).toThrow();
  });

  test('does not accept a partial cross-database object as a complete backup', () => {
    expect(() => portableObjectSql('CREATE VIEW v AS SELECT * FROM other_db.items', 'mes')).toThrow(
      'another database'
    );
  });

  test.each([
    'mes.items',
    'MES . items',
    q('mes') + '.' + q('items'),
    q('MeS') + ' \n . items',
    '"mes" . "items"',
  ])('rejects a prepared statement containing source schema %s', (reference) => {
    const sql =
      "CREATE PROCEDURE p() BEGIN SET @s = 'SELECT * FROM " +
      reference +
      "'; PREPARE stmt FROM @s; END";
    expect(() => portableObjectSql(sql, 'mes')).toThrow('Cannot safely retarget dynamic SQL');
  });

  test('leaves ordinary schema text and unqualified dynamic SQL unchanged', () => {
    const literal = "CREATE PROCEDURE p() BEGIN SELECT 'mes.items', '" + q('mes') + ".items'; END";
    expect(portableObjectSql(literal, 'mes')).toBe(literal);
    const prepared =
      "CREATE PROCEDURE p() BEGIN SET @s = 'SELECT * FROM othermes.items'; PREPARE stmt FROM @s; END";
    expect(portableObjectSql(prepared, 'mes')).toBe(prepared);
  });

  test.each(['ENABLE', 'DISABLE ON SLAVE', ''])(
    'keeps recovered event %s disabled without changing body text',
    (status) => {
      const source =
        'CREATE EVENT e ON SCHEDULE EVERY 1 DAY ' +
        status +
        " COMMENT 'ENABLE' DO INSERT INTO sample VALUES ('ENABLE')";
      const disabled = disableEventSql(source);
      expect(disabled).toContain("DISABLE COMMENT 'ENABLE' DO");
      expect(disabled).toContain("VALUES ('ENABLE')");
      expect(disabled).not.toContain('DISABLE ON SLAVE');
    }
  );

  test('matches new object manifests and reports missing trigger definitions', async () => {
    const objects = Object.fromEntries(OBJECT_KINDS.map((kind) => [kind, []]));
    objects.TABLE = [{ name: 'sample', rows: 1 }];
    objects.VIEW = [{ name: 'v' }];
    const manifest = { formatVersion: 2, sourceDatabase: 'erp_test_source', objects };
    const serialized = JSON.stringify(manifest);
    const content = [
      'SET FOREIGN_KEY_CHECKS=0;',
      'CREATE TABLE sample (id int);',
      'CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW v AS SELECT id FROM sample;',
      MANIFEST_PREFIX + serialized,
      'SET FOREIGN_KEY_CHECKS=1;',
    ].join('\n');
    let scan = await scanBackupSql(file(content));
    expect(scan.manifestMatches).toBe(true);
    expect(scan.viewCount).toBe(1);
    objects.TRIGGER = [{ name: 'missing' }];
    scan = await scanBackupSql(
      file(content.replace(serialized, JSON.stringify({ ...manifest, objects })))
    );
    expect(scan.manifestMatches).toBe(false);
  });
});
