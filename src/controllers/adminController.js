/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Admin controller: system oversight dashboard. Requires isAdmin middleware.
 */
const argon2 = require('argon2');
const db = require('../db.js');
const userModel = require('../models/userModel.js');
const systemModel = require('../models/systemModel.js');
const User = userModel;
const { sendVerificationEmail } = require('./emailController.js');
const { getAllRoomsWithStats } = require('../services/roomService.js');
const { catchAsync } = require('../utils/catchAsync.js');
const { getLocalizedUrl, validateLanguage } = require('../utils/url.js');
const { EMAIL_REGEX, PASSWORD_POLICY, USERNAME_MIN, USERNAME_MAX } = require('../utils/validators.js');
const { logger } = require('../config/logger.js');

const DEFAULT_PREFERENCES = { language: 'en', accessibility: { highContrast: false } };

/**
 * Renders the admin dashboard with a list of users.
 * Explicitly selects only id, username, email, role, is_verified, last_login, created_at
 * (excludes password_hash, verification_token, token_expires).
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const USERS_PAGE_SIZE = 100;

async function getDashboard(req, res, next) {
  const pageRaw = parseInt(req.query.page, 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const offset = (page - 1) * USERS_PAGE_SIZE;

  const totalResult = await db.query('SELECT COUNT(*) AS total FROM users');
  const total = totalResult.rows[0].total;
  // Both values are validated integers above (page is a positive int,
  // USERS_PAGE_SIZE a module constant), so inlining is safe and stays
  // SQL-injection-free.
  const { rows } = await db.query(
    `SELECT id, username, email, role, is_verified, last_login, created_at
     FROM users
     ORDER BY created_at DESC
     LIMIT ${USERS_PAGE_SIZE} OFFSET ${offset}`
  );
  const users = rows;
  if (req.user) {
    users.sort((a, b) => (a.id === req.user.id ? -1 : b.id === req.user.id ? 1 : 0));
  }
  const currentUserId = req.user ? req.user.id : null;
  const success = req.query.success || undefined;
  const error = req.query.error || undefined;
  const successFlashes = req.flash ? req.flash('success') : [];
  const errorFlashes = req.flash ? req.flash('error') : [];
  const flashSuccess = successFlashes[0];
  const flashError = errorFlashes[0];
  const systemSettings = await systemModel.getSettings();
  const totalPages = Math.max(1, Math.ceil(Number(total) / USERS_PAGE_SIZE));
  res.render('admin/dashboard', {
    users,
    title: 'System Oversight',
    currentUserId,
    success,
    error,
    flashSuccess,
    flashError,
    systemSettings: systemSettings || {},
    pagination: {
      page,
      totalPages,
      total: Number(total) || 0,
      pageSize: USERS_PAGE_SIZE,
      hasPrev: page > 1,
      hasNext: page < totalPages,
    },
  });
}

/**
 * Toggles a user's role between 'user' and 'admin'. Prevents the current user from changing their own role.
 * Takes userId from req.params. Redirects back to /admin/dashboard (or localized equivalent).
 *
 * @param {import('express').Request} req - req.user.id (current admin), req.params.id (target user)
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function toggleRole(req, res, next) {
  if (req.params.id == req.user.id) {
    return res.status(403).send('No puedes cambiar tu propio nivel de acceso.');
  }
  const redirectBase = req.baseUrl || '/admin';
  const redirectUrl = redirectBase + '/dashboard';
  const userId = parseInt(req.params.id, 10);
  if (Number.isNaN(userId)) {
    return res.redirect(redirectUrl + '?error=invalid_user_id');
  }
  if (req.user.id === userId) {
    return res.redirect(redirectUrl + '?error=cannot_change_own_role');
  }

  const { rows } = await db.query('SELECT role FROM users WHERE id = $1', [userId]);
  if (!rows.length) {
    return res.redirect(redirectUrl + '?error=user_not_found');
  }
  const currentRole = rows[0].role;
  const nextRole = currentRole === 'admin' ? 'user' : 'admin';

  await db.query('UPDATE users SET role = $1 WHERE id = $2', [nextRole, userId]);
  userModel.invalidateUserCache(userId);
  res.redirect(redirectUrl);
}

/**
 * Deletes a player by ID. Prevents the current admin from deleting their own account.
 *
 * @param {import('express').Request} req - req.user.id (current admin), req.params.id (target user)
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function deletePlayer(req, res, next) {
  const redirectBase = req.baseUrl || '/admin';
  const redirectUrl = redirectBase + '/dashboard';
  const t = res.locals.t || ((k) => k);

  if (req.params.id == req.user.id) {
    return res.status(403).send(t('admin.error_delete_self'));
  }
  const userId = parseInt(req.params.id, 10);
  if (Number.isNaN(userId)) {
    return res.redirect(redirectUrl + '?error=invalid_user_id');
  }

  await db.query('DELETE FROM users WHERE id = $1', [userId]);
  userModel.invalidateUserCache(userId);
  res.redirect(redirectUrl + '?success=player_deleted');
}

/**
 * POST /admin/resend-verification/:id. Sends a new verification email to an unverified user.
 * Does nothing if the user is already verified (no enumeration; safe redirect).
 *
 * @param {import('express').Request} req - req.params.id (target user)
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function resendVerification(req, res, next) {
  const redirectBase = req.baseUrl || '/admin';
  const redirectUrl = redirectBase + '/dashboard';
  const t = res.locals.t || ((k) => k);
  const userId = parseInt(req.params.id, 10);

  if (Number.isNaN(userId)) {
    return res.redirect(redirectUrl + '?error=invalid_user_id');
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.redirect(redirectUrl + '?error=user_not_found');
  }

  if (user.is_verified) {
    return res.redirect(redirectUrl + '?error=resend_already_verified');
  }

  let token = user.verification_token;
  if (!token) {
    const result = await userModel.regenerateVerificationToken(user.email);
    if (!result) {
      return res.redirect(redirectUrl + '?error=resend_failed');
    }
    token = result.verification_token;
  }

  const lng = (req.language || req.lng || 'en').toString().toLowerCase();
  const safeLang = validateLanguage(lng);

  try {
    const sendResult = await sendVerificationEmail(user, token, { lng: safeLang });
    if (sendResult && sendResult.error) {
      throw sendResult.error;
    }
    req.flash('success', t('admin.verify_sent'));
    return res.redirect(redirectUrl);
  } catch (err) {
    req.flash('error', t('admin.error_send_email'));
    return res.redirect(redirectUrl);
  }
}

/**
 * POST /admin/purge-unverified. Deletes all users where is_verified is false, role is not admin, and id is not the current user.
 * Admins and the current user are never deleted.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function purgeUnverified(req, res, next) {
  const redirectBase = req.baseUrl || '/admin';
  const redirectUrl = redirectBase + '/dashboard';
  const t = res.locals.t || ((k, opts) => (typeof k === 'string' ? k : ''));

  const currentUserId = req.user && req.user.id != null ? req.user.id : null;
  const result = await db.query(
    "DELETE FROM users WHERE is_verified = FALSE AND role != 'admin' AND id != $1",
    [currentUserId ?? 0]
  );
  // Bulk delete: safer to drop the whole user cache than track affected ids.
  userModel.clearUserCache();

  req.flash('success', t('admin.purge_success', { count: Number(result.rowCount) }));
  res.redirect(redirectUrl);
}

/**
 * GET /admin/rooms. Room management view with stats (author, participants, activity).
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function manageRooms(req, res, next) {
  const rooms = await getAllRoomsWithStats();
  const successFlashes = req.flash ? req.flash('success') : [];
  const errorFlashes = req.flash ? req.flash('error') : [];
  res.render('admin/rooms', {
    rooms,
    title: 'System Oversight',
    flashSuccess: successFlashes[0],
    flashError: errorFlashes[0],
  });
}

/**
 * POST /admin/rooms/delete/:id. Delete a room and its journals. Allowed only for room author or admin.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function deleteRoom(req, res, next) {
  const redirectBase = req.baseUrl || '/admin';
  const redirectUrl = redirectBase + '/rooms';
  const t = res.locals.t || ((k) => k);
  const roomId = parseInt(req.params.id, 10);
  if (Number.isNaN(roomId)) {
    return res.redirect(redirectUrl + '?error=invalid_room_id');
  }

  const { rows } = await db.query(
    'SELECT id, created_by FROM rooms WHERE id = $1',
    [roomId]
  );
  if (!rows.length) {
    req.flash('error', t('admin.room_not_found'));
    return res.redirect(redirectUrl);
  }

  const room = rows[0];
  const isAdmin = req.user && req.user.role === 'admin';
  const isAuthor = req.user && req.user.id === room.created_by;
  if (!isAdmin && !isAuthor) {
    req.flash('error', t('admin.room_delete_forbidden'));
    return res.redirect(redirectUrl);
  }

  await db.query('DELETE FROM rooms WHERE id = $1', [roomId]);
  req.flash('success', t('admin.room_archived'));
  res.redirect(redirectUrl);
}

/**
 * POST /admin/create-player. Admin-creates a verified user with a password
 * the admin sets. Mirrors bin/manage-users.js create. Body fields:
 * username, email, password. Role is always 'user'; promote separately
 * via toggleRole if elevation is intended.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function createPlayer(req, res) {
  const t = res.locals.t || ((k) => k);
  const redirectUrl = getLocalizedUrl('/admin/dashboard', res.locals.language);

  const username = (req.body.username || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  const password = req.body.password;
  // Privilege-escalation guard: never let createPlayer mint admins. A compromised
  // admin (or admin XSS) would otherwise be a one-step path to permanent admin
  // accounts. Use toggleRole for explicit, audited promotion.
  const role = 'user';

  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    req.flash('error', t('admin.create_player_error_username') || `Username must be ${USERNAME_MIN}-${USERNAME_MAX} characters.`);
    return res.redirect(redirectUrl);
  }
  if (!EMAIL_REGEX.test(email)) {
    req.flash('error', t('admin.create_player_error_email') || 'Invalid email format.');
    return res.redirect(redirectUrl);
  }
  if (typeof password !== 'string' || !PASSWORD_POLICY.test(password)) {
    req.flash('error', t('admin.create_player_error_password') || 'Password must be 10+ chars with uppercase, lowercase, digit, and symbol.');
    return res.redirect(redirectUrl);
  }

  const existingEmail = await userModel.findByEmail(email);
  if (existingEmail) {
    req.flash('error', t('admin.create_player_error_email_taken') || 'Email already exists.');
    return res.redirect(redirectUrl);
  }
  const existingUsername = await userModel.findByUsername(username);
  if (existingUsername) {
    req.flash('error', t('admin.create_player_error_username_taken') || 'Username already exists.');
    return res.redirect(redirectUrl);
  }

  const password_hash = await argon2.hash(password, {
    type: argon2.argon2id,
    timeCost: 2,
    memoryCost: 19456,
  });

  await db.query(
    `INSERT INTO users (username, email, password_hash, is_verified, preferences, role)
     VALUES ($1, $2, $3, TRUE, $4, $5)`,
    [username, email, password_hash, JSON.stringify(DEFAULT_PREFERENCES), role]
  );

  req.flash('success', t('admin.create_player_success') || 'Player created.');
  res.redirect(redirectUrl);
}

/**
 * GET /admin/pending-deletions. Lists every account currently in its
 * 30-day grace window. Each row gets two actions: Cancel (clears the flag,
 * the user can log in again) or Delete now (force-purges immediately,
 * bypassing the grace window). Sorted by scheduled deletion ASC so the
 * soonest-to-be-deleted are at the top.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function getPendingDeletions(req, res) {
  const rows = await userModel.listPendingDeletions();
  const flashSuccess = req.flash ? req.flash('success') && req.flash('success')[0] : undefined;
  const flashError = req.flash ? req.flash('error') && req.flash('error')[0] : undefined;
  res.render('admin/pending_deletions', { pendingDeletions: rows, flashSuccess, flashError });
}

/**
 * Shared preamble for the pending-deletion actions: resolves the translator,
 * the localized redirect target, and the :id param. Flashes an error and
 * redirects (returning null) when the id is not a number, so callers do:
 * `const target = resolvePendingTarget(req, res); if (!target) return;`
 * @returns {{ t: Function, redirectUrl: string, userId: number } | null}
 */
