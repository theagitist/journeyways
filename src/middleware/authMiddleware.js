/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * JWT authentication middleware. Resolves the `token` cookie (or Authorization
 * Bearer header) to a verified user via userModel.findById. Two variants:
 *
 *   authenticateJWT        . required. Missing/invalid/expired -> 401; user
 *                              missing or unverified -> 403.
 *   optionalAuthenticateJWT: best-effort. Any failure -> next() with no
 *                              req.user. Used so the global pipeline can expose
 *                              language preferences without forcing auth.
 *
 * Both share _loadUserFromToken below. On success req.user is set with
 * { id, username, email, is_verified, preferences, role, pfpUrl }.
 */
const jwt = require('jsonwebtoken');
const userModel = require('../models/userModel.js');
const avatarGenerator = require('../utils/avatarGenerator.js');
const { AppError } = require('../utils/appError.js');
const { JWT_SECRET } = require('../config/jwt.js');

/**
 * Extracts JWT from Authorization header or cookie.
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function getToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return (req.cookies && req.cookies.token) || null;
}

/**
 * Shared loader: token -> verified user record. Returns null on any failure
 * (no token, bad signature, expired, user missing or unverified). Callers
 * decide whether to throw or fall through.
 *
 * @param {import('express').Request} req
 * @returns {Promise<null | { reason: 'no_token' | 'invalid' | 'not_found' | 'unverified' } | { user: object }>}
 */
async function _loadUserFromToken(req) {
  const token = getToken(req);
  if (!token) return { reason: 'no_token' };

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    return { reason: 'invalid' };
  }

  const user = await userModel.findById(decoded.userId);
  if (!user) return { reason: 'not_found' };
  if (!user.is_verified) return { reason: 'unverified' };

  await avatarGenerator.ensureAvatarExists(user.id);
  return { user };
}

function attachUser(req, user) {
  req.user = {
    id: user.id,
    username: user.username,
    email: user.email,
    is_verified: !!user.is_verified,
    preferences: user.preferences || {},
    role: user.role,
    pfpUrl: avatarGenerator.getPfpUrl(user.id),
  };
}

/**
 * Required auth. 401 on missing/invalid token, 403 on unverified/missing user.
 */
async function authenticateJWT(req, res, next) {
  const result = await _loadUserFromToken(req);
  if (result.user) {
    attachUser(req, result.user);
    return next();
  }
  if (result.reason === 'no_token' || result.reason === 'invalid') {
    return next(new AppError('Not authenticated', 401, { key: 'errors.not_authenticated' }));
  }
  return next(new AppError('Forbidden', 403, { key: 'errors.forbidden' }));
}

/**
 * Best-effort auth. Any failure -> continue without req.user.
 */
async function optionalAuthenticateJWT(req, res, next) {
  const result = await _loadUserFromToken(req);
  if (result.user) attachUser(req, result.user);
  next();
}

module.exports = { authenticateJWT, optionalAuthenticateJWT, getToken };
