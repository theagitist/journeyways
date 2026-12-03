/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Per-room researcher membership and reading. Researcher status is not a global
 * account role; it lives on the journals row for a (user, room) pair as
 * room_role. A "member" of a room is exactly a user with a journals row for it.
 *
 * Authorization rules enforced by callers (see researcherMiddleware and
 * researcherController):
 *  - The creator of a research room is permanently a researcher (set at
 *    creation in roomModel.createWithJournal) and can never be revoked.
 *  - A researcher-of-this-room or a global admin may grant or revoke the tag on
 *    other members.
 * Reading (readAllJournalsForRoom / readOneJournalForRoom) returns private
 * journal content and demographic answers and must only be called behind those
 * authorization checks.
 */
const db = require('../db.js');

/**
 * Lists every member of a room with their per-room and account-level roles.
 * @param {number} roomId
 * @returns {Promise<Array<{ userId: number, username: string, roomRole: string, isAdmin: boolean, isCreator: boolean }>>}
 */
async function listRoomMembers(roomId) {
  const { rows } = await db.query(
    `SELECT j.user_id, u.username, j.room_role, u.role AS account_role, r.created_by
       FROM journals j
       JOIN users u ON u.id = j.user_id
       JOIN rooms r ON r.id = j.room_id
      WHERE j.room_id = $1
      ORDER BY u.username ASC`,
    [roomId]
  );
  return rows.map((row) => ({
    userId: row.user_id,
    username: row.username,
    roomRole: row.room_role,
    isAdmin: row.account_role === 'admin',
    isCreator: row.user_id === row.created_by,
  }));
}

/**
 * Researchers of a room (members with room_role='researcher', which always
 * includes the creator of a research room). Used for the join-time trust
 * warning and tag displays. Names only.
 * @param {number} roomId
 * @returns {Promise<Array<{ userId: number, username: string, isCreator: boolean }>>}
 */
async function listResearchers(roomId) {
  const { rows } = await db.query(
    `SELECT j.user_id, u.username, r.created_by
       FROM journals j
       JOIN users u ON u.id = j.user_id
       JOIN rooms r ON r.id = j.room_id
      WHERE j.room_id = $1 AND j.room_role = 'researcher'
      ORDER BY (j.user_id = r.created_by) DESC, u.username ASC`,
    [roomId]
  );
  return rows.map((row) => ({
    userId: row.user_id,
    username: row.username,
    isCreator: row.user_id === row.created_by,
  }));
}

/**
 * The caller's room_role for a room, or null if they are not a member.
 * @param {number} userId
 * @param {number} roomId
 * @returns {Promise<'player'|'researcher'|null>}
 */
async function getRoomRole(userId, roomId) {
  const { rows } = await db.query(
    'SELECT room_role FROM journals WHERE user_id = $1 AND room_id = $2',
    [userId, roomId]
  );
  return rows.length ? rows[0].room_role : null;
}

/**
 * True when the user is a researcher of the room.
 * @param {number} userId
 * @param {number} roomId
 * @returns {Promise<boolean>}
 */
async function isRoomResearcher(userId, roomId) {
  return (await getRoomRole(userId, roomId)) === 'researcher';
}

/**
 * True once at least one member of the room has submitted demographic answers.
 * Demographic questions lock at this point: changing them would alter what
 * earlier participants consented to answering.
 * @param {number} roomId
 * @returns {Promise<boolean>}
 */
async function hasDemographicAnswers(roomId) {
  const { rows } = await db.query(
    'SELECT 1 FROM journals WHERE room_id = $1 AND demographic_answers IS NOT NULL LIMIT 1',
    [roomId]
  );
  return rows.length > 0;
}

/**
 * Sets a member's room_role. Caller must enforce authorization and the
 * creator-protection invariant before calling.
 * @param {number} userId - target member
 * @param {number} roomId
 * @param {'player'|'researcher'} nextRole
 * @returns {Promise<boolean>} true if a member row was updated
 */
async function setRoomRole(userId, roomId, nextRole) {
  const role = nextRole === 'researcher' ? 'researcher' : 'player';
  const res = await db.query(
    'UPDATE journals SET room_role = $1 WHERE user_id = $2 AND room_id = $3',
    [role, userId, roomId]
  );
  return res.rowCount > 0;
}

function parseJournalRow(row) {
  // jsonb columns arrive already parsed from node-postgres.
  return {
    userId: row.user_id,
    username: row.username,
    roomRole: row.room_role,
    characterData: row.character_data,
    storyEntries: row.story_entries,
    reflectionData: row.reflection_data,
    demographicAnswers: row.demographic_answers,
    researchConsent: row.research_consent || null, // only selected by readOneJournalForRoom
    updatedAt: row.updated_at,
  };
}

/**
 * All members' journals + demographics for a room, for the researcher reading
 * surface. Authorization is the caller's responsibility.
 * @param {number} roomId
 * @returns {Promise<Array<object>>}
 */
async function readAllJournalsForRoom(roomId) {
  const { rows } = await db.query(
    `SELECT j.user_id, u.username, j.room_role, j.character_data, j.story_entries,
            j.reflection_data, j.demographic_answers, j.updated_at
       FROM journals j
       JOIN users u ON u.id = j.user_id
      WHERE j.room_id = $1
      ORDER BY u.username ASC`,
    [roomId]
  );
  return rows.map(parseJournalRow);
}

/**
 * A single member's journal + demographics for a room, or null if the target
 * is not a member. Authorization is the caller's responsibility.
 * @param {number} targetUserId
 * @param {number} roomId
 * @returns {Promise<object|null>}
 */
async function readOneJournalForRoom(targetUserId, roomId) {
  const { rows } = await db.query(
    `SELECT j.user_id, u.username, j.room_role, j.character_data, j.story_entries,
            j.reflection_data, j.demographic_answers, j.research_consent, j.updated_at
       FROM journals j
       JOIN users u ON u.id = j.user_id
      WHERE j.room_id = $1 AND j.user_id = $2`,
    [roomId, targetUserId]
  );
  return rows.length ? parseJournalRow(rows[0]) : null;
}

module.exports = {
  listRoomMembers,
  listResearchers,
  getRoomRole,
  isRoomResearcher,
  hasDemographicAnswers,
  setRoomRole,
  readAllJournalsForRoom,
  readOneJournalForRoom,
};
