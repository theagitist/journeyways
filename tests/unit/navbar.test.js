/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Unit tests for navbar path matching logic (ported from views/partials/navbar.ejs).
 */

// Logic ported from navbar.ejs
function normalizePath(currentPath) {
  return typeof currentPath !== 'undefined' && currentPath ? currentPath : '';
}

/** Path is "hidden" (home/language-only) when it matches the navbar regex. */
function isPathHidden(path) {
  return /^\/([a-z]{2})?\/?$/.test(path);
}

function isHome(path) {
  return /^\/([a-z]{2})?\/?$/.test(path);
}

function isAuthPage(path) {
  return path.includes('/login') || path.includes('/register');
}

function showExit(user, currentPath) {
  const path = normalizePath(currentPath);
  return (typeof user !== 'undefined' && user) && !isHome(path) && !isAuthPage(path);
}

describe('navbar path visibility', () => {
  describe('isPathHidden', () => {
    it('returns true for "/", "/es", "/en", "/es/"', () => {
      expect(isPathHidden('/')).toBe(true);
      expect(isPathHidden('/es')).toBe(true);
      expect(isPathHidden('/en')).toBe(true);
      expect(isPathHidden('/es/')).toBe(true);
    });

    it('returns false for "/auth/dashboard", "/play/room101", "/es/play/room101"', () => {
      expect(isPathHidden('/auth/dashboard')).toBe(false);
      expect(isPathHidden('/play/room101')).toBe(false);
      expect(isPathHidden('/es/play/room101')).toBe(false);
    });
  });

  describe('isHome', () => {
    it('returns true for root path', () => {
      expect(isHome('/')).toBe(true);
    });

    it('returns true for language-only paths', () => {
      expect(isHome('/es')).toBe(true);
      expect(isHome('/en')).toBe(true);
      expect(isHome('/fr')).toBe(true);
    });

    it('returns true for language path with trailing slash', () => {
      expect(isHome('/en/')).toBe(true);
      expect(isHome('/es/')).toBe(true);
    });

    it('returns false for auth/dashboard', () => {
      expect(isHome('/auth/dashboard')).toBe(false);
    });

    it('returns false for play room path', () => {
      expect(isHome('/play/room123')).toBe(false);
    });

    it('returns false for localized play path', () => {
      expect(isHome('/es/play/room123')).toBe(false);
    });

    it('returns false for login and register paths', () => {
      expect(isHome('/login')).toBe(false);
      expect(isHome('/register')).toBe(false);
      expect(isHome('/es/login')).toBe(false);
    });
  });

  describe('isAuthPage', () => {
    it('correctly identifies /login and /register including language prefixes', () => {
      expect(isAuthPage('/login')).toBe(true);
      expect(isAuthPage('/register')).toBe(true);
      expect(isAuthPage('/auth/login')).toBe(true);
      expect(isAuthPage('/auth/register')).toBe(true);
      expect(isAuthPage('/es/login')).toBe(true);
      expect(isAuthPage('/es/register')).toBe(true);
      expect(isAuthPage('/es/auth/login')).toBe(true);
      expect(isAuthPage('/fr/register')).toBe(true);
    });

    it('returns true for paths containing /login', () => {
      expect(isAuthPage('/login')).toBe(true);
      expect(isAuthPage('/auth/login')).toBe(true);
      expect(isAuthPage('/es/auth/login')).toBe(true);
    });

    it('returns true for paths containing /register', () => {
      expect(isAuthPage('/register')).toBe(true);
      expect(isAuthPage('/es/register')).toBe(true);
      expect(isAuthPage('/auth/register')).toBe(true);
    });

    it('returns false for non-auth paths', () => {
      expect(isAuthPage('/')).toBe(false);
      expect(isAuthPage('/auth/dashboard')).toBe(false);
      expect(isAuthPage('/play/room123')).toBe(false);
      expect(isAuthPage('/es/play/room123')).toBe(false);
    });
  });

  describe('showExit', () => {
    const loggedInUser = { id: 1, username: 'test' };

    it('returns false when user is undefined', () => {
      expect(showExit(undefined, '/auth/dashboard')).toBe(false);
      expect(showExit(undefined, '/play/room123')).toBe(false);
    });

    it('returns falsy when user is null', () => {
      expect(showExit(null, '/auth/dashboard')).toBeFalsy();
    });

    it('returns false on home paths even when logged in', () => {
      expect(showExit(loggedInUser, '/')).toBe(false);
      expect(showExit(loggedInUser, '/es')).toBe(false);
      expect(showExit(loggedInUser, '/en/')).toBe(false);
    });

    it('returns false on auth pages even when logged in', () => {
      expect(showExit(loggedInUser, '/login')).toBe(false);
      expect(showExit(loggedInUser, '/register')).toBe(false);
      expect(showExit(loggedInUser, '/es/register')).toBe(false);
      expect(showExit(loggedInUser, '/auth/login')).toBe(false);
    });

    it('returns true for logged-in user on dashboard', () => {
      expect(showExit(loggedInUser, '/auth/dashboard')).toBe(true);
    });

    it('returns true for logged-in user on play room path', () => {
      expect(showExit(loggedInUser, '/play/room123')).toBe(true);
    });

    it('returns true for logged-in user on localized play path', () => {
      expect(showExit(loggedInUser, '/es/play/room123')).toBe(true);
    });

    it('handles undefined currentPath as empty string', () => {
      const path = normalizePath(undefined);
      expect(path).toBe('');
      expect(isHome(path)).toBe(false); // regex requires at least one slash
      expect(showExit(loggedInUser, undefined)).toBe(true); // exit shown when path unknown
    });
  });
});
