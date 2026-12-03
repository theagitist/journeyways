/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room service: aggregated room list with author and participant stats for admin oversight.
 */
const db = require('../db.js');

/** Consider a room "active" if last_activity is within this many days. */
const ACTIVE_DAYS_THRESHOLD = 14;

/**
 * Returns all rooms with author name, participant count, ordered by last_activity DESC.
 * Uses rooms.last_activity column; is_active is derived for the view.
 *
 * @returns {Promise<Array<{ id: number, room_name: string, room_code: string, created_at: string, last_activity: string|null, created_by: number, author_username: string|null, participant_count: number, is_active: boolean }>>}
 */
async function getAllRoomsWithStats() {
  // Single GROUP BY join instead of a correlated subquery: the previous shape
  // re-counted journals once per room row, which scales linearly with rooms
  // and starts dominating the admin-rooms page as the table grows. Explicit
  // columns drop the large current_state JSON we never read here.
  const { rows } = await db.query(
    `SELECT
       r.id, r.room_name, r.room_code, r.is_private, r.created_by, r.created_at, r.last_activity,
       u.username AS author_name,
       COUNT(j.id) AS participant_count
     FROM rooms r
     LEFT JOIN users u ON r.created_by = u.id
     LEFT JOIN journals j ON j.room_id = r.id
     GROUP BY r.id, u.username
     ORDER BY r.last_activity DESC`
  );

  const now = Date.now();
  const activeThresholdMs = ACTIVE_DAYS_THRESHOLD * 24 * 60 * 60 * 1000;

  return rows.map((row) => {
    const lastActivity = row.last_activity
      ? new Date(row.last_activity).getTime()
      : row.created_at
        ? new Date(row.created_at).getTime()
        : null;
    const is_active =
      lastActivity != null && now - lastActivity <= activeThresholdMs;

    return {
      id: row.id,
      room_name: row.room_name,
      room_code: row.room_code,
      created_at: row.created_at,
      last_activity: row.last_activity ?? null,
      created_by: row.created_by,
      author_username: row.author_name ?? null,
      participant_count: Number(row.participant_count) || 0,
      is_active,
      is_private: Boolean(row.is_private),
    };
  });
}

module.exports = { getAllRoomsWithStats };
