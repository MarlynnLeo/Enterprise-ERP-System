'use strict';

const fs = require('node:fs');
const readline = require('node:readline');

const MANIFEST_PREFIX = '-- ERP_BACKUP_MANIFEST: ';
const OBJECT_KINDS = ['TABLE', 'VIEW', 'TRIGGER', 'PROCEDURE', 'FUNCTION', 'EVENT'];
const quoteIdentifier = (value) =>
  String.fromCharCode(96) +
  String(value).replaceAll(String.fromCharCode(96), String.fromCharCode(96).repeat(2)) +
  String.fromCharCode(96);
const invalidSql = (message) => Object.assign(new Error(message), { code: 'BACKUP_SQL_INVALID' });

// One statement is retained at a time. A stored program's internal semicolons
// are preserved by DELIMITER; quotes and comments never terminate a statement.
class BackupSqlParser {
  constructor() {
    this.delimiter = ';';
    this.buffer = '';
    this.quote = null;
    this.blockComment = false;
    this.hasSql = false;
    this.depth = 0;
    this.invalidDepth = false;
    this.noBackslashEscapes = false;
  }

  feed(line) {
    const directive = line.trim().match(/^DELIMITER\s+(\S+)\s*$/i);
    if (directive && !this.quote && !this.blockComment) {
      if (this.hasSql) throw invalidSql('DELIMITER appeared inside an unfinished SQL statement');
      if (directive[1].length > 128) throw invalidSql('SQL delimiter is too long');
      this.delimiter = directive[1];
      return [];
    }
    const statements = [];
    let lineComment = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      const next = line[index + 1];
      if (lineComment) {
        this.buffer += char;
        continue;
      }
      if (this.blockComment) {
        this.buffer += char;
        if (char === '*' && next === '/') {
          this.buffer += next;
          index += 1;
          this.blockComment = false;
        }
        continue;
      }
      if (this.quote) {
        this.buffer += char;
        if (char === '\\' && !this.noBackslashEscapes && next !== undefined) {
          this.buffer += next;
          index += 1;
        } else if (char === this.quote) {
          if (next === this.quote) {
            this.buffer += next;
            index += 1;
          } else {
            this.quote = null;
          }
        }
        continue;
      }
      if (line.startsWith(this.delimiter, index)) {
        const sql = this.buffer.trim();
        if (this.hasSql) {
          statements.push({ sql, balanced: this.depth === 0 && !this.invalidDepth });
          const mode = sql.match(/\bSET\s+(?:SESSION\s+)?SQL_MODE\s*=\s*'([^']*)'\s*$/i);
          if (mode) this.noBackslashEscapes = /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(mode[1]);
        }
        this.buffer = '';
        this.hasSql = false;
        this.depth = 0;
        this.invalidDepth = false;
        index += this.delimiter.length - 1;
      } else if (
        char === '#' ||
        (char === '-' && next === '-' && /\s/.test(line[index + 2] || ' '))
      ) {
        lineComment = true;
        this.buffer += char;
      } else if (char === '/' && next === '*') {
        this.blockComment = true;
        this.hasSql ||= line[index + 2] === '!';
        this.buffer += char + next;
        index += 1;
      } else {
        this.buffer += char;
        if (!/\s/.test(char)) this.hasSql = true;
        if (char === "'" || char === '"' || char.charCodeAt(0) === 96) this.quote = char;
        if (char === '(') this.depth += 1;
        if (char === ')') {
          this.depth -= 1;
          this.invalidDepth ||= this.depth < 0;
        }
      }
    }
    this.buffer += '\n';
    return statements;
  }

  finish() {
    return {
      unterminated: this.hasSql || Boolean(this.quote) || this.blockComment,
      invalid: this.invalidDepth || this.depth !== 0,
    };
  }
}