function resolvePendingTarget(req, res) {
  const t = res.locals.t || ((k) => k);
  const redirectUrl = getLocalizedUrl('/admin/pending-deletions', res.locals.language);
  const userId = parseInt(req.params.id, 10);
  if (Number.isNaN(userId)) {
    req.flash('error', t('admin.pending_invalid_id') || 'Invalid user id.');
    res.redirect(redirectUrl);
    return null;
  }
  return { t, redirectUrl, userId };
}

/**
 * POST /admin/pending-deletions/:id/cancel. Clears the soft-delete flag for
 * the target user; they can log back in normally.
 */
async function cancelPendingDeletion(req, res) {
  const target = resolvePendingTarget(req, res);
  if (!target) return;
  const { t, redirectUrl, userId } = target;
  const cleared = await userModel.cancelDeletion(userId);
  if (cleared) {
    logger.info('account_deletion_cancelled', { event_id: require('node:crypto').randomUUID(), user_id: userId, source: 'admin' });
    req.flash('success', t('admin.pending_cancelled_success') || 'Deletion cancelled.');
  } else {
    req.flash('error', t('admin.pending_not_found') || 'Account not found or not pending deletion.');
  }
  res.redirect(redirectUrl);
}

/**
 * POST /admin/pending-deletions/:id/delete-now. Force-purges the account
 * immediately, bypassing the grace window. Sends the completed-deletion
 * email and removes avatar files before the row is hard-deleted.
 */
