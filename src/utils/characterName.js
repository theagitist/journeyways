/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The name a player's CHARACTER carries in a room (journals.character_data.my_name).
 * The game table and the activity log show and store this name, never the
 * account's username: the log must not hold a player's name. An empty string
 * means the character has no name yet; clients show a neutral "Someone".
 *
 * Cached per (room, user) because every logged table action needs it. The journal
 * controller calls set() when a player saves their character, so the cache never
 * serves a stale name.
 */
const db = require('../db.js');

const NAME_MAX = 50; // room_events.character_name is VARCHAR(50)
const cache = new Map(); // `${roomId}:${userId}` -> name

function clean(name) {
  return typeof name === 'string' ? name.trim().slice(0, NAME_MAX) : '';
}

/** @returns {Promise<string>} the character's name, or '' if none yet. */
async function get(userId, roomId) {
  const key = `${roomId}:${userId}`;
  if (cache.has(key)) return cache.get(key);
  const { rows } = await db.query(
    "SELECT character_data ->> 'my_name' AS name FROM journals WHERE user_id = $1 AND room_id = $2",
    [userId, roomId]
  );
  const name = clean(rows.length ? rows[0].name : '');
  cache.set(key, name);
  return name;
}

/** Records a freshly saved name. Returns the cleaned value. */
function set(userId, roomId, name) {
  const v = clean(name);
  cache.set(`${roomId}:${userId}`, v);
  return v;
}

module.exports = { get, set };
