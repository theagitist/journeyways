/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Side-effect helpers shared between admin force-delete, reaper purge, and
 * the soft-delete pipeline. Best-effort: never throws, so a filesystem hiccup
 * cannot block the user-row delete.
 */
const fs = require('node:fs');
const path = require('node:path');
const { logger } = require('../config/logger.js');

/**
 * Removes a user's avatar directory at `${USER_PROFILES_PATH}/<userId>/`.
 * Logs a warning on failure and resolves anyway.
 *
 * @param {number} userId
 * @returns {Promise<void>}
 */
async function deleteAvatarDir(userId) {
  const base = process.env.USER_PROFILES_PATH;
  if (!base || typeof base !== 'string' || !base.trim()) return;
  const userDir = path.join(path.resolve(base.trim()), String(userId));
  try {
    await fs.promises.rm(userDir, { recursive: true, force: true });
  } catch (err) {
    logger.warn('Failed to remove avatar directory on account purge', { userId, message: err.message });
  }
}

module.exports = { deleteAvatarDir };
