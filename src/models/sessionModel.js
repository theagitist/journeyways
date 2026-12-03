/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room session model: scheduled play times for a room. A room organizer (the
 * creator) schedules upcoming sessions; the dashboard surfaces the next one to
 * every member. Times are stored as "YYYY-MM-DD HH:MM:SS" strings in server
 * local time, exactly like rooms.available_at. Append/remove only; no
 * recurrence yet. All access goes through the shared pool in src/db.js.
 */
const db = require('../db.js');

/**
 * Schedules a session for a room.
 * @param {{ roomId: number, scheduledAt: string, title?: string|null, createdBy: number }} input
 *   scheduledAt is a normalized "YYYY-MM-DD HH:MM:SS" string (server local time).
 * @returns {Promise<number>} The new session id.
 */
async function create({ roomId, scheduledAt, title = null, createdBy }) {
  const cleanTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : null;
  const { rows } = await db.query(
    'INSERT INTO room_sessions (room_id, scheduled_at, title, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
    [roomId, scheduledAt, cleanTitle, createdBy]
  );
  return rows[0].id;
}

/**
 * Returns the next upcoming session for each of the given room ids, as a map
 * keyed by room_id. Only sessions at or after now are considered. One query,
 * no N+1.
 * @param {number[]} roomIds
 * @returns {Promise<Object<number, { scheduled_at: Date, title: string|null }>>}
 */
async function nextForRoomIds(roomIds) {
  if (!Array.isArray(roomIds) || roomIds.length === 0) return {};
  // Join each room's earliest upcoming time back to its row to also pull the
  // optional title. The room id list is passed as an array and matched with
  // = ANY($1), the Postgres equivalent of an IN-list expansion.
  const { rows } = await db.query(
    `SELECT rs.room_id, rs.scheduled_at, rs.title
       FROM room_sessions rs
       INNER JOIN (
         SELECT room_id, MIN(scheduled_at) AS m
           FROM room_sessions
          WHERE room_id = ANY($1) AND scheduled_at >= NOW()
          GROUP BY room_id
       ) x ON x.room_id = rs.room_id AND x.m = rs.scheduled_at`,
    [roomIds]
  );
  const map = {};
  for (const r of rows) {
    // Guard against two sessions at the identical minute: keep the first seen.
    if (!map[r.room_id]) map[r.room_id] = { scheduled_at: r.scheduled_at, title: r.title };
  }
  return map;
}

/**
 * Lists upcoming sessions for a single room, soonest first.
 * @param {number} roomId
 * @returns {Promise<Array<{ id: number, scheduled_at: Date, title: string|null, created_by: number|null }>>}
 */
async function listUpcomingForRoom(roomId) {
  const { rows } = await db.query(
    `SELECT id, scheduled_at, title, created_by
       FROM room_sessions
      WHERE room_id = $1 AND scheduled_at >= NOW()
      ORDER BY scheduled_at ASC`,
    [roomId]
  );
  return rows;
}

/**
 * Removes a session, scoped to its room so a session id from another room can
 * never be deleted through a mismatched room.
 * @param {number} id
 * @param {number} roomId
 * @returns {Promise<boolean>} True if a row was deleted.
 */
async function remove(id, roomId) {
  const result = await db.query(
    'DELETE FROM room_sessions WHERE id = $1 AND room_id = $2',
    [id, roomId]
  );
  return result.rowCount > 0;
}

module.exports = {
  create,
  nextForRoomIds,
  listUpcomingForRoom,
  remove,
};
