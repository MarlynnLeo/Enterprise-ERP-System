'use strict';

const crypto = require('node:crypto');
const mysql = require('mysql2');
const {
  quoteIdentifier,
  portableObjectSql,
  disableEventSql,
  OBJECT_KINDS,
} = require('../../utils/backupSql');

const DEFINITION_KEYS = {
  VIEW: 'Create View',
  TRIGGER: 'SQL Original Statement',
  PROCEDURE: 'Create Procedure',
  FUNCTION: 'Create Function',
  EVENT: 'Create Event',
};

async function readObjectInventory(connection) {
  const [[session]] = await connection.query(
    'SELECT DATABASE() AS database_name, @@SESSION.sql_mode AS sql_mode, @@SESSION.time_zone AS time_zone'
  );
  if (!session?.database_name) throw new Error('Backup connection has no selected database');
  const [[schema]] = await connection.query(
    'SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation ' +
      'FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()'
  );
  const [tables] = await connection.query(
    'SELECT TABLE_NAME AS table_name, ENGINE AS engine FROM information_schema.TABLES ' +
      "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME"
  );
  const [views] = await connection.query(
    'SELECT TABLE_NAME AS object_name FROM information_schema.VIEWS ' +
      'WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME'
  );
  const [triggers] = await connection.query(
    'SELECT TRIGGER_NAME AS object_name, EVENT_OBJECT_TABLE AS table_name, ' +
      'ACTION_TIMING AS timing, EVENT_MANIPULATION AS event, ACTION_ORDER AS action_order ' +
      'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ' +
      'ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER'
  );
  const [routines] = await connection.query(
    'SELECT ROUTINE_NAME AS object_name, ROUTINE_TYPE AS object_type ' +
      'FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ' +
      'ORDER BY ROUTINE_TYPE, ROUTINE_NAME'
  );
  const [events] = await connection.query(
    'SELECT EVENT_NAME AS object_name, STATUS AS source_status ' +
      'FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE() ORDER BY EVENT_NAME'
  );
  const dependencies = [];
  if (views.length) {
    const [usage] = await connection.query(
      'SELECT VIEW_NAME AS view_name, TABLE_NAME AS table_name, TABLE_SCHEMA AS table_schema ' +
        'FROM information_schema.VIEW_TABLE_USAGE WHERE VIEW_SCHEMA = DATABASE() ' +
        'ORDER BY VIEW_NAME, TABLE_SCHEMA, TABLE_NAME'
    );
    dependencies.push(...usage);
    if (usage.some((row) => row.table_schema !== session.database_name)) {
      throw new Error('Cannot back up a view referencing another database');
    }
  }
  return { session, schema, tables, views, triggers, routines, events, dependencies };
}

function orderViews(views, dependencies) {
  const pending = new Map(views.map((view) => [view.name, view]));
  const ordered = [];
  while (pending.size) {
    const ready = [...pending.values()].filter(
      (view) =>
        !dependencies.some((edge) => edge.view_name === view.name && pending.has(edge.table_name))
    );
    if (!ready.length) throw new Error('Backup contains a cycle in view dependencies');
    for (const view of ready) {
      ordered.push(view);
      pending.delete(view.name);
    }
  }
  return ordered;
}

