/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Research rooms are playable only while a researcher is in them. With no
 * researcher present the room is read-only: players can open and read everything, but no write goes through,
 * so nobody can return alone and change what a session made.
 *
 * When the last researcher goes, the room stays writable for a while:
 * - left on purpose (they confirmed the warning): players are told at once and
 *   the room becomes read-only after COUNTDOWN_MS;
 * - lost connection: a silent GRACE_MS first, to absorb a reconnect, then the
 *   same warning and countdown.
 * A researcher coming back cancels the countdown, or reopens a read-only room.
 *
 * State is in this process, like presence.js (PM2 cluster mode would need a
 * shared store). After a restart a research room is read-only until a
 * researcher's socket rejoins.
 */
const presence = require('./presence.js');

const GRACE_MS = 30 * 1000;
const COUNTDOWN_MS = 60 * 1000;
const PREFIX = 'room:';

const pending = new Map(); // roomCode -> { timer, until: number|null }

function researcherPresent(roomCode) {
  return presence.listRoom(roomCode).some((m) => m.isResearcher);
}

/** True when writes to this room must be refused. Open-play rooms never are. */
function isReadOnly(room) {
  if (!room || room.purpose !== 'research') return false;
  return !researcherPresent(room.room_code) && !pending.has(room.room_code);
}

/** The state a client needs on join: { readOnly, until } (until: ms epoch of a running countdown). */
function state(room) {
  const p = room && pending.get(room.room_code);
  return { readOnly: isReadOnly(room), until: (p && p.until) || null };
}

function clear(roomCode) {
  const p = pending.get(roomCode);
  if (p) clearTimeout(p.timer);
  pending.delete(roomCode);
}

function startCountdown(io, roomCode) {
  const until = Date.now() + COUNTDOWN_MS;
  const timer = setTimeout(() => {
    pending.delete(roomCode);
    if (!researcherPresent(roomCode)) io.to(PREFIX + roomCode).emit('room-locked', { roomCode });
  }, COUNTDOWN_MS);
  if (typeof timer.unref === 'function') timer.unref();
  pending.set(roomCode, { timer, until });
  io.to(PREFIX + roomCode).emit('room-lock-pending', { roomCode, seconds: COUNTDOWN_MS / 1000, until });
}

/** A researcher's last socket left a research room. No-op while another researcher remains. */
function researcherLeft(io, roomCode, onPurpose) {
  if (researcherPresent(roomCode) || pending.has(roomCode)) return;
  if (onPurpose) return startCountdown(io, roomCode);
  const timer = setTimeout(() => {
    pending.delete(roomCode);
    if (!researcherPresent(roomCode)) startCountdown(io, roomCode);
  }, GRACE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  pending.set(roomCode, { timer, until: null });
}

/** A researcher is in the room (again): the room is writable. */
function researcherJoined(io, roomCode) {
  clear(roomCode);
  io.to(PREFIX + roomCode).emit('room-writable', { roomCode });
}

/** Test-only. */
function _resetForTests() {
  for (const code of [...pending.keys()]) clear(code);
}

module.exports = { isReadOnly, state, researcherLeft, researcherJoined, GRACE_MS, COUNTDOWN_MS, _resetForTests };
