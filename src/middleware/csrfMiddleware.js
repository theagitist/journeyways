/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Session-bound CSRF token middleware (no third-party dep).
 *
 * csrfInit: mints a per-session token on first access, exposes it as
 *   res.locals.csrfToken so EJS templates can emit it as a hidden input.
 * csrfVerify: on unsafe methods (POST/PUT/PATCH/DELETE), requires body._csrf
 *   (or X-CSRF-Token header) to match the session token. Uses timingSafeEqual
 *   to prevent timing oracles.
 *
 * Complements SameSite=Lax cookies. Depends on express-session running first.
 */
const crypto = require('node:crypto');
const { AppError } = require('../utils/appError.js');

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function mintToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Exposes res.locals.csrfToken as a lazy getter. The session row is not
 * written until a view (or other caller) actually reads the token: so
 * requests that don't render a form (e.g: static asset fetches that slip
 * past express.static, API status pings, bot crawls) do not trigger a
 * session INSERT on PostgreSQL. Sessions stay uninitialized per
 * saveUninitialized: false in the session config.
 */
function csrfInit(req, res, next) {
  if (!req.session) return next();
  Object.defineProperty(res.locals, 'csrfToken', {
    configurable: true,
    enumerable: true,
    get() {
      if (!req.session.csrfToken) {
        req.session.csrfToken = mintToken();
      }
      return req.session.csrfToken;
    },
  });
  next();
}

/**
 * Rejects unsafe requests whose body._csrf or X-CSRF-Token does not match the
 * session token. Runs after body parsers (and after multer on multipart routes).
 */
function csrfVerify(req, res, next) {
  if (!UNSAFE_METHODS.has(req.method)) return next();
  if (!req.session || !req.session.csrfToken) {
    return next(new AppError('Session required', 403, { key: 'errors.session_required' }));
  }

  const submitted =
    (req.body && req.body._csrf) ||
    req.headers['x-csrf-token'] ||
    req.headers['csrf-token'];

  if (!tokensEqual(submitted, req.session.csrfToken)) {
    return next(new AppError('Invalid CSRF token', 403, { key: 'errors.csrf_invalid' }));
  }
  next();
}

module.exports = { csrfInit, csrfVerify };
