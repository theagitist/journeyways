/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * User profile: render profile page, update username and preferences. Avatar URL is calculated from userId (no DB).
 */
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const userModel = require('../models/userModel.js');
const { getPfpUrl } = require('../utils/avatarGenerator.js');
const { logger } = require('../config/logger.js');
const { getLocalizedUrl, SUPPORTED_LANGS } = require('../utils/url.js');

const AVATAR_PX = 256;

/**
 * Returns true when buffer starts with a PNG, JPEG, or WebP signature. Cheap
 * (8 bytes) early reject so non-images never reach libvips/sharp. Mirrors the
 * mimetypes accepted by uploader.js fileFilter.
 * @param {Buffer} buf
 * @returns {boolean}
 */
function hasImageMagicBytes(buf) {
  if (!buf || buf.length < 12) return false;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
  // JPEG: FF D8 FF
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
  // WebP: 'RIFF' .... 'WEBP'
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return true;
  return false;
}

/**
 * GET /profile. Renders the profile view with current user data.
 * @param {import('express').Request} req - req.user from authenticateJWT
 * @param {import('express').Response} res
 */
async function getProfile(req, res) {
  const user = await userModel.findById(req.user.id);
  if (!user) {
    return res.redirect('/auth/dashboard');
  }
  const preferences = user.preferences && typeof user.preferences === 'object'
    ? user.preferences
    : (user.preferences ? JSON.parse(user.preferences) : {});
  const language = preferences.language && SUPPORTED_LANGS.includes(preferences.language)
    ? preferences.language
    : 'en';
  const highContrast = !!(preferences.accessibility && preferences.accessibility.highContrast);

  res.render('user/profile', {
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      pfpUrl: getPfpUrl(user.id),
      preferences: { language, highContrast },
    },
    pendingDeleteAt: user.pending_delete_at || null,
    supportedLangs: SUPPORTED_LANGS,
    flashSuccess: req.flash && req.flash('success') && req.flash('success')[0],
    flashError: req.flash && req.flash('error') && req.flash('error')[0],
  });
}

/**
 * POST /profile/update. Updates username and preferences. Avatar is calculated from userId (no upload).
 * @param {import('express').Request} req - req.user, req.body
 * @param {import('express').Response} res
 */
async function updateProfile(req, res) {
  const userId = req.user.id;
  const { username, language, highContrast } = req.body || {};

  try {
    const updates = {};

    if (username !== undefined && typeof username === 'string') {
      const trimmed = username.trim();
      if (trimmed.length === 0) {
        req.flash('error', res.locals.t('profile.error_username_required') || 'Username is required.');
        return res.redirect(getLocalizedUrl('/profile', res.locals.language));
      }
      if (trimmed.length > 50) {
        req.flash('error', res.locals.t('profile.error_username_too_long') || 'Username is too long.');
        return res.redirect(getLocalizedUrl('/profile', res.locals.language));
      }
      const existing = await userModel.findByUsername(trimmed);
      if (existing && existing.id !== userId) {
        req.flash('error', res.locals.t('profile.error_username_taken') || 'Username is already in use.');
        return res.redirect(getLocalizedUrl('/profile', res.locals.language));
      }
      updates.username = trimmed;
    }

    if (Object.keys(updates).length > 0) {
      await userModel.updateProfile(userId, updates);
    }

    const prefUpdates = {};
    if (language !== undefined && SUPPORTED_LANGS.includes(String(language))) {
      prefUpdates.language = String(language);
    }
    if (highContrast !== undefined) {
      const currentAcc = (req.user.preferences && req.user.preferences.accessibility) || {};
      prefUpdates.accessibility = { ...currentAcc, highContrast: highContrast === 'on' || highContrast === 'true' || highContrast === true };
    }
    if (Object.keys(prefUpdates).length > 0) {
      await userModel.updatePreferences(userId, prefUpdates);
    }

    req.flash('success', res.locals.t('profile.updated') || 'Profile updated.');
  } catch (err) {
    logger.error('Profile update failed', { userId, message: err.message });
    req.flash('error', res.locals.t('profile.error_generic') || 'Update failed. Please try again.');
  }

  const profileUrl = getLocalizedUrl('/profile', res.locals.language);
  res.redirect(profileUrl);
}

/**
 * POST /profile/upload. Handles avatar file upload. Multer saves to USER_PROFILES_PATH/{userId}/pfp.png (overwrites).
 * Redirects back to /profile with success or error flash. Same path so browser may cache; refresh to see new image.
 * @param {import('express').Request} req - req.user, req.file (set by multer)
 * @param {import('express').Response} res
 */
async function handleUpload(req, res) {
  const profileUrl = getLocalizedUrl('/profile', res.locals.language);

  if (!req.file || !req.file.buffer) {
    req.flash('error', res.locals.t('profile.upload_error') || 'Please select an image (PNG, JPEG, or WebP, max 2MB).');
    return res.redirect(profileUrl);
  }

  const base = process.env.USER_PROFILES_PATH;
  if (!base || typeof base !== 'string' || !base.trim()) {
    logger.error('USER_PROFILES_PATH not configured; profile upload rejected');
    req.flash('error', res.locals.t('profile.upload_error') || 'Upload failed.');
    return res.redirect(profileUrl);
  }

  const userDir = path.join(path.resolve(base.trim()), String(req.user.id));
  const outPath = path.join(userDir, 'pfp.png');

  // Defence in depth: explicit magic-byte check before sharp. Sharp itself
  // also validates by magic bytes (failOn: 'error'), but rejecting at the
  // controller layer means a malformed payload never enters libvips, which
  // historically has been a target of CVEs. The three signatures below cover
  // the only mimetypes the multer fileFilter accepts.
  if (!hasImageMagicBytes(req.file.buffer)) {
    logger.warn('Profile upload rejected: bad magic bytes', { userId: req.user.id });
    req.flash('error', res.locals.t('profile.upload_error') || 'Invalid image file.');
    return res.redirect(profileUrl);
  }

  try {
    // sharp decodes by magic bytes: arbitrary payloads (e.g. HTML/JS disguised as
    // image/png) fail here before anything touches disk. Re-encode strips EXIF.
    const processed = await sharp(req.file.buffer, { failOn: 'error' })
      .rotate()
      .resize(AVATAR_PX, AVATAR_PX, { fit: 'cover' })
      .png()
      .toBuffer();

    fs.mkdirSync(userDir, { recursive: true });
    await fs.promises.writeFile(outPath, processed);
  } catch (err) {
    logger.warn('Profile upload rejected by sharp', { userId: req.user.id, message: err.message });
    req.flash('error', res.locals.t('profile.upload_error') || 'Invalid image file.');
    return res.redirect(profileUrl);
  }

  req.flash('success', res.locals.t('profile.upload_success') || 'Profile picture updated.');
  res.redirect(profileUrl);
}

module.exports = {
  getProfile,
  updateProfile,
  handleUpload,
};
