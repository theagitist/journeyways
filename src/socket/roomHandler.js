/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Socket.io room handler: join-room, start-game, game-started broadcast.
 * Auth is enforced by socketAuth (io.use in server.js); every handler below
 * assumes socket.user is set. A small per-socket, per-event rate limit caps
 * how fast clients can call each handler: each one does DB work, so without
 * this a buggy or hostile client could amplify into a DB-level DoS.
 */
const roomModel = require('../models/roomModel.js');
const presence = require('./presence.js');
const roomLock = require('./roomLock.js');
const drawingModel = require('../models/drawingModel.js');
const drawingController = require('../controllers/drawingController.js');
const tableState = require('./tableState.js');
const chat = require('./chat.js');
const roomEventModel = require('../models/roomEventModel.js');
const { buildRoomEvent } = require('../utils/roomEventLog.js');
const characterName = require('../utils/characterName.js');
const { logger } = require('../config/logger.js');

const ROOM_PREFIX = 'room:';
// Separate channel for watchers (e.g. the dashboard) who want presence
// snapshots for a room without being inside the room itself. Sockets are
// added here via `watch-rooms`; presence-update is broadcast to this room
// alongside the in-room presence-join / presence-leave events.
const PRESENCE_PREFIX = 'presence:';
// Cap how many rooms a single socket may subscribe to per `watch-rooms`
// call. Far above any realistic dashboard size, low enough to bound the DB
// lookups (one journal check per code).
const MAX_WATCH_ROOMS = 50;

// Event name -> { windowMs, max }. Tune as handlers are added.
const EVENT_LIMITS = {
  'join-room': { windowMs: 10 * 1000, max: 10 },
  'start-game': { windowMs: 10 * 1000, max: 5 },
  'watch-rooms': { windowMs: 10 * 1000, max: 5 },
  'table-sync': { windowMs: 10 * 1000, max: 20 },
  'table-pick': { windowMs: 10 * 1000, max: 30 },
  'table-pick-move': { windowMs: 10 * 1000, max: 250 }, // held-item cursor stream (client-throttled ~20/s)
  'room-activity': { windowMs: 10 * 1000, max: 120 },  // moving/writing presence heartbeats
  'table-place': { windowMs: 10 * 1000, max: 30 },
  'table-move': { windowMs: 10 * 1000, max: 120 },
  'table-discard': { windowMs: 10 * 1000, max: 30 },
  'table-take-back': { windowMs: 10 * 1000, max: 30 },
  'table-put-back': { windowMs: 10 * 1000, max: 30 },
  'table-get-config': { windowMs: 10 * 1000, max: 20 },
  'table-set-black-count': { windowMs: 10 * 1000, max: 20 },
  'table-reshuffle-request': { windowMs: 10 * 1000, max: 5 },
  'table-reshuffle-abort': { windowMs: 10 * 1000, max: 10 },
  'table-reshuffle-keep': { windowMs: 10 * 1000, max: 20 },
  'table-create-tile': { windowMs: 10 * 1000, max: 10 },
  'table-piece-move': { windowMs: 10 * 1000, max: 30 },
  'table-setup-finish': { windowMs: 10 * 1000, max: 5 },
  'chat-send': { windowMs: 10 * 1000, max: 8 },
  'chat-history': { windowMs: 10 * 1000, max: 10 },
  'chat-delete': { windowMs: 10 * 1000, max: 20 },
  'researcher-leaving': { windowMs: 10 * 1000, max: 5 },
};

// A reshuffle is gated by a short countdown any player can abort (withholding
// consent). Module-scope so the request and the abort, which arrive on different
// sockets, share the same per-room timer.
const RESHUFFLE_MS = 5000;
// Longer when someone has kept cards: they are asked whether to keep them.
const RESHUFFLE_ASK_MS = 15000;
const reshuffleTimers = new Map(); // roomCode -> { timer, by, byName }

function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return code || null;
}

/**
 * Resolves a room the socket's user is a member of, or null. Same access gate
 * as join-room: the user must have a journal in the room. Used by the shared
 * table handlers so only members can read or mutate the table.
 * @returns {Promise<object|null>} the room row, or null
 */
async function memberRoom(socket, rawCode) {
  const ctx = await memberContext(socket, rawCode);
  return ctx ? ctx.room : null;
}

