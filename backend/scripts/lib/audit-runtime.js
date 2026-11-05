'use strict';

const assert = require('node:assert/strict');

function createAuditStep(onPass, onFail) {
  return async function step(name, run) {
    try {
      const detail = await run();
      onPass(name, typeof detail === 'string' ? detail : detail != null ? String(detail) : '');
      return detail;
    } catch (error) {
      onFail(name, error.message || String(error));
      return null;
    }
  };
}

function createAuditFinisher(readResults, close, { failureHeading = '失败项:' } = {}) {
  return async function finish() {
    const { pass, fail, results } = readResults();
    console.log(`\n========== 结果 PASS ${pass} / FAIL ${fail} ==========\n`);
    if (readResults().fail) {
      if (failureHeading) console.log(failureHeading);
      results
        .filter((item) => item.status === 'FAIL')
        .forEach((item) => console.log(` - ${item.name}: ${item.detail}`));
    }
    try {
      await close();
    } catch {
      /* The caller still exits with its original audit result if closing fails. */
    }
    process.exit(readResults().fail ? 1 : 0);
  };
}

function createEventually(defaultTimeout) {
  return async function eventually(read, predicate, label, timeout = defaultTimeout) {
    let value;
    const deadline = Date.now() + timeout;
    do {
      value = await read();
      if (predicate(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    assert.fail(`${label}: ${JSON.stringify(value)}`);
  };
}

function createHttpMatcher(requestEvidence, dataOf) {
  return function http(response, expected = 200) {
    const statuses = Array.isArray(expected) ? expected : [expected];
    const entry = requestEvidence.get(response);
    if (entry) entry.expectedStatuses = statuses;
    assert.ok(
      statuses.includes(response.status),
      `预期 HTTP ${statuses}，实际 ${response.status}: ${JSON.stringify(response.body)}`
    );
    return dataOf(response);
  };
}

function waitForChild(child) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`MySQL utility failed (${code}): ${stderr}`))
    );
  });
}

module.exports = {
  createAuditStep,
  createAuditFinisher,
  createEventually,
  createHttpMatcher,
  waitForChild,
};
