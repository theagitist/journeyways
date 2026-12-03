/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Drawings: pictures players make in a room (see SCHEMA.sql §16). A picture
 * with an uploaded file in it starts 'pending' until a facilitator or
 * researcher reviews it; a drawn-only one starts 'approved'.
 */
const crypto = require('crypto');
const db = require('../db.js');

/** Stores a re-encoded WebP picture. Returns { id, status }. */
async function create({ roomId, userId, kind, image, uploaded }) {
  const id = crypto.randomUUID();
  const status = uploaded ? 'pending' : 'approved';
  await db.query(
    'INSERT INTO drawings (id, room_id, user_id, kind, image, uploaded, status) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, roomId, userId, kind, image, !!uploaded, status]
  );
  return { id, status };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One drawing of a room, without its picture, or null. */
async function find(id, roomId) {
  if (!UUID_RE.test(String(id))) return null;
  const { rows } = await db.query(
    'SELECT id, room_id, user_id, kind, uploaded, status FROM drawings WHERE id = $1 AND room_id = $2',
    [id, roomId]
  );
  return rows[0] || null;
}

/** One drawing of a room with its picture bytes, or null. */
async function findWithImage(id, roomId) {
  if (!UUID_RE.test(String(id))) return null;
  const { rows } = await db.query(
    'SELECT id, user_id, kind, status, image FROM drawings WHERE id = $1 AND room_id = $2',
    [id, roomId]
  );
  return rows[0] || null;
}

/** The pictures of a room waiting for review, oldest first, with the maker's character name. */
async function listPending(roomId) {
  const { rows } = await db.query(
    `SELECT d.id, d.kind, d.user_id, d.created_at, coalesce(j.character_data ->> 'my_name', '') AS character_name
       FROM drawings d LEFT JOIN journals j ON j.user_id = d.user_id AND j.room_id = d.room_id
      WHERE d.room_id = $1 AND d.status = 'pending' ORDER BY d.created_at`,
    [roomId]
  );
  return rows;
}

/** Approves or rejects a pending picture. Returns the row, or null. */
async function review(id, roomId, approve, reviewerId) {
  if (!UUID_RE.test(String(id))) return null;
  const { rows } = await db.query(
    `UPDATE drawings SET status = $3, reviewed_by = $4, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND room_id = $2 AND status = 'pending' RETURNING id, user_id, kind, status`,
    [id, roomId, approve ? 'approved' : 'rejected', reviewerId]
  );
  return rows[0] || null;
}

/** Deletes a player's own drawing (e.g. with the journal entry it belonged to). */
async function removeOwn(id, roomId, userId) {
  if (!UUID_RE.test(String(id))) return false;
  const res = await db.query('DELETE FROM drawings WHERE id = $1 AND room_id = $2 AND user_id = $3', [id, roomId, userId]);
  return res.rowCount > 0;
}

module.exports = { create, find, findWithImage, listPending, review, removeOwn, UUID_RE };