/**
 * memberRoom, but null while the room is read-only (a research room with no
 * researcher in it; see roomLock.js). Every handler that changes the room uses
 * this one; reads keep memberRoom.
 */
async function writableRoom(socket, rawCode) {
  const room = await memberRoom(socket, rawCode);
  return room && !roomLock.isReadOnly(room) ? room : null;
}

/**
 * The room plus the member's journal row (for the per-room role), or null for
 * non-members. `isFacilitator` is true for a researcher of a research room: they
 * run the session and do not play, so they get no playing piece and setup does
 * not wait for them.
 * @returns {Promise<{room: object, journal: object, isFacilitator: boolean}|null>}
 */
async function memberContext(socket, rawCode) {
  const roomCode = normalizeRoomCode(rawCode);
  if (!roomCode) return null;
  // Lean lookup: the table handlers only need the gate (membership) and the
  // phase, never the full current_state.table blob.
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return null;
  const journal = await roomModel.findMembership(socket.user.id, room.id);
  if (!journal) return null;
  const isFacilitator = room.purpose === 'research'
    && (room.created_by === socket.user.id || journal.room_role === 'researcher');
  return { room, journal, isFacilitator };
}

/**
 * Resolves a room plus whether the socket's user is an organizer of it: the
 * creator, a global admin, or a researcher of a research room. Organizers may
 * change Game Settings (black-card count, reshuffle). Returns null for non-members.
 * @returns {Promise<{room: object, isOrganizer: boolean}|null>}
 */
async function organizerRoom(socket, rawCode) {
  const roomCode = normalizeRoomCode(rawCode);
  if (!roomCode) return null;
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return null;
  const journal = await roomModel.findMembership(socket.user.id, room.id);
  if (!journal) return null;
  const isCreator = room.created_by === socket.user.id;
  const isAdmin = socket.user.role === 'admin';
  const isResearcher = room.purpose === 'research' && (isCreator || journal.room_role === 'researcher');
  return { room, isOrganizer: isCreator || isAdmin || isResearcher };
}

/** Language for localized card/tile faces; falls back to English. */
function socketLang(socket) {
  return (socket.user && socket.user.preferences && socket.user.preferences.language) || 'en';
}

function roomPhase(room) {
  // Lean lookups (findRoomMetaByCode) expose the phase directly; full rows
  // (findByRoomCode) carry it inside current_state. Support both.
  return room.phase || (room.current_state && room.current_state.phase) || 'LOBBY';
}

// User-keyed rate-limit state. The previous design lived on the socket, which
// meant a single attacker could open N sockets and multiply the per-event
// budget by N: 1 user × 50 sockets × 10 join-room/10s = 500 room-code guesses
// per 10s. Keying on userId caps the budget per identity regardless of how
// many sockets that user opens. A periodic prune drops idle entries to keep
// the Map bounded under churn.
const eventTimestamps = new Map(); // userId -> Map<event, number[]>

function isRateLimited(userId, event) {
  const limit = EVENT_LIMITS[event];
  if (!limit) return false;
  if (userId == null) return false;
  let userMap = eventTimestamps.get(userId);
  if (!userMap) {
    userMap = new Map();
    eventTimestamps.set(userId, userMap);
  }
  const now = Date.now();
  const stamps = userMap.get(event) || [];
  const recent = stamps.filter((t) => now - t < limit.windowMs);
  if (recent.length >= limit.max) {
    userMap.set(event, recent);
    return true;
  }
  recent.push(now);
  userMap.set(event, recent);
  return false;
}

// Periodic prune: drop user entries with no event timestamps newer than the
// largest configured window. .unref() lets the process exit during tests.
const MAX_LIMIT_WINDOW_MS = Object.values(EVENT_LIMITS).reduce(
  (max, l) => Math.max(max, l.windowMs),
  0
);
if (process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    const cutoff = Date.now() - MAX_LIMIT_WINDOW_MS;
    for (const [userId, userMap] of eventTimestamps) {
      let anyRecent = false;
      for (const stamps of userMap.values()) {
        if (stamps.some((t) => t > cutoff)) {
          anyRecent = true;
          break;
        }
      }
      if (!anyRecent) eventTimestamps.delete(userId);
    }
  }, 5 * 60 * 1000).unref();
}

