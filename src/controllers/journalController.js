/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Journal controller: updates character data for the logged-in user.
 * Privacy by Design: only the authenticated user's journal is updated.
 */
const roomModel = require('../models/roomModel.js');
const roomEventModel = require('../models/roomEventModel.js');
const { buildRoomEvent } = require('../utils/roomEventLog.js');
const characterName = require('../utils/characterName.js');
const tableState = require('../socket/tableState.js');
const roomLock = require('../socket/roomLock.js');
const avatarGenerator = require('../utils/avatarGenerator.js');
const profileImageController = require('./profileImageController.js');
const crypto = require('crypto');
const drawingModel = require('../models/drawingModel.js');
const drawingController = require('./drawingController.js');
const { logger } = require('../config/logger.js');

// Coalesce journal-write events: at most one per player per room per minute, so a
// burst of autosaves while typing produces a single "wrote in their journal" entry.
const JOURNAL_LOG_COALESCE_MS = 60 * 1000;
const lastJournalLog = new Map(); // `${roomId}:${userId}` -> last log time (ms)

/**
 * Record a content-free journal_write event (and broadcast it to the room) when a
 * journal save lands during the JOURNEY phase. The journal text is never read here;
 * the row only marks that a write happened, cross-searchable with journals.updated_at
 * by user and time. Fire-and-forget; never blocks the save response.
 */
function logJournalWrite(req, room, userId) {
  if (!room || room.phase !== 'JOURNEY') return;
  const key = `${room.id}:${userId}`;
  const now = Date.now();
  const last = lastJournalLog.get(key);
  if (last && now - last < JOURNAL_LOG_COALESCE_MS) return;
  lastJournalLog.set(key, now);
  // Drop the marker once its coalescing window passes, so the map only ever holds
  // currently-active writers, not every (room, user) for the lifetime of the
  // process. unref so this timer never keeps the process alive on its own.
  const sweep = setTimeout(() => { lastJournalLog.delete(key); }, JOURNAL_LOG_COALESCE_MS);
  if (sweep.unref) sweep.unref();

  const { detail, short, long } = buildRoomEvent('journal_write', {});
  // The log names the character, never the player (see utils/characterName.js).
  characterName.get(userId, room.id)
    .then((name) => roomEventModel.record({ roomId: room.id, userId, characterName: name, eventType: 'journal_write', detail, short, long })
      .then((rowResult) => {
        const io = req.app.get('io');
        if (!io) return;
        io.to(`room:${room.room_code}`).emit('room-log-entry', {
          entry: {
            id: rowResult.id, characterName: name, eventType: 'journal_write', detail, short, long,
            createdAt: rowResult.created_at,
          },
        });
      }))
    .catch((err) => logger.error('Journal write log failed', { roomCode: room.room_code, message: err.message }));
}

/**
 * Resolves the authenticated user id and the room for a journal endpoint.
 * Writes the 401/404 JSON response and returns null when either is missing,
 * so callers do: `const ctx = await resolveUserAndRoom(...); if (!ctx) return;`
 * @returns {Promise<{ userId: number, room: object } | null>}
 */
async function resolveUserAndRoom(req, res, roomCode) {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return null;
  }
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) {
    res.status(404).json({ ok: false, error: 'Room not found' });
    return null;
  }
  // Every caller writes: refused while a research room has no researcher in it.
  if (roomLock.isReadOnly(room)) {
    res.status(423).json({ ok: false, error: 'room_read_only' });
    return null;
  }
  return { userId, room };
}

/**
 * Merges provided text fields into `updates`, trimming strings and skipping
 * fields the body did not send (so a partial autosave never wipes others).
 */
function mergeTextFields(updates, body, fields) {
  fields.forEach(function (f) {
    if (body[f] !== undefined) {
      updates[f] = typeof body[f] === 'string' ? String(body[f]).trim() : body[f];
    }
  });
}

/**
 * Merges the optional sketch (a drawing, an uploaded picture, or both) into
 * `updates` (stringified if an object).
 */
function applySketch(updates, body) {
  if (body.sketch !== undefined) {
    updates.sketch = typeof body.sketch === 'string' ? body.sketch : JSON.stringify(body.sketch);
  }
  // A small picture of the sketch, made by the client: the player's piece on
  // the table. Anything that is not a modest base64 PNG or JPEG is "no piece".
  if (body.piece !== undefined) {
    updates.piece = parsePiece(body.piece) ? body.piece : '';
  }
}

