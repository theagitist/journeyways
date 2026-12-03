/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Calculated default avatar: crop a tile from avatar-template.png by userId and save to USER_PROFILES_PATH/userId/pfp.png.
 * No DB storage; URL is derived from userId: /uploads/profiles/{userId}/pfp.png
 */
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const sharp = require('sharp');
const { logger } = require('../config/logger.js');

const TILE_SIZE = 64;
const TEMPLATE_FILENAME = 'avatar-template.png';

/**
 * Resolve the template image path (absolute: project root assets/images/avatar-template.png).
 * @returns {string} Absolute path to the template
 */
function getTemplatePath() {
  return path.join(__dirname, '..', '..', 'assets', 'images', TEMPLATE_FILENAME);
}

/**
 * Resolve the base directory for user profile images (USER_PROFILES_PATH from env).
 * @returns {string|null} Absolute path or null if not set
 */
function getProfilesBasePath() {
  const base = process.env.USER_PROFILES_PATH;
  return typeof base === 'string' && base.trim() ? path.resolve(base.trim()) : null;
}

/**
 * Get the URL path for a user's profile image (no DB lookup).
 * @param {number} userId - User id
 * @returns {string} Path like /uploads/profiles/123/pfp.png
 */
function getPfpUrl(userId) {
  return '/uploads/profiles/' + String(userId) + '/pfp.png';
}

/**
 * Per-process cache of userIds whose avatar we have already confirmed on disk.
 * Skips the fs.existsSync hot-path hit once confirmed within this process.
 * Cleared only by process restart, which is the boundary where disk state may
 * have drifted (deploy/rollback). Invalidate explicitly after deletion.
 */
const avatarConfirmed = new Set();

/**
 * Ensures the avatar file exists on disk (just-in-time generation).
 * If ${USER_PROFILES_PATH}/${userId}/pfp.png exists, returns immediately.
 * Otherwise runs the sharp crop logic to generate and save it.
 * @param {number} userId - User id
 * @returns {Promise<void>} Resolves when the file exists or when generation is skipped/failed (no throw)
 */
async function ensureAvatarExists(userId) {
  if (avatarConfirmed.has(userId)) return;

  const basePath = getProfilesBasePath();
  if (!basePath) return;

  const pfpPath = path.join(basePath, String(userId), 'pfp.png');
  try {
    await fsp.access(pfpPath, fs.constants.F_OK);
    avatarConfirmed.add(userId);
    return;
  } catch {
    // file missing: fall through to generate
  }

  const ok = await generate(userId);
  if (ok) avatarConfirmed.add(userId);
}

/**
 * Drops the cached confirmation for a user. Call after deleting an avatar file
 * so the next request will regenerate the default instead of assuming presence.
 * @param {number} userId
 */
function invalidateAvatarCache(userId) {
  avatarConfirmed.delete(userId);
}

/**
 * Generate and save the default avatar for a user: crop template at index = userId % totalIcons.
 * Target: USER_PROFILES_PATH/userId/pfp.png. Creates the userId directory if missing.
 * @param {number} userId - User id
 * @returns {Promise<boolean>} True if saved successfully, false if skipped or failed (logged)
 */
async function generate(userId) {
  const basePath = getProfilesBasePath();
  if (!basePath) {
    logger.warn('Avatar generator: USER_PROFILES_PATH not set, skipping', { userId });
    return false;
  }

  const templatePath = getTemplatePath();
  try {
    await fsp.access(templatePath, fs.constants.R_OK);
  } catch {
    logger.warn('Avatar generator: template not readable', { userId });
    return false;
  }

  try {
    const metadata = await sharp(templatePath).metadata();
    const w = metadata.width || 0;
    const h = metadata.height || 0;
    if (w < TILE_SIZE || h < TILE_SIZE) {
      logger.warn('Avatar generator: template too small', { width: w, height: h, userId });
      return false;
    }

    const cols = Math.floor(w / TILE_SIZE);
    const rows = Math.floor(h / TILE_SIZE);
    const totalIcons = cols * rows;
    if (totalIcons < 1) {
      logger.warn('Avatar generator: no tiles in template', { userId });
      return false;
    }

    const index = Number(userId) % totalIcons;
    const col = index % cols;
    const row = Math.floor(index / cols);
    const left = col * TILE_SIZE;
    const top = row * TILE_SIZE;

    const userDir = path.join(basePath, String(userId));
    fs.mkdirSync(userDir, { recursive: true }); // parent and child directories created as needed
    const outPath = path.join(userDir, 'pfp.png');

    await sharp(templatePath)
      .extract({ left, top, width: TILE_SIZE, height: TILE_SIZE })
      .png()
      .toFile(outPath);

    logger.info('Avatar generated', { userId });
    return true;
  } catch (err) {
    logger.error('Avatar generator failed', { userId, message: err.message });
    return false;
  }
}

module.exports = {
  getTemplatePath,
  getProfilesBasePath,
  getPfpUrl,
  ensureAvatarExists,
  invalidateAvatarCache,
  generate,
};
