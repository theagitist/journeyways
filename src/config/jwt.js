/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The single source for the JWT signing secret. Read once at load and refuse to
 * start without it, so every consumer (HTTP auth middleware, socket handshake
 * auth, the auth controller) shares one validated value instead of re-reading
 * process.env and repeating the guard.
 */
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is required; refusing to start with an unset secret.');
}

module.exports = { JWT_SECRET };