// The piece is a small base64 picture: JPEG from the current client (an
// uploaded photo stays small that way), PNG from earlier saves.
const PIECE_RE = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/;
const PIECE_MAX_CHARS = 80000; // about 60 KB, plenty for a 128px picture

/** @returns {RegExpExecArray|null} [all, 'png'|'jpeg', base64] or null if not a piece picture */
function parsePiece(v) {
  return (typeof v === 'string' && v.length <= PIECE_MAX_CHARS) ? PIECE_RE.exec(v) : null;
}

/**
 * A character sketch with an uploaded picture in it: that picture waits for a
 * reviewer (drawingController), and until it is approved other players see the
 * profile picture on this player's piece. A new upload is reviewed again; the
 * same picture saved again (an autosave) is not. Sets updates.upload_review.
 */
async function reviewSketchUpload(req, room, userId, updates) {
  if (updates.sketch === undefined) return;
  let objects = [];
  try { objects = (JSON.parse(updates.sketch) || {}).objects || []; } catch (e) { return; }
  const pic = objects.find((o) => o && o.type === 'image' && typeof o.src === 'string' && o.src.startsWith('data:image/'));
  if (!pic) { updates.upload_review = null; return; }
  const hash = crypto.createHash('sha1').update(pic.src).digest('hex').slice(0, 16);
  const current = await roomModel.findUploadReviewId(userId, room.id);
  if (current && current.hash === hash) return;
  const membership = await roomModel.findMembership(userId, room.id);
  const image = await drawingController.toWebp(pic.src);
  if (!image) return;
  const uploaded = !drawingController.isReviewer(req.user, room, membership);
  const { id, status } = await drawingModel.create({ roomId: room.id, userId, kind: 'character', image, uploaded });
  updates.upload_review = { id, hash };
  const io = req.app.get('io');
  if (io && status === 'pending') io.to(`room:${room.room_code}`).emit('drawing-pending', { roomCode: room.room_code, id, kind: 'character' });
}

/**
 * After a character save: keep the cached character name current and, if the
 * name or the piece picture changed, update the player's piece on the table and
 * tell the room. The piece version is a hash of the picture, so an autosave that
 * changes nothing broadcasts nothing.
 */
async function refreshPiece(req, room, userId, updates) {
  if (updates.my_name === undefined && updates.piece === undefined) return;
  const name = updates.my_name !== undefined
    ? characterName.set(userId, room.id, updates.my_name)
    : await characterName.get(userId, room.id);
  const v = updates.piece === undefined ? undefined
    : (updates.piece ? crypto.createHash('sha1').update(updates.piece).digest('hex').slice(0, 10) : 'none');
  if (!tableState.updatePiece(room.room_code, userId, name, v)) return;
  const io = req.app.get('io');
  const snap = tableState.snapshot(room.room_code);
  if (io && snap) io.to(`room:${room.room_code}`).emit('table-snapshot', snap);
  tableState.persist(room.room_code).catch((err) => logger.error('Table persist failed', { roomCode: room.room_code, message: err.message }));
}

/**
 * GET /play/:roomCode/piece/:userId - the picture on a player's piece: their
 * character sketch, or their profile picture when they have not drawn one. Only
 * members of the room may fetch it (404 otherwise, as for avatars).
 */
async function servePiece(req, res, next) {
  const room = await roomModel.findRoomMetaByCode(req.params.roomCode);
  const targetId = parseInt(req.params.userId, 10);
  if (!room || !Number.isInteger(targetId) || !(await roomModel.findMembership(req.user.id, room.id))) {
    return res.status(404).end();
  }
  const piece = await roomModel.findPiece(targetId, room.id);
  if (piece === null) return res.status(404).end(); // not a member of this room
  let pic = parsePiece(piece);
  // An uploaded picture still waiting for review shows only to its maker and reviewers.
  if (pic && targetId !== req.user.id) {
    const review = await roomModel.findUploadReviewId(targetId, room.id);
    const d = review && await drawingModel.find(review.id, room.id);
    if (d && d.status !== 'approved' && !drawingController.isReviewer(req.user, room, await roomModel.findMembership(req.user.id, room.id))) pic = null;
  }
  if (!pic) {
    // No sketch: the piece shows the profile picture (made on the spot for a
    // member who has not been given one yet). Same file, same access rule.
    await avatarGenerator.ensureAvatarExists(targetId);
    return profileImageController.serveAvatar(req, res, next);
  }
  res.set('Cache-Control', 'private, max-age=300');
  res.type(pic[1]).send(Buffer.from(pic[2], 'base64'));
}

