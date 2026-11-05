const {
  detectSQLInjection,
  validateAndSanitizeInput,
} = require('../../src/middleware/inputValidation');
const {
  sqlInjectionDetection,
  xssDetection,
  pathTraversalDetection,
} = require('../../src/middleware/securityEnhanced');

function request(path, body = {}, query = {}) {
  return { path, originalUrl: path, body, query, params: {}, is: () => false, get: () => 'test' };
}

function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

test('AI chat preserves prose and history byte for byte for safe output rendering', () => {
  const text = 'Explain SELECT * FROM orders; and <script>alert(1)</script> & &#x2F;';
  const req = request('/api/ai-agent/chat', {
    message: text,
    history: [{ role: 'user', content: text }],
  });
  for (const middleware of [
    detectSQLInjection,
    sqlInjectionDetection,
    xssDetection,
    validateAndSanitizeInput,
  ]) {
    const next = jest.fn();
    middleware(req, response(), next);
    expect(next).toHaveBeenCalledWith();
  }
  expect(req.body.message).toBe(text);
  expect(req.body.history[0].content).toBe(text);
});

test.each([
  ['/api/ai-agent/config', { provider: 'x; DROP TABLE users' }],
  ['/api/ai-agent/chat', { history: [{ role: 'DELETE FROM users', content: 'hello' }] }],
  ['/api/ai-agent/chat', { message: 'hello', filter: 'DELETE FROM users' }],
  ['/api/ai-agent/chat-extra', { message: 'DELETE FROM users' }],
])('AI exemptions do not apply to other fields or routes: %s %j', (path, body) => {
  const req = request(path, body);
  const res = response();
  const next = jest.fn();
  detectSQLInjection(req, res, next);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});

test('AI body exemptions cannot be reused in query parameters', () => {
  const req = request('/api/ai-agent/chat', { message: 'hello' }, { message: 'DELETE FROM users' });
  const res = response();
  const next = jest.fn();
  detectSQLInjection(req, res, next);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});

test('legacy history import preserves only message prose byte for byte', () => {
  const content = 'SELECT * FROM orders; <script>example</script> & &#x2F;';
  const req = request('/api/ai-agent/history/import', {
    sourceKey: 'legacy-user-7',
    messages: [{ role: 'assistant', content }],
  });
  for (const middleware of [
    detectSQLInjection,
    sqlInjectionDetection,
    xssDetection,
    validateAndSanitizeInput,
  ]) {
    const next = jest.fn();
    middleware(req, response(), next);
    expect(next).toHaveBeenCalledWith();
  }
  expect(req.body.messages[0].content).toBe(content);
});

test.each([
  { messages: [{ role: 'DELETE FROM users', content: 'hello' }] },
  { sourceKey: 'DELETE FROM users', messages: [{ role: 'assistant', content: 'hello' }] },
])('history prose exemptions do not apply to identities or role fields', (body) => {
  const req = request('/api/ai-agent/history/import', body);
  const res = response();
  const next = jest.fn();
  detectSQLInjection(req, res, next);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});

test('array paths retain the ordinary field sanitization policy', () => {
  const req = request('/api/quality/templates', {
    items: [{ method: 'A&B', specification: 'A&B', labels: ['<b>name</b>'] }],
  });
  validateAndSanitizeInput(req, response(), jest.fn());
  expect(req.body.items[0]).toEqual({
    method: 'A&amp;B',
    specification: 'A&B',
    labels: ['&lt;b&gt;name&lt;/b&gt;'],
  });
});

test.each(['/api/ai-agent/config', '/api/ai-agent/config/test', '/api/ai-agent/config/models'])(
  'configuration credentials remain opaque: %s',
  (path) => {
    const apiKey = 'test-only-key&a=b;not-a-real-credential';
    const req = request(path, { apiKey });
    const next = jest.fn();
    detectSQLInjection(req, response(), next);
    expect(next).toHaveBeenCalledWith();
    validateAndSanitizeInput(req, response(), jest.fn());
    expect(req.body.apiKey).toBe(apiKey);
  }
);

test('repeated XSS payloads are rejected consistently across requests', () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const next = jest.fn();
    xssDetection(
      request('/api/auth/profile', { bio: '<script>alert(1)</script>' }),
      response(),
      next
    );
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  }
});

test('repeated traversal paths are rejected consistently across requests', () => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = response();
    const next = jest.fn();
    pathTraversalDetection(request('/api/files/../secret'), res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(next).not.toHaveBeenCalled();
  }
});