/**
 * Wraps an async Socket.io event handler so an unexpected throw (e.g. a
 * transient DB failure) doesn't propagate as an unhandled rejection and crash
 * the process. The client gets an `error` event; the server logs the cause.
 */
function safeHandler(socket, event, handler) {
  socket.on(event, async (...args) => {
    try {
      await handler(...args);
    } catch (err) {
      logger.error('Socket handler error', {
        event,
        userId: socket.user && socket.user.id,
        message: err.message,
        stack: err.stack,
      });
      try {
        socket.emit('error', { event, message: 'Internal error' });
      } catch {
        // emit failures during teardown are benign
      }
    }
  });
}

/**
 * Pushes a current presence snapshot for `roomCode` to every socket that has
 * subscribed via `watch-rooms` (typically the user's dashboard). Called after
 * any change to a room's presence so off-room watchers stay in sync.
 * @param {import('socket.io').Server} io
 * @param {string} roomCode
 */
function emitPresenceUpdate(io, roomCode) {
  const members = presence.listRoom(roomCode);
  io.to(PRESENCE_PREFIX + roomCode).emit('presence-update', {
    roomCode,
    count: members.length,
    members,
  });
}

/**
 * Broadcasts a per-room researcher-tag change to everyone currently in the room
 * so their username tags update without a reconnect. Also patches the in-memory
 * presence snapshot so a later presence-list reflects the new role. Called from
 * the researcher controller (an HTTP path) via req.app.get('io').
 * @param {import('socket.io').Server} io
 * @param {string} roomCode
 * @param {number} userId - member whose tag changed
 * @param {boolean} isResearcher - new state
 */
function emitRoleChange(io, roomCode, userId, isResearcher) {
  if (!io || !roomCode) return;
  const code = normalizeRoomCode(roomCode);
  if (!code) return;
  if (presence.updateRole(code, userId, { isResearcher })) {
    if (isResearcher) roomLock.researcherJoined(io, code);
    else roomLock.researcherLeft(io, code, true);
  }
  io.to(ROOM_PREFIX + code).emit('presence-role-changed', { roomCode: code, userId, isResearcher });
}

/**
 * Attaches room-related socket handlers to the io instance.
 * @param {import('socket.io').Server} io
 */