/**
 * Partially updates character_data in the journal for the current user and room.
 * Merges who (character_name) and motivation (character_motivation) without overwriting other keys.
 */
async function updateCharacter(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;

  const character_name = String(req.body.character_name || '').trim();
  const character_motivation = String(req.body.character_motivation || '').trim();

  const updates = {};
  if (character_name !== undefined) updates.who = character_name;
  if (character_motivation !== undefined) updates.motivation = character_motivation;

  const updated = await roomModel.updateCharacterData(ctx.userId, ctx.room.id, updates);
  if (!updated) {
    return res.status(400).json({ ok: false, error: 'Journal not found' });
  }

  return res.json({ ok: true });
}

/**
 * Partial Character Origins update: merges only provided fields into character_data.
 * Handles autosave gracefully; sending only one field does not wipe others.
 * Scoped to req.user.id (Privacy by Design).
 * @param {import('express').Request} req - params: { roomCode }, body: origins fields + sketch + journal_state
 */
async function updateOrigins(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;

  const updates = {};
  mergeTextFields(updates, req.body, ['my_name', 'where_from', 'where_now', 'what_who', 'why', 'goal', 'journal_state']);

  if (updates.journal_state === 'journal') {
    const myName = (req.body.my_name !== undefined ? String(req.body.my_name).trim() : '') || (updates.my_name || '');
    if (!myName) {
      return res.status(400).json({ ok: false, error: 'name_required' });
    }
  }

  applySketch(updates, req.body);
  await reviewSketchUpload(req, ctx.room, ctx.userId, updates);

  const updated = await roomModel.updateCharacterData(ctx.userId, ctx.room.id, updates);
  if (!updated) {
    return res.status(400).json({ ok: false, error: 'Journal not found' });
  }

  await refreshPiece(req, ctx.room, ctx.userId, updates);

  // Mark that the player wrote in their journal (content-free, coalesced, JOURNEY only).
  logJournalWrite(req, ctx.room, ctx.userId);

  return res.json({ ok: true });
}

/**
 * POST /journals/complete-origins - Marks the origins phase complete, sets journal_state to JOURNEYING.
 * Body: { roomCode, ...originsFields } (my_name required).
 * @param {import('express').Request} req - body: { roomCode }, req.user from authenticateJWT
 * @param {import('express').Response} res
 */
async function completeOrigins(req, res) {
  const userId = req.user?.id;
  const roomCode = (req.body?.roomCode || '').trim().toUpperCase();
  if (!userId) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  if (!roomCode) {
    return res.status(400).json({ ok: false, error: 'room_code_required' });
  }

  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) {
    return res.status(404).json({ ok: false, error: 'Room not found' });
  }
  if (roomLock.isReadOnly(room)) {
    return res.status(423).json({ ok: false, error: 'room_read_only' });
  }

  const myName = (req.body.my_name !== undefined ? String(req.body.my_name).trim() : '') || '';
  if (!myName) {
    return res.status(400).json({ ok: false, error: 'name_required' });
  }

  const updates = { journal_state: 'JOURNEYING' };
  mergeTextFields(updates, req.body, ['my_name', 'where_from', 'where_now', 'what_who', 'why', 'goal']);
  applySketch(updates, req.body);
  await reviewSketchUpload(req, room, userId, updates);

  const updated = await roomModel.updateCharacterData(userId, room.id, updates);
  if (!updated) {
    return res.status(400).json({ ok: false, error: 'Journal not found' });
  }

  await refreshPiece(req, room, userId, updates);

  return res.json({ ok: true });
}

// --- Journal entries --------------------------------------------------------
// The player's own entries only (the journal is found by the logged-in user).
const ENTRY_MAX_CHARS = 20000;
const ENTRY_MAX_COUNT = 500;

/** The entry text from the body ('' when empty), or null when it is too long. */
function entryText(body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  return text.length <= ENTRY_MAX_CHARS ? text : null;
}

/** The player's own journal drawing named in the body, as { id, url }; undefined if none, null if not theirs. */
async function entryDrawing(body, room, userId) {
  if (!body?.drawingId) return undefined;
  const d = await drawingModel.find(body.drawingId, room.id);
  if (!d || d.user_id !== userId || d.kind !== 'journal') return null;
  return { id: d.id, url: drawingController.urlFor(room.room_code, d.id) };
}

