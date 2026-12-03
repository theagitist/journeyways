/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * In-memory room presence: who's currently connected to which room.
 *
 * Keyed by roomCode → Map<userId, { username, avatarUrl, sockets: Set<socketId> }>.
 * A user with multiple tabs holds multiple socketIds; they only count as
 * "joined" on the first socket and "left" on the last one. State lives in
 * this process; PM2 cluster mode would need a shared store (Redis), same as
 * the rate-limiter.
 */

/** @type {Map<string, Map<number, { username: string, avatarUrl: string, isCreator: boolean, isResearcher: boolean, isAdmin: boolean, sockets: Set<string> }>>} */
const rooms = new Map();

/**
 * Adds a socket for a user in a room. Role flags (isCreator, isResearcher,
 * isAdmin) are a snapshot taken on the user's first socket and travel with the
 * roster so clients can render tags next to usernames. They reflect the state
 * at join time; a later grant/revoke shows on the next reconnect.
 * @returns {{ firstForUser: boolean, member: { userId: number, username: string, avatarUrl: string, isCreator: boolean, isResearcher: boolean, isAdmin: boolean } }}
 */
function addSocket(roomCode, socketId, user) {
  let room = rooms.get(roomCode);
  if (!room) {
    room = new Map();
    rooms.set(roomCode, room);
  }
  let entry = room.get(user.id);
  let firstForUser = false;
  if (!entry) {
    entry = {
      username: user.username,
      avatarUrl: user.avatarUrl,
      isCreator: !!user.isCreator,
      isResearcher: !!user.isResearcher,
      isAdmin: !!user.isAdmin,
      sockets: new Set(),
    };
    room.set(user.id, entry);
    firstForUser = true;
  }
  entry.sockets.add(socketId);
  return {
    firstForUser,
    member: {
      userId: user.id,
      username: entry.username,
      avatarUrl: entry.avatarUrl,
      isCreator: entry.isCreator,
      isResearcher: entry.isResearcher,
      isAdmin: entry.isAdmin,
    },
  };
}

/**
 * Updates a member's live role flags in place (e.g. after a grant/revoke), so a
 * later roster snapshot reflects the change. No-op if the user is not currently
 * present in the room.
 * @param {string} roomCode
 * @param {number} userId
 * @param {{ isResearcher?: boolean }} flags
 * @returns {boolean} true if a present member was updated
 */
function updateRole(roomCode, userId, flags) {
  const room = rooms.get(roomCode);
  if (!room) return false;
  const entry = room.get(userId);
  if (!entry) return false;
  if (typeof flags.isResearcher === 'boolean') entry.isResearcher = flags.isResearcher;
  return true;
}

/**
 * Removes a socket. If it was the user's last socket in the room, drops the user.
 * @returns {{ lastForUser: boolean, userId: number } | null} null if nothing was tracked
 */
function removeSocket(roomCode, socketId, userId) {
  const room = rooms.get(roomCode);
  if (!room) return null;
  const entry = room.get(userId);
  if (!entry) return null;
  if (!entry.sockets.delete(socketId)) return null;
  if (entry.sockets.size === 0) {
    room.delete(userId);
    if (room.size === 0) rooms.delete(roomCode);
    return { lastForUser: true, userId };
  }
  return { lastForUser: false, userId };
}

/**
 * Snapshot of who's in a room. Order is insertion order (Map iteration).
 * @returns {Array<{ userId: number, username: string, avatarUrl: string, isCreator: boolean, isResearcher: boolean, isAdmin: boolean }>}
 */
function listRoom(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return [];
  const out = [];
  for (const [userId, entry] of room) {
    out.push({
      userId,
      username: entry.username,
      avatarUrl: entry.avatarUrl,
      isCreator: entry.isCreator,
      isResearcher: entry.isResearcher,
      isAdmin: entry.isAdmin,
    });
  }
  return out;
}

/** Test-only: clear all presence state. */
function _resetForTests() {
  rooms.clear();
}

module.exports = { addSocket, removeSocket, updateRole, listRoom, _resetForTests };
