/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Append-only audit log of researcher and admin actions inside research rooms:
 * journal reads, demographic reads, researcher-tag grant or revoke, and
 * demographic-question configuration. Mirrors consentModel (SCHEMA.sql §11):
 * one row per action, never updated. Rows are removed by the actor/room FK
 * cascade on hard-delete; target_user_id is SET NULL so a read record survives
 * (anonymised) if the subject deletes their account.
 */
const db = require('../db.js');

const ACTIONS = Object.freeze([
  'read_journal',
  'read_demographics',
  'grant_researcher',
  'revoke_researcher',
  'config_demographics',
]);

function assertAction(action) {
  if (!ACTIONS.includes(action)) {
    throw new Error(`Unknown researcher action: ${action}`);
  }
}

/**
 * Record a single researcher/admin action. Append-only.
 * @param {{ actorUserId: number, targetUserId?: number|null, roomId: number, action: string, detail?: object|null, ip?: string|null }} args
 * @returns {Promise<void>}
 */
async function record({ actorUserId, targetUserId = null, roomId, action, detail = null, ip = null }) {
  assertAction(action);
  await db.query(
    `INSERT INTO researcher_events (actor_user_id, target_user_id, room_id, action, detail, ip)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [actorUserId, targetUserId, roomId, action, detail ? JSON.stringify(detail) : null, ip]
  );
}

/**
 * Audit rows for a room, newest first. For a future oversight view.
 * @param {number} roomId
 * @returns {Promise<Array<object>>}
 */
async function listForRoom(roomId) {
  const { rows } = await db.query(
    `SELECT id, actor_user_id, target_user_id, room_id, action, detail, created_at, ip
       FROM researcher_events WHERE room_id = $1 ORDER BY created_at DESC, id DESC`,
    [roomId]
  );
  return rows;
}

module.exports = { ACTIONS, record, listForRoom };