async function* readBackupStatements(filePath, { onLine, onEnd, strict = true } = {}) {
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const parser = new BackupSqlParser();
  try {
    for await (const line of lines) {
      onLine?.(line);
      for (const statement of parser.feed(line)) {
        if (strict && !statement.balanced)
          throw invalidSql('Backup contains an unbalanced SQL statement');
        yield statement.sql;
      }
    }
    const end = parser.finish();
    onEnd?.(end);
    if (strict && (end.unterminated || end.invalid)) {
      throw invalidSql('Backup contains an unterminated SQL statement');
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

// This lexer records offsets so portable DDL rewriting changes identifiers
// only. Source schema names inside string values and comments stay untouched.
function lexSql(sql, { noBackslashEscapes = false } = {}) {
  const tokens = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (
      char === '#' ||
      (char === '-' && sql[index + 1] === '-' && /\s/.test(sql[index + 2] || ' '))
    ) {
      const end = sql.indexOf('\n', index);
      index = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (char === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end === -1) throw invalidSql('Unterminated SQL comment');
      index = end + 2;
      continue;
    }
    const start = index;
    if (char === "'" || char === '"' || char.charCodeAt(0) === 96) {
      const quote = char;
      const type = char.charCodeAt(0) === 96 ? 'identifier' : 'string';
      let value = '';
      let closed = false;
      index += 1;
      while (index < sql.length) {
        const current = sql[index++];
        if (current === '\\' && !noBackslashEscapes && index < sql.length) {
          value += sql[index++];
        } else if (current === quote) {
          if (sql[index] === quote) {
            value += quote;
            index += 1;
          } else {
            closed = true;
            break;
          }
        } else value += current;
      }
      if (!closed) throw invalidSql('Unterminated SQL quote');
      tokens.push({ type, value, start, end: index });
    } else if (/[A-Za-z0-9_$]/.test(char)) {
      while (index < sql.length && /[A-Za-z0-9_$]/.test(sql[index])) index += 1;
      tokens.push({ type: 'word', value: sql.slice(start, index), start, end: index });
    } else {
      index += 1;
      tokens.push({ type: 'symbol', value: char, start, end: index });
    }
  }
  return tokens;
}

function effectiveSql(sql) {
  return sql.replace(/\/\*!\d*\s*([\s\S]*?)\*\//g, '$1');
}
const upper = (token) => (token?.type === 'word' ? token.value.toUpperCase() : '');
const isIdentifier = (token) => token && ['word', 'identifier'].includes(token.type);

function createObject(sql, options = {}) {
  const tokens = lexSql(effectiveSql(sql), options);
  if (upper(tokens[0]) !== 'CREATE') return null;
  const index = tokens.findIndex(
    (token, position) => position > 0 && OBJECT_KINDS.includes(upper(token))
  );
  if (index < 1) return null;
  let nameIndex = index + 1;
  if (upper(tokens[nameIndex]) === 'IF') nameIndex += 3;
  if (!isIdentifier(tokens[nameIndex])) throw invalidSql('SQL object definition has no name');
  const qualified = tokens[nameIndex + 1]?.value === '.';
  return {
    kind: upper(tokens[index]),
    name: tokens[nameIndex + (qualified ? 2 : 0)]?.value,
    schema: qualified ? tokens[nameIndex].value : null,
    tokens,
    kindIndex: index,
  };
}

function qualifiedReferences(tokens) {
  const references = new Set();
  let depth = 0;
  const fromDepths = new Set();
  const objectKinds = new Set(OBJECT_KINDS);
  const objectLead = new Set(['FROM', 'JOIN', 'INTO', 'REFERENCES', 'CALL', 'UPDATE', 'TABLE']);
  const clauses = new Set([
    'WHERE',
    'GROUP',
    'HAVING',
    'ORDER',
    'LIMIT',
    'UNION',
    'SET',
    'VALUES',
    'RETURN',
  ]);
  const trigger =
    upper(tokens[0]) === 'CREATE' && tokens.some((token) => upper(token) === 'TRIGGER');
  let triggerHeader = trigger;
  function record(index) {
    if (
      isIdentifier(tokens[index]) &&
      tokens[index + 1]?.value === '.' &&
      isIdentifier(tokens[index + 2])
    )
      references.add(index);
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const word = upper(token);
    if (token.value === '(') depth += 1;
    if (token.value === ')') {
      fromDepths.delete(depth);
      depth -= 1;
    }
    if (word === 'FROM') fromDepths.add(depth);
    if (clauses.has(word)) fromDepths.delete(depth);
    if (word === 'FOR' && upper(tokens[index + 1]) === 'EACH') triggerHeader = false;
    if (
      objectLead.has(word) ||
      (objectKinds.has(word) && upper(tokens[0]) === 'CREATE') ||
      (word === 'ON' && triggerHeader)
    ) {
      let next = index + 1;
      if (upper(tokens[next]) === 'IF') next += upper(tokens[next + 1]) === 'NOT' ? 3 : 2;
      record(next);
    }
    if (token.value === ',' && fromDepths.has(depth)) record(index + 1);
    // A qualified stored-function call or database.table.column reference
    // cannot be confused with the usual alias.column expression.
    if (
      isIdentifier(token) &&
      tokens[index + 1]?.value === '.' &&
      isIdentifier(tokens[index + 2]) &&
      (tokens[index + 3]?.value === '(' || tokens[index + 3]?.value === '.')
    )
      record(index);
  }
  return [...references];
}

function assertStatementScope(sql, database, options = {}) {
  const tokens = lexSql(effectiveSql(sql), options);
  const words = tokens.map(upper);
  if (
    words[0] === 'USE' ||
    (['CREATE', 'ALTER', 'DROP'].includes(words[0]) && ['DATABASE', 'SCHEMA'].includes(words[1]))
  ) {
    throw invalidSql('Backup may not select, create, alter or drop a database');
  }
  if (
    words[0] === 'SET' &&
    (words[1] === 'GLOBAL' ||
      words[1] === 'PERSIST' ||
      tokens.some(
        (token, index) =>
          (upper(token) === 'GLOBAL' && tokens[index + 1]?.value === '.') ||
          (upper(token) === 'EVENT_SCHEDULER' && tokens[index + 1]?.value === '=')
      ))
  ) {
    throw invalidSql('Backup may not change global database settings');
  }
  for (const index of qualifiedReferences(tokens)) {
    if (tokens[index].value.toLowerCase() !== String(database).toLowerCase()) {
      throw invalidSql(
        'Backup contains a reference outside the selected database: ' + tokens[index].value
      );
    }
  }
}

function portableObjectSql(sql, database, options = {}) {
  const tokens = lexSql(sql, options);
  const replacements = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (upper(tokens[index]) !== 'DEFINER' || tokens[index + 1]?.value !== '=') continue;
    let last = index + 2;
    if (tokens[last + 1]?.value === '@') last += 2;
    else if (upper(tokens[last]) === 'CURRENT_USER' && tokens[last + 1]?.value === '(') last += 2;
    if (!tokens[last]) throw invalidSql('Invalid SQL definer');
    replacements.push({ start: tokens[index].start, end: tokens[last].end, text: '' });
  }
  for (const index of qualifiedReferences(tokens)) {
    if (tokens[index].value.toLowerCase() !== String(database).toLowerCase()) {
      throw invalidSql(
        'Cannot back up an object referencing another database: ' + tokens[index].value
      );
    }
    replacements.push({ start: tokens[index].start, end: tokens[index + 1].end, text: '' });
  }
  // Dynamic SQL with hard-coded source schema cannot be safely retargeted.
  const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sourceName = String(database);
  const sourceIdentifiers = [
    sourceName,
    quoteIdentifier(sourceName),
    '"' + sourceName.replaceAll('"', '""') + '"',
  ].map(escapePattern);
  const dynamicSourceSchema = new RegExp(
    '(?:^|[^A-Za-z0-9_$])(?:' + sourceIdentifiers.join('|') + ')\\s*\\.',
    'i'
  );
  if (
    tokens.some((token) => upper(token) === 'PREPARE') &&
    tokens.some((token) => token.type === 'string' && dynamicSourceSchema.test(token.value))
  ) {
    throw invalidSql('Cannot safely retarget dynamic SQL containing the source database');
  }
  let result = sql;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, replacement.start) + replacement.text + result.slice(replacement.end);
  }
  return result.trim().replace(/;\s*$/, '');
}

