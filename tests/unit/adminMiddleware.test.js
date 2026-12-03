/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Unit tests for the Admin Guard middleware (isAdmin).
 * Run with: npm run test:vitest (vitest provides describe, it, expect, vi as globals).
 */

const { isAdmin } = require('../../src/middleware/adminMiddleware.js');

function createMocks(overrides = {}) {
  const req = {
    user: null,
    session: {},
    ...overrides.req,
  };
  const res = {
    redirect: vi.fn(function redirect(...args) {
      return this;
    }),
    ...overrides.res,
  };
  const next = vi.fn();
  return { req, res, next };
}

describe('isAdmin (Admin Guard)', () => {
  describe('Scenario 1: req.user is undefined', () => {
    it('expects res.redirect("/auth/login")', () => {
      const { req, res, next } = createMocks();
      req.user = undefined;

      isAdmin(req, res, next);

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/auth/login');
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('Scenario 2: req.user.role is "user"', () => {
    it('expects res.redirect("/auth/dashboard")', () => {
      const { req, res, next } = createMocks();
      req.user = { id: 1, username: 'player', role: 'user' };

      isAdmin(req, res, next);

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/auth/dashboard');
      expect(next).not.toHaveBeenCalled();
    });

    it('expects a gender-neutral flash message', () => {
      const session = {};
      const { req, res, next } = createMocks({ req: { session } });
      req.user = { id: 1, username: 'player', role: 'user' };

      isAdmin(req, res, next);

      expect(req.session.flashError).toBeDefined();
      expect(typeof req.session.flashError).toBe('string');
      // Gender-neutral: avoid "he/she", "his/her"; use "you" or neutral terms
      expect(req.session.flashError).not.toMatch(/\b(he|she|his|her|him)\b/i);
      expect(req.session.flashError).toMatch(/welcome|restricted|restringido|area|área|you|acceso/i);
    });
  });

  describe('Scenario 3: req.user.role is "admin"', () => {
    it('expects next() to be called', () => {
      const { req, res, next } = createMocks();
      req.user = { id: 1, username: 'admin', role: 'admin' };

      isAdmin(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.redirect).not.toHaveBeenCalled();
    });
  });
});
