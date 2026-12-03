/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Session configuration: PostgreSQL store (connect-pg-simple) and express-session
 * middleware. connect-pg-simple manages its own `sessions` table (sid pkey, expire
 * index) and prunes expired rows on an interval, replacing express-mysql-session
 * and the old ensureSessionsIndex bootstrap. The table name is set to the plural
 * `sessions` to match the rest of the schema (its library default is `session`).
 */
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const db = require('../db.js');
const { logger } = require('../config/logger.js');

const sessionStore = new pgSession({
  pool: db,
  tableName: 'sessions', // plural, to match the rest of the schema (default is 'session')
  createTableIfMissing: true,
  pruneSessionInterval: 900, // seconds; mirrors the old 15-minute expiry sweep
  errorLog: (...args) => logger.error('Session Store Error:', ...args),
});

const SESSION_MAX_AGE_MS = 86400000;

const sessionMiddleware = session({
  key: 'journeyways_sid',
  secret: process.env.SESSION_SECRET,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    maxAge: SESSION_MAX_AGE_MS,
    sameSite: 'lax',
  },
});

function getAuthCookieOptions() {
  return {
    httpOnly: true,
    maxAge: 24 * 60 * 60 * 1000,
    // 'strict' means the JWT cookie is only sent on same-site navigations.
    // External entry paths (verification email, password-reset link, shared
    // room URL) all hit unauthenticated routes that don't need the cookie,
    // so the only user-visible consequence is one extra login when a logged-
    // in user clicks an external link to a protected page (the redirect
    // bounces them through /auth/login). The benefit is a stronger CSRF
    // baseline alongside the explicit token check.
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
  };
}

module.exports = sessionMiddleware;
module.exports.SESSION_MAX_AGE_MS = SESSION_MAX_AGE_MS;
module.exports.getAuthCookieOptions = getAuthCookieOptions;
