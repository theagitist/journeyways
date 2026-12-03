/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * User model: all DB access for users uses the shared pool from src/db.js.
 * Uses pool.execute() for all queries.
 */
const crypto = require('node:crypto');
const argon2 = require('argon2');
const db = require('../db.js');

const TOKEN_EXPIRY_HOURS = 24;
const PASSWORD_RESET_EXPIRY_HOURS = 1;

// Per-process cache for findById to absorb the per-request user lookup that
// optionalAuthenticateJWT does on every authenticated hit. 5-minute TTL and a
// 10k-entry cap so stale preferences/role changes self-heal quickly and memory
// stays bounded. Any write path that changes a user row MUST call
// invalidateUserCache(userId), or external `db.execute` writes in controllers
// must call it as well.
const USER_CACHE_TTL_MS = 5 * 60 * 1000;
const USER_CACHE_MAX = 10000;
const userCache = new Map();

function getCachedUser(id) {
  const entry = userCache.get(id);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    userCache.delete(id);
    return null;
  }
  return entry.user;
}

function setCachedUser(id, user) {
  if (userCache.size >= USER_CACHE_MAX) {
    const oldest = userCache.keys().next().value;
    if (oldest !== undefined) userCache.delete(oldest);
  }
  userCache.set(id, { user, expiresAt: Date.now() + USER_CACHE_TTL_MS });
}

function invalidateUserCache(id) {
  if (id == null) return;
  userCache.delete(id);
}

function clearUserCache() {
  userCache.clear();
}

/**
 * @typedef {Object} UserData
 * @property {string} username - Display name (unique)
 * @property {string} email - Email address (unique)
 * @property {string} password - Plain password (will be hashed)
 * @property {string} [profile_pic_path] - Optional relative path to profile image
 */

/**
 * @typedef {Object} UserRow
 * @property {number} id
 * @property {string} username
 * @property {string} email
 * @property {string} password_hash
 * @property {string|null} profile_pic_path
 * @property {Object|null} preferences - JSON: accessibility, board colors, etc.
 * @property {boolean} is_verified
 * @property {string|null} verification_token
 * @property {Date|null} token_expires
 * @property {Date|null} last_login
 * @property {Date} created_at
 * @property {string} [role] - 'user' | 'admin'
 */

/** @typedef {UserRow} User - User row from DB (alias for IDE) */

/**
 * Creates a new user: hashes password and generates a verification token.
 * Monomorphic: always pass { username, email, password, profile_pic_path } for Maglev JIT.
 * @param {UserData} userData - username, email, password; optional profile_pic_path
 * @returns {Promise<{ id: number, verification_token: string }>} The new user id and token (for verification link)
 * @throws When email or username already exists, or DB error
 */