/** POST /play/:roomCode/journal/entries  { text, drawingId? } -> { ok, entries } (text, a drawing, or both) */
async function addEntry(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;
  const text = entryText(req.body);
  const drawing = await entryDrawing(req.body, ctx.room, ctx.userId);
  if (text === null || drawing === null || (!text && !drawing)) return res.status(400).json({ ok: false, error: 'text_required' });
  const entry = { id: crypto.randomUUID(), text, timestamp: new Date().toISOString() };
  if (drawing) entry.drawing = drawing;
  const entries = await roomModel.addStoryEntry(ctx.userId, ctx.room.id, entry, ENTRY_MAX_COUNT);
  if (!entries) return res.status(400).json({ ok: false, error: 'journal_full_or_missing' });
  logJournalWrite(req, ctx.room, ctx.userId);
  return res.json({ ok: true, entries });
}

/** PATCH /play/:roomCode/journal/entries/:entryId  { text } -> { ok, entries } */
async function editEntry(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;
  const text = entryText(req.body);
  if (text === null) return res.status(400).json({ ok: false, error: 'text_required' });
  if (!text) { // only an entry with a drawing may lose all its text
    const j = await roomModel.findJournalByUserAndRoom(ctx.userId, ctx.room.id);
    const e = ((j && j.story_entries) || []).find((x) => x.id === String(req.params.entryId));
    if (!e || !e.drawing) return res.status(400).json({ ok: false, error: 'text_required' });
  }
  const entries = await roomModel.editStoryEntry(ctx.userId, ctx.room.id, String(req.params.entryId), text, new Date().toISOString());
  if (!entries) return res.status(404).json({ ok: false, error: 'entry_not_found' });
  logJournalWrite(req, ctx.room, ctx.userId);
  return res.json({ ok: true, entries });
}

/** DELETE /play/:roomCode/journal/entries/:entryId -> { ok, entries } */
async function deleteEntry(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;
  const before = await roomModel.findJournalByUserAndRoom(ctx.userId, ctx.room.id);
  const gone = ((before && before.story_entries) || []).find((e) => e.id === String(req.params.entryId));
  const entries = await roomModel.deleteStoryEntry(ctx.userId, ctx.room.id, String(req.params.entryId));
  if (!entries) return res.status(404).json({ ok: false, error: 'entry_not_found' });
  if (gone && gone.drawing) await drawingModel.removeOwn(gone.drawing.id, ctx.room.id, ctx.userId); // the entry's drawing goes with it
  return res.json({ ok: true, entries });
}

// --- Closing character sheet -------------------------------------------------
// The Player Booklet's second sheet, filled in when the game ends: the same
// questions in the same order (manuals/src/pb-content.typ, pb-charsheet-2).
// Stored in journals.reflection_data as { answers: [{ key, question, answer }],
// sketch: { id, url } | null, updatedAt }, the shape the researcher page reads.
const CLOSING_KEYS = ['where_now', 'who_now', 'what_changed', 'my_name', 'story_title', 'one_word', 'one_question', 'revisit'];
const CLOSING_MAX_CHARS = 5000;

/** PUT /play/:roomCode/journal/closing  { answers: { key: text }, sketchId? } -> { ok } */
async function saveClosing(req, res) {
  const ctx = await resolveUserAndRoom(req, res, req.params.roomCode);
  if (!ctx) return;
  const given = (req.body && typeof req.body.answers === 'object' && req.body.answers) || {};
  const answers = CLOSING_KEYS.map((key) => ({
    key,
    question: req.t ? req.t(`room.closing_${key}`) : key,
    answer: typeof given[key] === 'string' ? given[key].trim().slice(0, CLOSING_MAX_CHARS) : '',
  }));
  let sketch = null;
  if (req.body?.sketchId) {
    const d = await drawingModel.find(req.body.sketchId, ctx.room.id);
    if (!d || d.user_id !== ctx.userId || d.kind !== 'closing') return res.status(400).json({ ok: false, error: 'bad_sketch' });
    sketch = { id: d.id, url: drawingController.urlFor(ctx.room.room_code, d.id) };
  }
  const ok = await roomModel.saveReflection(ctx.userId, ctx.room.id, { answers, sketch, updatedAt: new Date().toISOString() });
  if (!ok) return res.status(400).json({ ok: false, error: 'Journal not found' });
  logJournalWrite(req, ctx.room, ctx.userId);
  return res.json({ ok: true });
}

module.exports = { updateCharacter, updateOrigins, completeOrigins, servePiece, addEntry, editEntry, deleteEntry, saveClosing, CLOSING_KEYS };