function attachRoomHandlers(io) {
  io.on('connection', (socket) => {
    safeHandler(socket, 'join-room', async (data) => {
      if (isRateLimited(socket.user.id, 'join-room')) {
        logger.warn('Socket rate limit hit', { event: 'join-room', userId: socket.user.id });
        return;
      }

      const roomCode = normalizeRoomCode(data?.roomCode);
      if (!roomCode) return;

      const room = await roomModel.findRoomMetaByCode(roomCode);
      if (!room) return;

      const journal = await roomModel.findMembership(socket.user.id, room.id);
      if (!journal) return;

      socket.join(ROOM_PREFIX + roomCode);
      socket.roomCode = roomCode;

      // Role flags drive the in-room tags next to usernames. isResearcher is a
      // research-room concept only; the creator is always a researcher there.
      const isCreator = room.created_by === socket.user.id;
      const isAdmin = socket.user.role === 'admin';
      const isResearcher =
        room.purpose === 'research' && (isCreator || journal.room_role === 'researcher');
      const userWithRoles = { ...socket.user, isCreator, isResearcher, isAdmin };

      const { firstForUser, member } = presence.addSocket(roomCode, socket.id, userWithRoles);
      if (isResearcher) roomLock.researcherJoined(io, roomCode);
      if (room.purpose === 'research') socket.emit('room-lock-state', { roomCode, ...roomLock.state(room) });
      // Always send the joining socket the current roster so it can paint
      // the lobby immediately, even on a reconnect that didn't change presence.
      // viewerCan.tag tells this client whether to show grant/revoke controls:
      // a researcher of this room or a global admin may manage tags.
      socket.emit('presence-list', {
        roomCode,
        members: presence.listRoom(roomCode),
        viewerCan: { tag: (room.purpose === 'research' && (isResearcher || isAdmin)) },
      });
      if (firstForUser) {
        socket.to(ROOM_PREFIX + roomCode).emit('presence-join', { roomCode, member });
        // Notify dashboard watchers. Only when the user count actually
        // changed (multi-tab opens of the same user don't shift the count).
        emitPresenceUpdate(io, roomCode);
      }
    });

    safeHandler(socket, 'watch-rooms', async (data) => {
      if (isRateLimited(socket.user.id, 'watch-rooms')) {
        logger.warn('Socket rate limit hit', { event: 'watch-rooms', userId: socket.user.id });
        return;
      }
      const rawCodes = Array.isArray(data?.roomCodes) ? data.roomCodes : [];
      const capped = rawCodes.slice(0, MAX_WATCH_ROOMS);
      // Same access gate as join-room: only members of a room may watch its
      // presence (otherwise any authenticated user could enumerate who is online
      // in any room whose code they know). Resolve membership for all codes in a
      // single query rather than two lookups per code.
      const watchable = await roomModel.findWatchableRoomCodes(socket.user.id, capped);
      for (const roomCode of watchable) {
        socket.join(PRESENCE_PREFIX + roomCode);
        const members = presence.listRoom(roomCode);
        socket.emit('presence-update', {
          roomCode,
          count: members.length,
          members,
        });
      }
    });

    safeHandler(socket, 'start-game', async (data) => {
      if (isRateLimited(socket.user.id, 'start-game')) {
        logger.warn('Socket rate limit hit', { event: 'start-game', userId: socket.user.id });
        return;
      }

      const roomCode = normalizeRoomCode(data?.roomCode);
      if (!roomCode) return;

      const room = await roomModel.findRoomMetaByCode(roomCode);
      if (!room) return;

      if (room.created_by !== socket.user.id) {
        logger.warn('Unauthorized start-game attempt', { userId: socket.user.id, roomCode });
        return;
      }

      const updated = await roomModel.updateRoomPhase(roomCode, 'JOURNEY');
      if (!updated) return;

      io.to(ROOM_PREFIX + roomCode).emit('game-started', { roomCode });
      logger.info('Game started', { roomCode });
    });

    // ---- Shared game table -------------------------------------------------
    // The table only exists in the JOURNEY phase. table-sync seeds it (once)
    // and returns a sanitized snapshot to the requester; pick / place / move
    // mutate it and broadcast the new snapshot to everyone in the room. The
    // snapshot never carries the hidden pile order or a raw pile count.

    // The players currently in the room: everyone present except the facilitators
    // of a research room (presence marks them isResearcher), who do not play.
    function playerIds(roomCode) {
      return presence.listRoom(roomCode).filter((m) => !m.isResearcher).map((m) => m.userId);
    }

    function broadcastTable(roomCode) {
      const snap = tableState.snapshot(roomCode);
      if (snap) io.to(ROOM_PREFIX + roomCode).emit('table-snapshot', snap);
    }

    // Best-effort restart-durable persistence after a mutation. Memory is the
    // source of truth, so a failed write only risks losing changes on a restart;
    // it never blocks the broadcast.
    function persistTable(roomCode) {
      tableState.persist(roomCode).catch((err) => {
        logger.error('Table persist failed', { roomCode, message: err.message });
      });
    }

    // Append a completed action to the durable room_events log and broadcast the
    // new entry so every client's activity bar updates live. Fire-and-forget: a
    // failed write must never block the action's broadcast. The actor is named by
    // their CHARACTER's name, which rides on the broadcast and is stored in
    // character_name; the player's username never enters the log. To add a new
    // event, register it in src/utils/roomEventLog.js and call this with its type;
    // nothing else here changes.
    function logRoomEvent(room, user, type, ctx) {
      const { detail, short, long } = buildRoomEvent(type, ctx);
      characterName.get(user.id, room.id).then((name) => roomEventModel.record({
        roomId: room.id, userId: user.id, characterName: name, eventType: type, detail, short, long,
      }).then((row) => {
        // Carry event_type + detail so each client renders the line in its own
        // language; short/long are the English canonical (audit) and the fallback.
        io.to(ROOM_PREFIX + room.room_code).emit('room-log-entry', {
          entry: { id: row.id, characterName: name, eventType: type, detail, short, long, createdAt: row.created_at },
        });
      })).catch((err) => {
        logger.error('Room event log failed', { roomCode: room.room_code, type, message: err.message });
      });
    }

    // Shape a stored row for the client (sync history), matching the live entry.
    function logEntryShape(r) {
      return {
        id: r.id, characterName: r.character_name, eventType: r.event_type, detail: r.detail,
        short: r.description_short, long: r.description_long, createdAt: r.created_at,
      };
    }

    safeHandler(socket, 'table-sync', async (data) => {
      if (isRateLimited(socket.user.id, 'table-sync')) return;
      const ctx = await memberContext(socket, data?.roomCode);
      if (!ctx) return;
      const room = ctx.room;
      if (roomPhase(room) !== 'JOURNEY') return;
      // A member asking for the table also listens to it. After a server restart
      // the client reconnects on a new socket that is in no room yet; without
      // this it would get this one snapshot and then no further updates.
      socket.join(ROOM_PREFIX + room.room_code);
      await tableState.getOrSeed(room.room_code, socketLang(socket));
      // Every player has a piece (the facilitator of a research room does not play).
      let changed = false;
      if (!ctx.isFacilitator && !roomLock.isReadOnly(room)) {
        const name = await characterName.get(socket.user.id, room.id);
        changed = tableState.ensurePiece(room.room_code, socket.user.id, name);
      }
      if (changed) {
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      } else {
        const snap = tableState.snapshot(room.room_code);
        if (snap) socket.emit('table-snapshot', snap);
      }
      // Seed the activity bar's history (newest first).
      try {
        const rows = await roomEventModel.recentForRoom(room.id);
        socket.emit('room-log', { roomCode: room.room_code, entries: rows.map(logEntryShape) });
      } catch (err) {
        logger.error('Room log fetch failed', { roomCode: room.room_code, message: err.message });
      }
    });

    safeHandler(socket, 'table-pick', async (data) => {
      if (isRateLimited(socket.user.id, 'table-pick')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      await tableState.getOrSeed(room.room_code, socketLang(socket));
      const name = await characterName.get(socket.user.id, room.id);
      let face;
      if (data?.pileKind === 'sticky') {
        // A sticky note the player has just drawn (POST /play/:code/drawings).
        const d = await drawingModel.find(data?.drawingId, room.id);
        if (!d || d.user_id !== socket.user.id || d.kind !== 'sticky') return;
        face = tableState.pickSticky(room.room_code, socket.user.id, name, drawingController.urlFor(room.room_code, d.id), d.id, data?.fx, data?.fy);
      } else {
        const pileKind = data?.pileKind === 'tile' ? 'tile' : 'card';
        const pileId = typeof data?.pileId === 'string' ? data.pileId : null;
        if (!pileId) return;
        face = tableState.pick(room.room_code, socket.user.id, name, pileKind, pileId, data?.fx, data?.fy);
      }
      if (face) {
        logRoomEvent(room, socket.user, `pick_${face.kind}`, { face: face });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // The player drew the blank tile they hold (the rules: a blank is created
    // before it is placed).
    safeHandler(socket, 'table-create-tile', async (data) => {
      if (isRateLimited(socket.user.id, 'table-create-tile')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const d = await drawingModel.find(data?.drawingId, room.id);
      if (!d || d.user_id !== socket.user.id || d.kind !== 'tile') return;
      if (tableState.createTile(room.room_code, socket.user.id, drawingController.urlFor(room.room_code, d.id), d.id)) {
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // A held (picked, not yet placed) item streams its cursor position so every
    // player watches it move. Relayed as a tiny event to the rest of the room; no
    // full snapshot (that would re-render the whole table ~20x/s) and no persist
    // (the position is ephemeral until the item is placed).
    safeHandler(socket, 'table-pick-move', async (data) => {
      if (isRateLimited(socket.user.id, 'table-pick-move')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const moved = tableState.moveInspection(room.room_code, socket.user.id, data?.fx, data?.fy);
      if (moved) {
        // Relay the clamped position the server stored, not the raw client values,
        // so an out-of-range or NaN fx/fy cannot push the held item off-screen on
        // everyone else's table.
        socket.to(ROOM_PREFIX + room.room_code).emit('table-pick-moved', {
          roomCode: room.room_code, by: socket.user.id, fx: moved.fx, fy: moved.fy,
        });
      }
    });

    safeHandler(socket, 'table-place', async (data) => {
      if (isRateLimited(socket.user.id, 'table-place')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const placed = tableState.place(room.room_code, socket.user.id, data?.fx, data?.fy);
      if (!placed) return;
      if (placed.setApart) {
        // A Black card: set apart in the countdown row. The fifth ends the game.
        logRoomEvent(room, socket.user, 'set_apart', { face: placed.face, count: placed.count, ends: placed.ends });
        if (placed.ends) io.to(ROOM_PREFIX + room.room_code).emit('table-ended', { roomCode: room.room_code });
      } else {
        logRoomEvent(room, socket.user, `place_${placed.face.kind}`, {
          face: placed.face, fx: placed.fx, fy: placed.fy, stackedOnto: placed.stackedOnto,
        });
        // Setup ends when every player in the room has placed a tile.
        if (placed.face.kind === 'tile' && tableState.checkSetup(room.room_code, playerIds(room.room_code))) {
          io.to(ROOM_PREFIX + room.room_code).emit('table-setup-done', { roomCode: room.room_code });
        }
      }
      broadcastTable(room.room_code);
      persistTable(room.room_code);
    });

    // A player moves their own playing piece onto a placed tile.
    safeHandler(socket, 'table-piece-move', async (data) => {
      if (isRateLimited(socket.user.id, 'table-piece-move')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const tileId = typeof data?.tileId === 'string' ? data.tileId : null;
      if (!tileId) return;
      const moved = tableState.movePiece(room.room_code, socket.user.id, tileId);
      if (moved) {
        logRoomEvent(room, socket.user, 'move_piece', { face: moved.face });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // An organizer ends setup early (the rules bend when the group agrees).
    safeHandler(socket, 'table-setup-finish', async (data) => {
      if (isRateLimited(socket.user.id, 'table-setup-finish')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || !og.isOrganizer || roomPhase(og.room) !== 'JOURNEY') return;
      if (tableState.finishSetup(og.room.room_code)) {
        logRoomEvent(og.room, socket.user, 'setup_done', {});
        io.to(ROOM_PREFIX + og.room.room_code).emit('table-setup-done', { roomCode: og.room.room_code });
        broadcastTable(og.room.room_code);
        persistTable(og.room.room_code);
      }
    });

    safeHandler(socket, 'table-move', async (data) => {
      if (isRateLimited(socket.user.id, 'table-move')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const itemId = typeof data?.itemId === 'string' ? data.itemId : null;
      if (!itemId) return;
      const moved = tableState.move(room.room_code, itemId, data?.fx, data?.fy);
      if (moved) {
        logRoomEvent(room, socket.user, `move_${moved.face.kind}`, {
          face: moved.face, fromFx: moved.fromFx, fromFy: moved.fromFy,
          fx: moved.fx, fy: moved.fy, stackedOnto: moved.stackedOnto,
        });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // The discard space: a held item, or a placed one (itemId), leaves the game.
    safeHandler(socket, 'table-discard', async (data) => {
      if (isRateLimited(socket.user.id, 'table-discard')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const itemId = typeof data?.itemId === 'string' ? data.itemId : null;
      const gone = tableState.discard(room.room_code, socket.user.id, itemId);
      if (gone) {
        logRoomEvent(room, socket.user, `discard_${gone.face.kind}`, { face: gone.face });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // Take the last discarded item back in hand.
    safeHandler(socket, 'table-take-back', async (data) => {
      if (isRateLimited(socket.user.id, 'table-take-back')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const name = await characterName.get(socket.user.id, room.id);
      const face = tableState.takeBack(room.room_code, socket.user.id, name, data?.fx, data?.fy);
      if (face) {
        logRoomEvent(room, socket.user, `take_back_${face.kind}`, { face: face });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // Put the held item back where it came from (Escape or a right-click).
    safeHandler(socket, 'table-put-back', async (data) => {
      if (isRateLimited(socket.user.id, 'table-put-back')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const back = tableState.putBack(room.room_code, socket.user.id);
      if (back) {
        logRoomEvent(room, socket.user, `${back.to === 'discard' ? 'discard' : 'return'}_${back.face.kind}`, { face: back.face });
        broadcastTable(room.room_code);
        persistTable(room.room_code);
      }
    });

    // Ephemeral presence: a player is moving a placed item or writing in their
    // journal. Relayed to the rest of the room; clients expire it locally. No DB
    // and no snapshot. Holds are already carried by the table snapshot.
    safeHandler(socket, 'room-activity', async (data) => {
      if (isRateLimited(socket.user.id, 'room-activity')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room || roomPhase(room) !== 'JOURNEY') return;
      const verb = data?.verb === 'moving' ? 'moving' : data?.verb === 'writing' ? 'writing' : null;
      if (!verb) return;
      const kind = data?.kind === 'card' ? 'card' : 'tile';
      socket.to(ROOM_PREFIX + room.room_code).emit('room-activity', {
        roomCode: room.room_code, by: socket.user.id,
        byName: await characterName.get(socket.user.id, room.id), verb, kind,
      });
    });

    // ---- Game Settings (organizer-only) ------------------------------------

    safeHandler(socket, 'table-get-config', async (data) => {
      if (isRateLimited(socket.user.id, 'table-get-config')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || !og.isOrganizer || roomPhase(og.room) !== 'JOURNEY') return;
      await tableState.getOrSeed(og.room.room_code, socketLang(socket));
      const cfg = tableState.getConfig(og.room.room_code);
      if (cfg) socket.emit('table-config', { roomCode: og.room.room_code, ...cfg });
    });

    safeHandler(socket, 'table-set-black-count', async (data) => {
      if (isRateLimited(socket.user.id, 'table-set-black-count')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || !og.isOrganizer || roomPhase(og.room) !== 'JOURNEY') return;
      if (!Number.isFinite(Number(data?.blackCount))) return;
      await tableState.getOrSeed(og.room.room_code, socketLang(socket));
      if (await tableState.setBlackCount(og.room.room_code, socketLang(socket), data.blackCount)) {
        const cfg = tableState.getConfig(og.room.room_code);
        logRoomEvent(og.room, socket.user, 'black_count', { count: cfg ? cfg.blackInPiles : Math.round(Number(data.blackCount)) });
        broadcastTable(og.room.room_code);
        persistTable(og.room.room_code);
        if (cfg) socket.emit('table-config', { roomCode: og.room.room_code, ...cfg });
      }
    });

    safeHandler(socket, 'table-set-countdown-end', async (data) => {
      if (isRateLimited(socket.user.id, 'table-set-countdown-end')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || !og.isOrganizer || roomPhase(og.room) !== 'JOURNEY') return;
      await tableState.getOrSeed(og.room.room_code, socketLang(socket));
      if (tableState.setCountdownEnd(og.room.room_code, data?.countdownEnd)) {
        const cfg = tableState.getConfig(og.room.room_code);
        logRoomEvent(og.room, socket.user, 'countdown_end', { count: cfg.countdownEnd });
        broadcastTable(og.room.room_code);
        persistTable(og.room.room_code);
        socket.emit('table-config', { roomCode: og.room.room_code, ...cfg });
      }
    });

    // Reshuffle is consent-gated: a 5s countdown shown to everyone; any player may
    // abort (decline), which cancels it for all. Only the organizer may start it.
    safeHandler(socket, 'table-reshuffle-request', async (data) => {
      if (isRateLimited(socket.user.id, 'table-reshuffle-request')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || !og.isOrganizer || roomPhase(og.room) !== 'JOURNEY') return;
      const code = og.room.room_code;
      if (reshuffleTimers.has(code)) return; // a countdown is already running
      const by = socket.user.id;
      const byName = await characterName.get(socket.user.id, og.room.id);
      const reshuffleRoom = og.room; // captured for the deferred log (room.id + code)
      const actor = socket.user;
      await tableState.getOrSeed(code, socketLang(socket));
      const snap = tableState.snapshot(code);
      const asks = !!snap && snap.placed.some((p) => p.kind === 'card');
      const ms = asks ? RESHUFFLE_ASK_MS : RESHUFFLE_MS;
      const addIn = new Set(); // players who chose to shuffle their kept cards in
      const timer = setTimeout(async () => {
        reshuffleTimers.delete(code);
        try {
          await tableState.getOrSeed(code, socketLang(socket));
          if (tableState.reshuffle(code, addIn)) {
            logRoomEvent(reshuffleRoom, actor, 'reshuffle', {});
            broadcastTable(code);
            persistTable(code);
            io.to(ROOM_PREFIX + code).emit('table-reshuffled', { roomCode: code, by, byName });
          }
        } catch (err) {
          logger.error('Reshuffle execute failed', { roomCode: code, message: err.message });
        }
      }, ms);
      if (typeof timer.unref === 'function') timer.unref();
      reshuffleTimers.set(code, { timer, by, byName, addIn });
      io.to(ROOM_PREFIX + code).emit('table-reshuffle-countdown', {
        roomCode: code, by, byName, seconds: ms / 1000,
      });
    });

    // During the countdown, a player with kept cards says whether to keep them
    // (the default) or shuffle them in. Only their own cards.
    safeHandler(socket, 'table-reshuffle-keep', async (data) => {
      if (isRateLimited(socket.user.id, 'table-reshuffle-keep')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room) return;
      const pending = reshuffleTimers.get(room.room_code);
      if (!pending || !tableState.hasKeptCards(room.room_code, socket.user.id)) return;
      if (data.add === true) pending.addIn.add(socket.user.id);
      else pending.addIn.delete(socket.user.id);
    });

    safeHandler(socket, 'table-reshuffle-abort', async (data) => {
      if (isRateLimited(socket.user.id, 'table-reshuffle-abort')) return;
      const room = await memberRoom(socket, data?.roomCode); // any member may decline
      if (!room) return;
      const pending = reshuffleTimers.get(room.room_code);
      if (!pending) return;
      clearTimeout(pending.timer);
      reshuffleTimers.delete(room.room_code);
      logRoomEvent(room, socket.user, 'reshuffle_declined', {});
      io.to(ROOM_PREFIX + room.room_code).emit('table-reshuffle-aborted', {
        roomCode: room.room_code, by: socket.user.id, byName: await characterName.get(socket.user.id, room.id),
      });
    });

    // ---- Text chat (any phase; members only) ------------------------------
    // Every room's chat is saved (chat.js).

    safeHandler(socket, 'chat-history', async (data) => {
      if (isRateLimited(socket.user.id, 'chat-history')) return;
      const room = await memberRoom(socket, data?.roomCode);
      if (!room) return;
      socket.join(ROOM_PREFIX + room.room_code); // a reconnected socket may not have rejoined yet
      // `before` (a message id) asks for the page of earlier messages.
      socket.emit('chat-history', { roomCode: room.room_code, ...(await chat.history(room, data?.before)) });
    });

    safeHandler(socket, 'chat-send', async (data) => {
      if (isRateLimited(socket.user.id, 'chat-send')) return;
      const room = await writableRoom(socket, data?.roomCode);
      if (!room) return;
      const name = await characterName.get(socket.user.id, room.id);
      const message = await chat.send(room, socket.user, name, data?.body);
      if (message) io.to(ROOM_PREFIX + room.room_code).emit('chat-message', { roomCode: room.room_code, message });
    });

    // The author of a message, or an organizer of the room, deletes it.
    safeHandler(socket, 'chat-delete', async (data) => {
      if (isRateLimited(socket.user.id, 'chat-delete')) return;
      const og = await organizerRoom(socket, data?.roomCode);
      if (!og || roomLock.isReadOnly(og.room)) return;
      if (await chat.remove(og.room, socket.user, og.isOrganizer, data?.id)) {
        io.to(ROOM_PREFIX + og.room.room_code).emit('chat-deleted', { roomCode: og.room.room_code, id: data.id });
      }
    });

    // The last researcher confirmed they are leaving: when their socket goes, the
    // countdown starts at once instead of after the reconnect grace.
    safeHandler(socket, 'researcher-leaving', async (data, ack) => {
      if (isRateLimited(socket.user.id, 'researcher-leaving')) return;
      if (normalizeRoomCode(data?.roomCode) === socket.roomCode) socket.leavingOnPurpose = true;
      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('disconnect', () => {
      // Socket leaves all rooms automatically on disconnect; presence is
      // ours to clean up. Only broadcast presence-leave when the user's
      // last socket in this room goes (multi-tab safe).
      if (!socket.roomCode || !socket.user) return;
      // Read the live role before removal (a grant or revoke since join changes it).
      const wasResearcher = presence.listRoom(socket.roomCode).some((m) => m.userId === socket.user.id && m.isResearcher);
      const result = presence.removeSocket(socket.roomCode, socket.id, socket.user.id);
      if (result && result.lastForUser) {
        io.to(ROOM_PREFIX + socket.roomCode).emit('presence-leave', {
          roomCode: socket.roomCode,
          userId: result.userId,
        });
        emitPresenceUpdate(io, socket.roomCode);
        if (wasResearcher) roomLock.researcherLeft(io, socket.roomCode, !!socket.leavingOnPurpose);
      }
    });
  });
}

module.exports = { attachRoomHandlers, emitRoleChange };
