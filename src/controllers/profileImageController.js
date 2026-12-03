/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Profile image controller. Avatars (USER_PROFILES_PATH/<userId>/pfp.png) can
 * carry PII (a user-uploaded photo identifies the owner), so the route is gated
 * by authenticateJWT + an authorization check: either the requestor is the
 * owner, or the requestor and the owner share an active room (journals row
 * pointing at the same room_id). Generated default avatars use the same path,
 * so we apply the same policy uniformly.
 */
const path = require('node:path');
const fs = require('node:fs');
const roomModel = require('../models/roomModel.js');
const { AppError } = require('../utils/appError.js');
const { logger } = require('../config/logger.js');

/**
 * Serves /uploads/profiles/:userId/pfp.png to authorized requestors.
 * Returns 404 (not 403) for unauthorized cross-user reads to avoid signalling
 * which userIds exist or are room-mates.
 *
 * Requires authenticateJWT to have set req.user. USER_PROFILES_PATH must be
 * configured at boot; otherwise the route returns 404.
 */
async function serveAvatar(req, res, next) {
  const targetId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(targetId) || targetId <= 0 || String(targetId) !== String(req.params.userId)) {
    return next(new AppError('Not found', 404, { key: 'errors.not_found' }));
  }

  const base = process.env.USER_PROFILES_PATH;
  if (!base) {
    logger.warn('serveAvatar called without USER_PROFILES_PATH set');
    return next(new AppError('Not found', 404, { key: 'errors.not_found' }));
  }
  const profilesRoot = path.resolve(base);

  if (req.user.id !== targetId) {
    const shared = await roomModel.usersShareRoom(req.user.id, targetId);
    if (!shared) return next(new AppError('Not found', 404, { key: 'errors.not_found' }));
  }

  const filePath = path.join(profilesRoot, String(targetId), 'pfp.png');
  // Belt-and-braces against any future change that lets userId carry separators:
  // refuse anything that escapes profilesRoot. Numeric validation above already
  // forbids '..' but the check keeps the invariant explicit.
  if (!filePath.startsWith(profilesRoot + path.sep)) {
    return next(new AppError('Not found', 404, { key: 'errors.not_found' }));
  }
  if (!fs.existsSync(filePath)) {
    return next(new AppError('Not found', 404, { key: 'errors.not_found' }));
  }

  res.set('Cache-Control', 'private, max-age=300');
  res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) next(err);
  });
}

module.exports = { serveAvatar };