async function captureSchemaObjects(connection, { lockViews = false } = {}) {
  const inventory = await readObjectInventory(connection);
  if (lockViews) {
    for (const view of inventory.views) {
      await connection.query('SELECT 1 FROM ' + quoteIdentifier(view.object_name) + ' LIMIT 0');
    }
  }
  const objects = [];
  const definitions = [
    ...inventory.routines.map((row) => ({ ...row, kind: row.object_type })),
    ...inventory.views.map((row) => ({ ...row, kind: 'VIEW' })),
    ...inventory.triggers.map((row) => ({ ...row, kind: 'TRIGGER' })),
    ...inventory.events.map((row) => ({ ...row, kind: 'EVENT' })),
  ];
  for (const definition of definitions) {
    if (!DEFINITION_KEYS[definition.kind]) throw new Error('Unsupported database object type');
    const [[row]] = await connection.query(
      'SHOW CREATE ' + definition.kind + ' ' + quoteIdentifier(definition.object_name)
    );
    const original = row?.[DEFINITION_KEYS[definition.kind]];
    if (typeof original !== 'string' || !original.trim()) {
      const privilegeHint =
        definition.kind === 'FUNCTION' || definition.kind === 'PROCEDURE'
          ? ' (check MySQL SHOW_ROUTINE or SELECT privilege for the backup user)'
          : '';
      throw new Error(
        'Cannot read complete ' +
          definition.kind +
          ' definition: ' +
          definition.object_name +
          privilegeHint
      );
    }
    const sqlMode = row.sql_mode ?? inventory.session.sql_mode ?? '';
    let sql = portableObjectSql(original, inventory.session.database_name, {
      noBackslashEscapes: /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(sqlMode),
    });
    if (definition.kind === 'EVENT')
      sql = disableEventSql(sql, {
        noBackslashEscapes: /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(sqlMode),
      });
    const object = {
      kind: definition.kind,
      name: definition.object_name,
      sql,
      sqlMode,
      timeZone: row.time_zone ?? inventory.session.time_zone ?? 'SYSTEM',
      collation: row.collation_connection || null,
      sourceStatus: definition.source_status || null,
      tableName: definition.table_name || null,
      actionOrder: definition.action_order ?? null,
    };
    object.definitionChecksum = crypto
      .createHash('sha256')
      .update(JSON.stringify(object))
      .digest('hex');
    objects.push(object);
  }
  const ordered = [
    ...objects.filter((object) => ['FUNCTION', 'PROCEDURE'].includes(object.kind)),
    ...orderViews(
      objects.filter((object) => object.kind === 'VIEW'),
      inventory.dependencies
    ),
    ...objects.filter((object) => ['TRIGGER', 'EVENT'].includes(object.kind)),
  ];
  return {
    database: inventory.session.database_name,
    charset: inventory.schema?.charset,
    collation: inventory.schema?.collation,
    timeZone: inventory.session.time_zone || 'SYSTEM',
    tableNames: inventory.tables.map((table) => table.table_name),
    objects: ordered,
    fingerprint: crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          database: inventory.session.database_name,
          schema: inventory.schema,
          tables: inventory.tables,
          objects: ordered,
          dependencies: inventory.dependencies,
        })
      )
      .digest('hex'),
  };
}

async function writeSchemaObjects(stream, snapshot, writeLine) {
  for (const object of snapshot.objects) {
    await writeLine(stream, 'SET SESSION SQL_MODE=' + mysql.escape(object.sqlMode) + ';');
    await writeLine(stream, 'SET SESSION time_zone=' + mysql.escape(object.timeZone) + ';');
    if (object.collation) {
      await writeLine(
        stream,
        'SET SESSION collation_connection=' + mysql.escape(object.collation) + ';'
      );
    }
    await writeLine(
      stream,
      'DROP ' + object.kind + ' IF EXISTS ' + quoteIdentifier(object.name) + ';'
    );
    // Select a delimiter absent even inside values, so native mysql and the
    // streaming offline reader both preserve the entire stored-program body.
    let delimiter = '$ERP$';
    while (object.sql.includes(delimiter))
      delimiter = '$ERP_' + crypto.randomBytes(8).toString('hex') + '$';
    await writeLine(stream, 'DELIMITER ' + delimiter);
    await writeLine(stream, object.sql + delimiter);
    await writeLine(stream, 'DELIMITER ;');
    await writeLine(stream);
  }
}

function buildBackupManifest(snapshot, tables) {
  const objects = Object.fromEntries(OBJECT_KINDS.map((kind) => [kind, []]));
  objects.TABLE = tables;
  for (const object of snapshot.objects) {
    objects[object.kind].push({
      name: object.name,
      definitionChecksum: object.definitionChecksum,
      ...(object.kind === 'EVENT'
        ? { sourceStatus: object.sourceStatus, restoredStatus: 'DISABLED' }
        : {}),
    });
  }
  return {
    formatVersion: 2,
    sourceDatabase: snapshot.database,
    schemaCharset: snapshot.charset,
    schemaCollation: snapshot.collation,
    objects,
  };
}

module.exports = { captureSchemaObjects, writeSchemaObjects, buildBackupManifest };
