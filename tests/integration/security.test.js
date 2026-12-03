/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Integration tests for HTTP security headers using Supertest.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const path = require('node:path');
const request = require('supertest');

const { app, safeMode } = require('../../app.js');

/** Unauthorized external domains that must not appear in CSP (we rely on local builds). */
const UNAUTHORIZED_CSP_DOMAINS = [
  'cdn.tailwindcss.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
];

const mainRoutes = [
  { method: 'get', path: '/' },
  { method: 'get', path: '/status' },
  { method: 'get', path: '/auth/login' },
  { method: 'get', path: '/terms' },
  { method: 'get', path: '/privacy' },
];

describe('Security headers (integration)', () => {
  beforeAll(() => {
    if (safeMode) {
      console.warn('Security header tests skipped: app in safe mode (invalid env).');
    }
  });

  describe('GET / (root)', () => {
    it('returns DENY for X-Frame-Options, present CSP, and no unauthorized external domains in CSP', async () => {
      if (safeMode) return;
      const res = await request(app).get('/').expect((r) => r);

      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['x-frame-options']).toMatch(/DENY/i);

      const csp = res.headers['content-security-policy'];
      expect(csp).toBeDefined();
      expect(typeof csp).toBe('string');
      expect(csp.length).toBeGreaterThan(0);

      for (const domain of UNAUTHORIZED_CSP_DOMAINS) {
        const escaped = domain.replace(/\./g, '\\.');
        expect(csp, `CSP must not contain ${domain}; we rely on local builds`).not.toMatch(new RegExp(escaped, 'i'));
      }
    });
  });

  describe('Content-Security-Policy', () => {
    mainRoutes.forEach(({ method, path: routePath }) => {
      it(`CSP header is present on ${method.toUpperCase()} ${routePath}`, async () => {
        if (safeMode) return;
        const res = await request(app)[method](routePath).expect(res => res);
        const csp = res.headers['content-security-policy'];
        expect(csp).toBeDefined();
        expect(typeof csp).toBe('string');
        expect(csp.length).toBeGreaterThan(0);
      });

      it(`CSP does NOT contain cdn.tailwindcss.com on ${method.toUpperCase()} ${routePath}`, async () => {
        if (safeMode) return;
        const res = await request(app)[method](routePath).expect(res => res);
        const csp = res.headers['content-security-policy'] || '';
        expect(csp).not.toMatch(/cdn\.tailwindcss\.com/);
      });

      it(`CSP does NOT contain cdn.jsdelivr.net on ${method.toUpperCase()} ${routePath}`, async () => {
        if (safeMode) return;
        const res = await request(app)[method](routePath).expect(res => res);
        const csp = res.headers['content-security-policy'] || '';
        expect(csp).not.toMatch(/cdn\.jsdelivr\.net/);
      });
    });
  });

  describe('X-Frame-Options', () => {
    mainRoutes.forEach(({ method, path: routePath }) => {
      it(`X-Frame-Options is DENY on ${method.toUpperCase()} ${routePath}`, async () => {
        if (safeMode) return;
        const res = await request(app)[method](routePath).expect(res => res);
        const value = res.headers['x-frame-options'];
        expect(value).toBeDefined();
        expect(value).toMatch(/DENY/i);
      });
    });
  });

  describe('X-Content-Type-Options', () => {
    mainRoutes.forEach(({ method, path: routePath }) => {
      it(`X-Content-Type-Options is nosniff on ${method.toUpperCase()} ${routePath}`, async () => {
        if (safeMode) return;
        const res = await request(app)[method](routePath).expect(res => res);
        const value = res.headers['x-content-type-options'];
        expect(value).toBeDefined();
        expect(value).toMatch(/nosniff/i);
      });
    });
  });
});