function disableEventSql(sql, options = {}) {
  const object = createObject(sql, options);
  if (object?.kind !== 'EVENT') return sql;
  const doIndex = object.tokens.findIndex((token) => upper(token) === 'DO');
  if (doIndex === -1) throw invalidSql('Event definition has no DO clause');
  const header = object.tokens.slice(0, doIndex);
  const statusIndex = header.findIndex((token) => ['ENABLE', 'DISABLE'].includes(upper(token)));
  if (statusIndex === -1) {
    const commentIndex = header.findIndex((token) => upper(token) === 'COMMENT');
    const insertAt = object.tokens[commentIndex === -1 ? doIndex : commentIndex].start;
    return sql.slice(0, insertAt) + 'DISABLE ' + sql.slice(insertAt);
  }
  let last = statusIndex;
  if (upper(header[last + 1]) === 'ON' && upper(header[last + 2]) === 'SLAVE') last += 2;
  return sql.slice(0, header[statusIndex].start) + 'DISABLE' + sql.slice(header[last].end);
}

async function scanBackupSql(filePath) {
  let noBackslashEscapes = false;
  let foreignKeyChecks;
  const scan = {
    lineCount: 0,
    statementCount: 0,
    tableCount: 0,
    insertCount: 0,
    viewCount: 0,
    triggerCount: 0,
    procedureCount: 0,
    functionCount: 0,
    eventCount: 0,
    hasForeignKeyOff: false,
    hasForeignKeyOn: false,
    hasInvalidStatement: false,
    hasUnterminatedStatement: false,
    manifest: null,
    manifestMatches: true,
    restoreGuardsInOrder: true,
    objectNames: Object.fromEntries(OBJECT_KINDS.map((kind) => [kind, []])),
  };
  try {
    for await (const sql of readBackupStatements(filePath, {
      strict: true,
      onLine(line) {
        scan.lineCount += 1;
        if (line.startsWith(MANIFEST_PREFIX)) {
          if (scan.manifest) throw invalidSql('Backup contains duplicate manifests');
          scan.manifest = JSON.parse(line.slice(MANIFEST_PREFIX.length));
        }
      },
      onEnd(end) {
        scan.hasUnterminatedStatement = end.unterminated;
        scan.hasInvalidStatement ||= end.invalid;
      },
    })) {
      scan.statementCount += 1;
      const plain = effectiveSql(sql);
      const options = { noBackslashEscapes };
      const tokens = lexSql(plain, options);
      const normalized = tokens
        .map((token) => (token.type === 'word' ? token.value.toUpperCase() : token.value))
        .join(' ');
      if (/^SET (?:SESSION )?FOREIGN_KEY_CHECKS = 0$/.test(normalized)) {
        scan.hasForeignKeyOff = true;
        foreignKeyChecks = false;
      }
      if (/^SET (?:SESSION )?FOREIGN_KEY_CHECKS = 1$/.test(normalized)) {
        scan.hasForeignKeyOn = true;
        foreignKeyChecks = true;
      }
      const insert = upper(tokens[0]) === 'INSERT' && upper(tokens[1]) === 'INTO';
      if (insert) scan.insertCount += 1;
      const object = createObject(sql, options);
      if ((object || insert) && foreignKeyChecks !== false) scan.restoreGuardsInOrder = false;
      if (object) {
        scan[object.kind.toLowerCase() + 'Count'] += 1;
        scan.objectNames[object.kind].push(object.name);
      }
      const mode = tokens.findIndex((token) => upper(token) === 'SQL_MODE');
      if (upper(tokens[0]) === 'SET' && mode >= 0 && tokens[mode + 2]?.type === 'string') {
        noBackslashEscapes = /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(tokens[mode + 2].value);
      }
    }
  } catch (error) {
    scan.hasInvalidStatement = true;
    scan.parseError = error.message;
  }
  scan.restoreGuardsInOrder &&= foreignKeyChecks === true;
  if (scan.manifest) {
    const manifest = scan.manifest;
    scan.manifestMatches =
      manifest.formatVersion === 2 &&
      typeof manifest.sourceDatabase === 'string' &&
      OBJECT_KINDS.every((kind) => {
        const expected = manifest.objects?.[kind];
        const actual = scan.objectNames[kind];
        return (
          Array.isArray(expected) &&
          expected.every((object) => typeof object.name === 'string' && object.name) &&
          new Set(expected.map((object) => object.name)).size === expected.length &&
          expected.length === actual.length &&
          expected.every((object) => actual.includes(object.name)) &&
          (kind !== 'TABLE' ||
            expected.every((object) => Number.isSafeInteger(object.rows) && object.rows >= 0))
        );
      });
  }
  return scan;
}

module.exports = {
  MANIFEST_PREFIX,
  OBJECT_KINDS,
  BackupSqlParser,
  quoteIdentifier,
  lexSql,
  readBackupStatements,
  scanBackupSql,
  createObject,
  assertStatementScope,
  portableObjectSql,
  disableEventSql,
};
