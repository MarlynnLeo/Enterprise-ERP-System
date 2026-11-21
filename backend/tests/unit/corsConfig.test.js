/* global afterEach, beforeEach, describe, expect, test */

const { createCorsOptions, isOriginAllowed } = require('../../src/config/cors');
const express = require('express');
const cors = require('cors');
const request = require('supertest');

const originalNodeEnv = process.env.NODE_ENV;
const originalAllowedOrigins = process.env.ALLOWED_ORIGINS;
const originalAllowPrivateInProd = process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS;

describe('cors config', () => {
  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    if (originalAllowedOrigins === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = originalAllowedOrigins;
    }
    if (originalAllowPrivateInProd === undefined) {
      delete process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS;
    } else {
      process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS = originalAllowPrivateInProd;
    }
  });

  test('allows same-origin requests without Origin but rejects unknown production origins', () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOWED_ORIGINS = 'https://erp.example.com';

    // 审计加固：生产环境拒绝无 Origin 的跨域请求，防止 CORS 绕过
    // Same-origin and health-check requests do not carry Origin; explicit
    // origins still must be present in the production allow-list.
    expect(isOriginAllowed(undefined)).toBe(true);
    expect(isOriginAllowed('https://erp.example.com')).toBe(true);
    expect(isOriginAllowed('https://evil.example.com')).toBe(false);
  });

  test('allows requests without Origin in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.ALLOWED_ORIGINS = 'https://erp.example.com';

    expect(isOriginAllowed(undefined)).toBe(true);
    expect(isOriginAllowed('https://erp.example.com')).toBe(true);
    expect(isOriginAllowed('http://localhost:3000')).toBe(true);
    expect(isOriginAllowed('https://evil.example.com')).toBe(false);
  });

  test('permits the analysis deadline header in a browser preflight', async () => {
    process.env.NODE_ENV = 'development';
    const app = express();
    app.use(cors(createCorsOptions()));
    const response = await request(app)
      .options('/api/finance/budget/ai/recommendation')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization,x-ai-timeout-ms');
    expect(response.status).toBe(204);
    const allowed = response.headers['access-control-allow-headers'].toLowerCase().split(',');
    expect(allowed).toContain('x-ai-timeout-ms');
    expect(allowed).toContain('authorization');
  });

  test('rejects all origins in production when ALLOWED_ORIGINS not set', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOWED_ORIGINS;

    expect(isOriginAllowed(undefined)).toBe(false);
    expect(isOriginAllowed('https://any.example.com')).toBe(false);
  });

  describe('production strict origin policy vs opt-in private network origins', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOWED_ORIGINS = 'https://erp.example.com,http://192.168.1.251:18081';
      delete process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS;
    });

    test('allows explicitly listed LAN origin and rejects unlisted RFC1918 origins by default', () => {
      expect(isOriginAllowed('http://192.168.1.251:18081')).toBe(true);
      expect(isOriginAllowed('https://10.0.0.2')).toBe(false);
      expect(isOriginAllowed('http://172.16.0.1:8080')).toBe(false);
      expect(isOriginAllowed('http://172.31.255.254')).toBe(false);
    });

    test('allows RFC1918 origins in production only when CORS_ALLOW_PRIVATE_NETWORK_ORIGINS=true', () => {
      process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS = 'true';
      expect(isOriginAllowed('https://10.0.0.2')).toBe(true);
      expect(isOriginAllowed('http://172.16.0.1:8080')).toBe(true);
      expect(isOriginAllowed('http://172.31.255.254')).toBe(true);
      expect(isOriginAllowed('http://127.0.0.1:5173')).toBe(false);
      expect(isOriginAllowed('https://192.168.evil.example')).toBe(false);
    });
  });

  describe.each(['production', 'development'])('%s private network spoof protection', (environment) => {
    beforeEach(() => {
      process.env.NODE_ENV = environment;
      process.env.ALLOWED_ORIGINS = 'https://erp.example.com';
      delete process.env.CORS_ALLOW_PRIVATE_NETWORK_ORIGINS;
    });

    test.each([
      'http://192.168.1.251:18081',
      'https://10.0.0.2',
      'http://172.16.0.1:8080',
      'http://172.31.255.254',
    ])('allows valid LAN origin %s in development and blocks unlisted ones in production', (origin) => {
      expect(isOriginAllowed(origin)).toBe(environment !== 'production');
    });

    test.each(['http://127.0.0.1:5173', 'http://localhost:5173'])(
      'restricts loopback dev origin %s in production while allowing it in development',
      (origin) => {
        expect(isOriginAllowed(origin)).toBe(environment !== 'production');
      }
    );

    test.each([
      'https://192.168.evil.example',
      'https://10.attacker.example',
      'https://172.16.attacker.example',
      'https://192.168.1.1.attacker.example',
      'https://192.168.1.1@attacker.example',
      'https://user@192.168.1.1',
      'https://192.168.1.1/path',
      'https://192.168.1.1?query=1',
      'https://192.168.1.1#fragment',
      'https://192.168.999.1',
      'http://172.15.0.1',
      'http://172.32.0.1',
      'http://11.0.0.1',
      'null',
    ])('rejects spoofed and invalid origins: %s', (origin) => {
      expect(isOriginAllowed(origin)).toBe(false);
    });
  });
});