async function create(userData) {
  const password_hash = await argon2.hash(userData.password, {
    type: argon2.argon2id,
    timeCost: 2,
    memoryCost: 19456,
  });
  const verification_token = crypto.randomBytes(32).toString('hex');
  const token_expires = new Date(Date.now() + TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
  const profilePic = userData.profile_pic_path != null ? userData.profile_pic_path : null;

  const { rows } = await db.query(
    `INSERT INTO users (username, email, password_hash, profile_pic_path, verification_token, token_expires)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      userData.username,
      userData.email,
      password_hash,
      profilePic,
      verification_token,
      token_expires,
    ]
  );

  return { id: rows[0].id, verification_token };
}

/**
 * Finds a user by email address (case-insensitive, uses idx_email_lower).
 * @param {string} email - User's email (caller should pass lowercased)
 * @returns {Promise<UserRow|null>} The user row or null if not found
 */
async function findByEmail(email) {
  const lower = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const { rows } = await db.query(
    'SELECT id, username, email, password_hash, profile_pic_path, preferences, is_verified, verification_token, token_expires, last_login, created_at, role, pending_delete_at, deletion_cancel_token, deletion_midway_sent_at, deletion_warning_sent_at FROM users WHERE LOWER(email) = $1',
    [lower]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Finds a user by username (case-insensitive). Used for availability check.
 * @param {string} username
 * @returns {Promise<UserRow|null>}
 */
async function findByUsername(username) {
  const name = typeof username === 'string' ? username.trim() : '';
  if (!name) return null;
  const { rows } = await db.query(
    'SELECT id FROM users WHERE LOWER(username) = LOWER($1)',
    [name]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Finds a user by id. Useful when resolving JWT userId (e.g. Socket.io) to get username and profile_pic_path for the board.
 * @param {number} id - User id
 * @returns {Promise<UserRow|null>} The user row or null if not found
 */
async function findById(id) {
  const cached = getCachedUser(id);
  if (cached) return cached;
  const { rows } = await db.query(
    'SELECT id, username, email, password_hash, profile_pic_path, preferences, is_verified, verification_token, token_expires, last_login, created_at, role, pending_delete_at, deletion_cancel_token, deletion_midway_sent_at, deletion_warning_sent_at FROM users WHERE id = $1',
    [id]
  );
  const user = rows.length ? rows[0] : null;
  if (user) setCachedUser(id, user);
  return user;
}

/**
 * Verifies a user by token: sets is_verified to true and clears verification_token and token_expires.
 * @param {string} token - The verification_token sent to the user
 * @returns {Promise<UserRow|null>} The updated user row or null if token not found/invalid
 */
async function verify(token) {
  const { rows } = await db.query(
    'SELECT id FROM users WHERE verification_token = $1 AND (token_expires IS NULL OR token_expires > NOW())',
    [token]
  );
  if (!rows.length) return null;
  const userId = rows[0].id;

  // Atomic consume: matching on (id, token) means a concurrent second
  // verification request loses the race -- it sees affectedRows = 0 because
  // the first request already null'd verification_token. Without this, two
  // requests racing the same token could both succeed (idempotent here, but
  // the same shape is used by resetPassword where idempotency would be a bug).
  const result = await db.query(
    'UPDATE users SET is_verified = TRUE, verification_token = NULL, token_expires = NULL WHERE id = $1 AND verification_token = $2',
    [userId, token]
  );
  if (result.rowCount === 0) return null;
  invalidateUserCache(userId);

  const { rows: updated } = await db.query(
    'SELECT id, username, email, password_hash, profile_pic_path, preferences, is_verified, verification_token, token_expires, last_login, created_at, role, pending_delete_at, deletion_cancel_token, deletion_midway_sent_at, deletion_warning_sent_at FROM users WHERE id = $1',
    [userId]
  );
  return updated.length ? updated[0] : null;
}

/**
 * Regenerates verification token for an unverified user. Used for resend-verification.
 * @param {string} email - User email (lowercased)
 * @returns {Promise<{ verification_token: string }|null>} New token or null if user not found/already verified
 */
async function regenerateVerificationToken(email) {
  const lower = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const { rows } = await db.query(
    'SELECT id FROM users WHERE LOWER(email) = $1 AND is_verified = FALSE',
    [lower]
  );
  if (!rows.length) return null;

  const verification_token = crypto.randomBytes(32).toString('hex');
  const token_expires = new Date(Date.now() + TOKEN_EXPIRY_HOURS * 60 * 60 * 1000);
  await db.query(
    'UPDATE users SET verification_token = $1, token_expires = $2 WHERE id = $3',
    [verification_token, token_expires, rows[0].id]
  );
  invalidateUserCache(rows[0].id);
  return { verification_token };
}

/**
 * Sets a password-reset token for the user (reuses verification_token and token_expires).
 * @param {string} email - User email (lowercased)
 * @returns {Promise<{ user: UserRow, token: string }|null>} User and token, or null if not found
 */
async function setPasswordResetToken(email) {
  const lower = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const { rows } = await db.query(
    'SELECT id, username, email FROM users WHERE LOWER(email) = $1',
    [lower]
  );
  if (!rows.length) return null;

  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + PASSWORD_RESET_EXPIRY_HOURS * 60 * 60 * 1000);
  await db.query(
    'UPDATE users SET verification_token = $1, token_expires = $2 WHERE id = $3',
    [token, expires, rows[0].id]
  );
  invalidateUserCache(rows[0].id);
  return { user: rows[0], token };
}

/**
 * Finds a user by password-reset token (verification_token) if not expired.
 * @param {string} token - The reset token from the email link
 * @returns {Promise<UserRow|null>}
 */
async function findByPasswordResetToken(token) {
  if (!token || typeof token !== 'string') return null;
  const { rows } = await db.query(
    'SELECT id, username, email, password_hash, profile_pic_path, preferences, is_verified, verification_token, token_expires, last_login, created_at, role, pending_delete_at, deletion_cancel_token, deletion_midway_sent_at, deletion_warning_sent_at FROM users WHERE verification_token = $1 AND token_expires IS NOT NULL AND token_expires > NOW()',
    [token]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Updates last_login to NOW() for the given user.
 * @param {number} userId
 * @returns {Promise<void>}
 */
async function updateLastLogin(userId) {
  await db.query('UPDATE users SET last_login = NOW() WHERE id = $1', [userId]);
  invalidateUserCache(userId);
}

/**
 * Updates user preferences JSON (e.g. language, accessibility).
 * Merges with existing preferences; replaces only provided keys.
 * @param {number} userId - User id
 * @param {Object} updates - Preferences to merge (e.g. { language: 'fr' })
 * @returns {Promise<void>}
 */
async function updatePreferences(userId, updates) {
  const { rows } = await db.query(
    'SELECT preferences FROM users WHERE id = $1',
    [userId]
  );
  if (!rows.length) return;
  const current = rows[0].preferences ? (typeof rows[0].preferences === 'object' ? rows[0].preferences : JSON.parse(rows[0].preferences)) : {};
  const merged = { ...current, ...updates };
  await db.query(
    'UPDATE users SET preferences = $1 WHERE id = $2',
    [JSON.stringify(merged), userId]
  );
  invalidateUserCache(userId);
}

/**
 * Updates profile fields: username and/or profile_pic_path. Only provided keys are updated.
 * @param {number} userId - User id
 * @param {{ username?: string, profile_pic_path?: string|null }} updates - Fields to update
 * @returns {Promise<boolean>} True if at least one field was updated
 */
async function updateProfile(userId, updates) {
  if (!updates || (updates.username === undefined && updates.profile_pic_path === undefined)) return false;
  const setClauses = [];
  const values = [];
  if (updates.username !== undefined) {
    values.push(updates.username.trim());
    setClauses.push(`username = $${values.length}`);
  }
  if (updates.profile_pic_path !== undefined) {
    values.push(updates.profile_pic_path);
    setClauses.push(`profile_pic_path = $${values.length}`);
  }
  if (setClauses.length === 0) return false;
  values.push(userId);
  await db.query(
    `UPDATE users SET ${setClauses.join(', ')} WHERE id = $${values.length}`,
    values
  );
  invalidateUserCache(userId);
  return true;
}

/**
 * Schedules a soft account deletion. Sets `pending_delete_at = NOW() +
 * graceDays`, generates a single-use cancel token, and clears any prior
 * lifecycle-email idempotency flags so the reaper can re-send if the user
 * cycles delete -> cancel -> delete again.
 *
 * @param {number} userId
 * @param {number} [graceDays=30]
 * @returns {Promise<{ pending_delete_at: Date, deletion_cancel_token: string }|null>}
 */
async function softDelete(userId, graceDays = 30) {
  const days = Number.isInteger(graceDays) && graceDays > 0 ? graceDays : 30;
  const token = crypto.randomBytes(32).toString('hex');
  const result = await db.query(
    `UPDATE users
       SET pending_delete_at = NOW() + make_interval(days => $1),
           deletion_cancel_token = $2,
           deletion_midway_sent_at = NULL,
           deletion_warning_sent_at = NULL
     WHERE id = $3 AND pending_delete_at IS NULL`,
    [days, token, userId]
  );
  if (result.rowCount === 0) return null;
  invalidateUserCache(userId);
  const { rows } = await db.query(
    'SELECT pending_delete_at, deletion_cancel_token FROM users WHERE id = $1',
    [userId]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Clears soft-delete state on a user. Atomic: a concurrent second cancel sees
 * affectedRows = 0. Used by both the in-app cancel flow and the email-link
 * cancel flow (the latter calls findByDeletionCancelToken first).
 *
 * @param {number} userId
 * @returns {Promise<boolean>} true if deletion was cleared, false if not pending
 */
async function cancelDeletion(userId) {
  const result = await db.query(
    `UPDATE users
       SET pending_delete_at = NULL,
           deletion_cancel_token = NULL,
           deletion_midway_sent_at = NULL,
           deletion_warning_sent_at = NULL
     WHERE id = $1 AND pending_delete_at IS NOT NULL`,
    [userId]
  );
  if (result.rowCount === 0) return false;
  invalidateUserCache(userId);
  return true;
}

/**
 * Looks up a user by their cancel token. Token is single-use; once consumed
 * by cancelDeletion the column is null. Token is only meaningful while
 * pending_delete_at is in the future.
 *
 * @param {string} token
 * @returns {Promise<UserRow|null>}
 */
async function findByDeletionCancelToken(token) {
  if (!token || typeof token !== 'string') return null;
  const { rows } = await db.query(
    `SELECT id, username, email, password_hash, profile_pic_path, preferences, is_verified, verification_token, token_expires, last_login, created_at, role, pending_delete_at, deletion_cancel_token, deletion_midway_sent_at, deletion_warning_sent_at
       FROM users
      WHERE deletion_cancel_token = $1
        AND pending_delete_at IS NOT NULL
        AND pending_delete_at > NOW()`,
    [token]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Returns rooms the user created where at least one OTHER user has journaled.
 * Used as a guard before scheduling deletion: the user must clean up these
 * rooms first because cascade-delete on `users` would silently destroy other
 * players' journal entries via `rooms.created_by ON DELETE CASCADE` then
 * `journals.room_id ON DELETE CASCADE`.
 *
 * @param {number} userId
 * @returns {Promise<Array<{ id: number, room_code: string, room_name: string }>>}
 */
async function findOwnedRoomsWithOthersJournals(userId) {
  const { rows } = await db.query(
    `SELECT r.id, r.room_code, r.room_name
       FROM rooms r
      WHERE r.created_by = $1
        AND EXISTS (
          SELECT 1 FROM journals j
           WHERE j.room_id = r.id
             AND j.user_id <> $2
        )
      ORDER BY r.last_activity DESC`,
    [userId, userId]
  );
  return rows;
}

/**
 * Admin panel: every user currently in the grace window. Includes both
 * accounts whose deletion is in the future and any whose deletion is overdue
 * (the reaper hasn't fired yet).
 *
 * @returns {Promise<Array<{ id: number, username: string, email: string, pending_delete_at: Date, deletion_midway_sent_at: Date|null, deletion_warning_sent_at: Date|null }>>}
 */
async function listPendingDeletions() {
  const { rows } = await db.query(
    `SELECT id, username, email, pending_delete_at, deletion_midway_sent_at, deletion_warning_sent_at
       FROM users
      WHERE pending_delete_at IS NOT NULL
      ORDER BY pending_delete_at ASC`
  );
  return rows;
}

/**
 * Reaper: rows that need the day-15 midway email today. The window matches
 * "halfway or later through the grace period" — pending_delete_at minus 15
 * days has passed, but the row hasn't been emailed yet.
 *
 * @returns {Promise<Array<{ id: number, username: string, email: string, preferences: object, pending_delete_at: Date, deletion_cancel_token: string }>>}
 */
async function findDeletionsDueForMidwayEmail() {
  const { rows } = await db.query(
    `SELECT id, username, email, preferences, pending_delete_at, deletion_cancel_token
       FROM users
      WHERE pending_delete_at IS NOT NULL
        AND deletion_midway_sent_at IS NULL
        AND pending_delete_at - INTERVAL '15 days' <= NOW()
        AND pending_delete_at > NOW()`
  );
  return rows;
}

/**
 * Reaper: rows that need the day-27 final-warning email today (3 days before
 * the scheduled purge).
 */
async function findDeletionsDueForWarningEmail() {
  const { rows } = await db.query(
    `SELECT id, username, email, preferences, pending_delete_at, deletion_cancel_token
       FROM users
      WHERE pending_delete_at IS NOT NULL
        AND deletion_warning_sent_at IS NULL
        AND pending_delete_at - INTERVAL '3 days' <= NOW()
        AND pending_delete_at > NOW()`
  );
  return rows;
}

/**
 * Reaper: rows whose grace window has expired and that should be hard-deleted.
 * Returns minimal columns; callers fetch more if they need to send the
 * completed email before the row disappears.
 */
async function findDeletionsDueForPurge() {
  const { rows } = await db.query(
    `SELECT id, username, email, preferences
       FROM users
      WHERE pending_delete_at IS NOT NULL
        AND pending_delete_at <= NOW()`
  );
  return rows;
}

/**
 * Reaper idempotency: marks a user's midway/warning email as sent so re-runs
 * of the cron don't re-send. Atomic via the column condition.
 *
 * @param {number} userId
 * @param {'midway'|'warning'} kind
 * @returns {Promise<boolean>}
 */
async function markDeletionEmailSent(userId, kind) {
  const column = kind === 'midway' ? 'deletion_midway_sent_at' : kind === 'warning' ? 'deletion_warning_sent_at' : null;
  if (!column) return false;
  const result = await db.query(
    `UPDATE users SET ${column} = NOW() WHERE id = $1 AND ${column} IS NULL AND pending_delete_at IS NOT NULL`,
    [userId]
  );
  if (result.rowCount === 0) return false;
  invalidateUserCache(userId);
  return true;
}

/**
 * Hard-deletes a user row. Cascades to `rooms` (via `created_by`) and
 * `journals` (via `user_id`). Caller is responsible for any pre-delete side
 * effects (avatar files, completed-deletion email).
 *
 * @param {number} userId
 * @returns {Promise<boolean>} true if a row was deleted
 */
async function hardDelete(userId) {
  const result = await db.query('DELETE FROM users WHERE id = $1', [userId]);
  invalidateUserCache(userId);
  return result.rowCount > 0;
}

module.exports = {
  create,
  findByEmail,
  findByUsername,
  findById,
  verify,
  regenerateVerificationToken,
  setPasswordResetToken,
  findByPasswordResetToken,
  updateLastLogin,
  updatePreferences,
  updateProfile,
  softDelete,
  cancelDeletion,
  findByDeletionCancelToken,
  findOwnedRoomsWithOthersJournals,
  listPendingDeletions,
  findDeletionsDueForMidwayEmail,
  findDeletionsDueForWarningEmail,
  findDeletionsDueForPurge,
  markDeletionEmailSent,
  hardDelete,
  invalidateUserCache,
  clearUserCache,
};
