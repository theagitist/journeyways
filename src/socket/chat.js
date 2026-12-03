/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The text chat of a room. Messages are plain text, saved in chat_messages
 * (SCHEMA.sql §15) for every room, so they survive a reload and a restart of the
 * game. A message is named by the character's name, as the table and the
 * activity log are; the account's username is never stored. A room's chat is
 * deleted with the room, and a player's messages with their account.
 */
const db = require('../db.js');

const BODY_MAX = 500;
const PAGE = 100; // messages sent at a time: the latest when the room opens, then earlier ones on request

/** Plain text on one line, trimmed and capped. '' when nothing is left. */
function cleanBody(raw) {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, BODY_MAX);
}

// A research room keeps a record that a message was deleted (the study's data);
// any other room removes the row.
const isResearch = (room) => room.purpose === 'research';

/**
 * Adds a message. `characterName` is what gets stored; `user.username` (the
 * name the room already shows in its list of players) is only the on-screen
 * fallback while a character has no name. Returns the message, or null when the
 * body is empty.
 */
async function send(room, user, characterName, raw) {
  const body = cleanBody(raw);
  if (!body) return null;
  const { rows } = await db.query(
    `INSERT INTO chat_messages (room_id, user_id, character_name, body)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [room.id, user.id, characterName || '', body]
  );
  return { id: String(rows[0].id), by: user.id, name: characterName || user.username || '', body, at: rows[0].created_at };
}

/**
 * One page of a room's messages, oldest first: the latest ones, or with `before`
 * (a message id) the ones just before it. `more` says earlier messages exist.
 */
async function history(room, before) {
  const beforeId = (typeof before === 'string' && /^\d{1,9}$/.test(before)) ? Number(before) : null;
  const { rows } = await db.query(
    `SELECT m.id, m.user_id, COALESCE(NULLIF(m.character_name, ''), u.username) AS name, m.body, m.created_at
       FROM chat_messages m JOIN users u ON u.id = m.user_id
      WHERE m.room_id = $1 AND m.deleted_at IS NULL AND ($3::int IS NULL OR m.id < $3)
      ORDER BY m.id DESC
      LIMIT $2`,
    [room.id, PAGE + 1, beforeId]
  );
  const more = rows.length > PAGE;
  const messages = rows.slice(0, PAGE).reverse()
    .map((r) => ({ id: String(r.id), by: r.user_id, name: r.name, body: r.body, at: r.created_at }));
  return { messages, more, before: beforeId === null ? null : String(beforeId) };
}

/**
 * Deletes a message: its author can, and so can an organizer of the room. In a
 * research room the row stays (who removed it and when) without its text; in
 * any other room the row is removed. Returns true when something was deleted.
 */
async function remove(room, user, isOrganizer, id) {
  if (typeof id !== 'string' || !/^\d{1,9}$/.test(id)) return false;
  const where = 'id = $2 AND room_id = $3 AND deleted_at IS NULL AND ($4 OR user_id = $1)';
  const { rowCount } = await db.query(
    isResearch(room)
      ? `UPDATE chat_messages SET body = '', deleted_at = CURRENT_TIMESTAMP, deleted_by = $1 WHERE ${where}`
      : `DELETE FROM chat_messages WHERE ${where}`,
    [user.id, Number(id), room.id, !!isOrganizer]
  );
  return rowCount === 1;
}

module.exports = { send, history, remove, cleanBody, BODY_MAX, PAGE };
