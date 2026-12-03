/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room invitations by email (SCHEMA.sql §12). A creator invites someone by
 * email; one active invitation per (room, email). Re-inviting refreshes the
 * token and clears any prior acceptance. An invitation is "pending" until a
 * membership is created for it (accepted_at set). Open-play invitations are
 * honoured automatically when a matching account verifies; research-room
 * invitations are honoured through the consent interstitial.
 */
const crypto = require('node:crypto');
const db = require('../db.js');

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** A URL-safe single-use token for the email accept link. */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Creates or refreshes an invitation for (room, email). Returns the token.
 * @param {{ roomId: number, email: string, invitedBy: number }} args
 * @returns {Promise<{ token: string, email: string }>}
 */
async function invite({ roomId, email, invitedBy }) {
  const normalized = normalizeEmail(email);
  const token = generateToken();
  await db.query(
    `INSERT INTO room_invitations (room_id, email, token, invited_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (room_id, email) DO UPDATE SET token = EXCLUDED.token, invited_by = EXCLUDED.invited_by,
       created_at = CURRENT_TIMESTAMP, accepted_at = NULL, accepted_user_id = NULL`,
    [roomId, normalized, token, invitedBy]
  );
  return { token, email: normalized };
}

/**
 * Looks up an invitation by its accept token, joined to the room so the caller
 * can route by purpose without a second query.
 * @param {string} token
 * @returns {Promise<{ id: number, room_id: number, email: string, accepted_at: Date|null, room_code: string, purpose: string }|null>}
 */
async function findByToken(token) {
  if (!token) return null;
  const { rows } = await db.query(
    `SELECT i.id, i.room_id, i.email, i.accepted_at, r.room_code, r.purpose
       FROM room_invitations i JOIN rooms r ON r.id = i.room_id
      WHERE i.token = $1`,
    [String(token)]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Whether an invitation exists for (room, email), regardless of acceptance.
 * Used to let invited people past the room's availability gate.
 * @param {number} roomId
 * @param {string} email
 * @returns {Promise<boolean>}
 */
async function isInvited(roomId, email) {
  const { rows } = await db.query(
    'SELECT 1 FROM room_invitations WHERE room_id = $1 AND email = $2 LIMIT 1',
    [roomId, normalizeEmail(email)]
  );
  return rows.length > 0;
}

/**
 * Lists a room's invitations for the management UI, newest first.
 * @param {number} roomId
 * @returns {Promise<Array<{ email: string, accepted_at: Date|null, created_at: Date }>>}
 */
async function listForRoom(roomId) {
  const { rows } = await db.query(
    'SELECT email, accepted_at, created_at FROM room_invitations WHERE room_id = $1 ORDER BY created_at DESC',
    [roomId]
  );
  return rows;
}

/**
 * Pending (unaccepted) invitations for an email, joined to room purpose/code.
 * @param {string} email
 * @returns {Promise<Array<{ id: number, room_id: number, room_code: string, purpose: string }>>}
 */
async function pendingForEmail(email) {
  const { rows } = await db.query(
    `SELECT i.id, i.room_id, r.room_code, r.purpose
       FROM room_invitations i JOIN rooms r ON r.id = i.room_id
      WHERE i.email = $1 AND i.accepted_at IS NULL`,
    [normalizeEmail(email)]
  );
  return rows;
}

/**
 * Marks the invitation for (room, email) accepted by a user, if still pending.
 * @param {number} roomId
 * @param {string} email
 * @param {number} userId
 * @returns {Promise<void>}
 */
async function markAccepted(roomId, email, userId) {
  await db.query(
    `UPDATE room_invitations SET accepted_at = NOW(), accepted_user_id = $1
      WHERE room_id = $2 AND email = $3 AND accepted_at IS NULL`,
    [userId, roomId, normalizeEmail(email)]
  );
}

module.exports = {
  normalizeEmail,
  invite,
  findByToken,
  isInvited,
  listForRoom,
  pendingForEmail,
  markAccepted,
};