async function deleteNowFromPending(req, res) {
  const target = resolvePendingTarget(req, res);
  if (!target) return;
  const { t, redirectUrl, userId } = target;
  if (req.user && req.user.id === userId) {
    req.flash('error', t('admin.error_delete_self') || "You can't delete your own account.");
    return res.redirect(redirectUrl);
  }
  const user = await userModel.findById(userId);
  if (!user || !user.pending_delete_at) {
    req.flash('error', t('admin.pending_not_found') || 'Account not found or not pending deletion.');
    return res.redirect(redirectUrl);
  }

  // Send completed email BEFORE hard-delete so we still have the email
  // address. Best-effort: log on failure but don't block the delete.
  const lng = (user.preferences && user.preferences.language) || 'en';
  const safeLang = validateLanguage(lng);
  const { sendDeletionCompletedEmail } = require('./emailController.js');
  try {
    const sendResult = await sendDeletionCompletedEmail({ email: user.email, username: user.username }, { lng: safeLang });
    if (sendResult && sendResult.error) {
      logger.warn('account_deletion_completed_email_failed', { user_id: userId, message: sendResult.error.message });
    }
  } catch (err) {
    logger.warn('account_deletion_completed_email_failed', { user_id: userId, message: err.message });
  }

  const { deleteAvatarDir } = require('../utils/userCleanup.js');
  await deleteAvatarDir(userId);
  await userModel.hardDelete(userId);
  logger.info('account_deletion_purged', { event_id: require('node:crypto').randomUUID(), user_id: userId, source: 'admin' });
  req.flash('success', t('admin.pending_deleted_success') || 'Account deleted.');
  res.redirect(redirectUrl);
}

