'use strict';

const assert = require('node:assert/strict');
const { Transform } = require('node:stream');

/** The source decodes UTF-8; each returned stream owns its pending line. */
function createSqlDumpRewriter(from, to) {
  let pending = '';
  const rewriteDdl = (line) => {
    if (/^INSERT INTO /i.test(line)) return line;
    assert(!/^USE /i.test(line), 'Unexpected database selector in table-only dump');
    assert(!/^CREATE DATABASE /i.test(line), 'Unexpected database creation in table-only dump');
    return line.split(from).join(to);
  };
  return new Transform({
    decodeStrings: false,
    transform(chunk, encoding, callback) {
      try {
        pending += chunk;
        let index;
        while ((index = pending.indexOf('\n')) !== -1) {
          this.push(rewriteDdl(pending.slice(0, index + 1)));
          pending = pending.slice(index + 1);
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      try {
        this.push(rewriteDdl(pending));
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}

module.exports = { createSqlDumpRewriter };
