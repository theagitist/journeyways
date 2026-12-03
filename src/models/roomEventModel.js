/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Append-only access to room_events (SCHEMA.sql §14): the durable activity log.
 * This model only inserts and selects; it holds no list of event kinds. The set
 * of events lives in one place, the registry in src/utils/roomEventLog.js, which
 * validates the type when it builds the descriptions (an unknown type throws
 * there and never reaches record). Descriptions are name-free and title-free; the
 * actor is named by their CHARACTER's name (character_name), never the account's
 * username: the log holds no player names. Rows cascade away with the account or
 * room.
 */
const db = require('../db.js');

// created_at is a `timestamp` (wall-clock, no zone) written by PostgreSQL in the
// session's zone. It is read back through AT TIME ZONE so PostgreSQL, not Node,
// turns it into an instant: Node's own zone rules can lag behind (in November
// 2026 they were an hour off for America/Vancouver), which put every log time an
// hour in the future.

/**
 * Record one room event. Append-only; returns the new row's id and timestamp so
 * the caller can broadcast a complete entry to the room.
 * @param {{ roomId: number|null, userId: number, characterName: string, eventType: string,
 *   detail?: object|null, short: string, long: string }} args
 * @returns {Promise<{ id: number, created_at: Date }>}
 */
async function record({ roomId = null, userId, characterName, eventType, detail = null, short, long }) {
  const { rows } = await db.query(
    `INSERT INTO room_events
       (room_id, user_id, character_name, event_type, detail, description_short, description_long)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, created_at AT TIME ZONE current_setting('TimeZone') AS created_at`,
    [roomId, userId, characterName || '', eventType, detail ? JSON.stringify(detail) : null, short, long]
  );
  return rows[0];
}

/**
 * Recent events for a room, newest first, to seed a client's history on join.
 * @param {number} roomId
 * @param {number} [limit=40]
 * @returns {Promise<Array<object>>}
 */
async function recentForRoom(roomId, limit = 40) {
  const { rows } = await db.query(
    `SELECT id, user_id, character_name, event_type, detail,
            description_short, description_long,
            created_at AT TIME ZONE current_setting('TimeZone') AS created_at
       FROM room_events
      WHERE room_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [roomId, limit]
  );
  return rows;
}

module.exports = { record, recentForRoom };