/**
 * GET /admin/system. Renders the System tab (governance toggles).
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function getSystem(req, res) {
  const systemSettings = await systemModel.getSettings();
  const flashSuccess = req.flash ? req.flash('success') && req.flash('success')[0] : undefined;
  const flashError = req.flash ? req.flash('error') && req.flash('error')[0] : undefined;
  res.render('admin/system', { systemSettings: systemSettings || {}, flashSuccess, flashError });
}

/**
 * POST /admin/system/update. Updates system settings (e.g: allow_registration).
 * Body: allow_registration = 'on' | '1' | true to enable, otherwise disable.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function updateSystemSettings(req, res) {
  const t = res.locals.t || ((k) => k);
  const redirectUrl = getLocalizedUrl('/admin/system', res.locals.language);
  const raw = req.body && (req.body.allow_registration !== undefined ? req.body.allow_registration : req.body.allowRegistration);
  const isEnabled = raw === 'on' || raw === '1' || raw === true || raw === 'true';
  await systemModel.updateRegistrationStatus(!!isEnabled);
  req.flash('success', t('admin.system_settings_updated') || 'System settings updated.');
  res.redirect(redirectUrl);
}

module.exports = {
  getDashboard: catchAsync(getDashboard),
  getSystem: catchAsync(getSystem),
  updateSystemSettings: catchAsync(updateSystemSettings),
  toggleRole: catchAsync(toggleRole),
  resendVerification: catchAsync(resendVerification),
  deletePlayer: catchAsync(deletePlayer),
  purgeUnverified: catchAsync(purgeUnverified),
  createPlayer: catchAsync(createPlayer),
  manageRooms: catchAsync(manageRooms),
  deleteRoom: catchAsync(deleteRoom),
  getPendingDeletions: catchAsync(getPendingDeletions),
  cancelPendingDeletion: catchAsync(cancelPendingDeletion),
  deleteNowFromPending: catchAsync(deleteNowFromPending),
};
