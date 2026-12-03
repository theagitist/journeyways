/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Socket.io handshake auth: reads the `token` cookie from the upgrade request,
 * verifies it with JWT_SECRET, loads the user, and requires is_verified.
 * Attaches { id, username, role } to socket.user. Rejects otherwise.
 */
const jwt = require('jsonwebtoken');
const cookie = require('cookie');
const userModel = require('../models/userModel.js');
const avatarGenerator = require('../utils/avatarGenerator.js');
const { logger } = require('../config/logger.js');
const { JWT_SECRET } = require('../config/jwt.js');

function parseCookieHeader(header) {
  if (!header || typeof header !== 'string') return {};
  try {
    return cookie.parse(header);
  } catch {
    return {};
  }
}

/**
 * Install as io.use(socketAuth) before attaching handlers.
 * @param {import('socket.io').Socket} socket
 * @param {(err?: Error) => void} next
 */
async function socketAuth(socket, next) {
  try {
    const cookies = parseCookieHeader(socket.handshake.headers.cookie);
    const token = cookies.token;
    if (!token) return next(new Error('unauthorized'));

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch {
      return next(new Error('unauthorized'));
    }

    const user = await userModel.findById(decoded.userId);
    if (!user || !user.is_verified) return next(new Error('unauthorized'));

    socket.user = {
      id: user.id,
      username: user.username,
      role: user.role,
      avatarUrl: avatarGenerator.getPfpUrl(user.id),
    };
    next();
  } catch (err) {
    logger.error('Socket auth error', { message: err.message });
    next(new Error('unauthorized'));
  }
}

module.exports = { socketAuth };
