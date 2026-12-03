/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Drawings players make in a room: a blank tile they create, a sticky-note
 * tile, a journal entry's drawing, the closing character sheet's portrait.
 *
 * Every picture is re-encoded here to WebP (sharp): that proves it is a real
 * picture, caps its size, and drops its metadata (location, device). Nothing
 * judges what a picture shows automatically: image filters are known to flag
 * queer and trans bodies, and players draw their characters. Instead, a picture
 * with an uploaded file in it waits for a person (the room's creator, a
 * researcher, or an admin) to approve it; until then only its maker and those
 * reviewers see it, and everyone else sees a neutral placeholder. Drawn-only
 * pictures appear at once. Nothing leaves the server.
 */
const sharp = require('sharp');
const roomModel = require('../models/roomModel.js');
const drawingModel = require('../models/drawingModel.js');
const { logger } = require('../config/logger.js');
const tableState = require('../socket/tableState.js');
const roomLock = require('../socket/roomLock.js');

const KINDS = ['tile', 'sticky', 'journal', 'closing'];
const DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;
const MAX_SIDE = 900;          // px, the largest a picture is kept
const MAX_INPUT_PIXELS = 4096 * 4096;

// Shown instead of a picture that is waiting for review (or was not approved).
const PLACEHOLDER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#f4f1ea"/>'
  + '<rect x="8" y="8" width="84" height="84" rx="6" fill="none" stroke="#b8ad98" stroke-width="2" stroke-dasharray="6 5"/>'
  + '<path d="M38 32h24M38 68h24M40 32c0 10 20 10 20 18s-20 8-20 18M60 32c0 10-20 10-20 18s20 8 20 18" fill="none" stroke="#b8ad98" stroke-width="2.5" stroke-linecap="round"/></svg>'
);

/** The creator of the room, its researchers, and admins review pictures. */
function isReviewer(user, room, membership) {
  return !!user && !!room && (room.created_by === user.id || user.role === 'admin'
    || (!!membership && membership.room_role === 'researcher'));
}

/** Room + membership for the logged-in user, or null after answering 404. */
async function memberOf(req, res) {
  const room = await roomModel.findRoomMetaByCode(String(req.params.roomCode || ''));
  const membership = room && req.user ? await roomModel.findMembership(req.user.id, room.id) : null;
  if (!room || !membership) { res.status(404).json({ ok: false, error: 'not_found' }); return null; }
  return { room, membership, reviewer: isReviewer(req.user, room, membership) };
}

/** A data URL picture re-encoded to WebP, or null if it is not a real picture. */
async function toWebp(dataUrl) {
  const m = typeof dataUrl === 'string' ? DATA_URL_RE.exec(dataUrl) : null;
  if (!m) return null;
  try {
    return await sharp(Buffer.from(m[2], 'base64'), { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate() // honour the camera's orientation before the metadata goes
      .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer(); // sharp writes no metadata unless asked
  } catch (err) {
    return null;
  }
}

function urlFor(roomCode, id) {
  return `/play/${encodeURIComponent(roomCode)}/drawings/${id}`;
}

function tellRoom(req, roomCode, event, payload) {
  const io = req.app.get('io');
  if (io) io.to(`room:${roomCode}`).emit(event, { roomCode, ...payload });
}

/** POST /play/:roomCode/drawings  { image: dataURL, kind, uploaded } -> { ok, id, url, status } */
async function create(req, res) {
  const ctx = await memberOf(req, res);
  if (!ctx) return;
  if (roomLock.isReadOnly(ctx.room)) return res.status(423).json({ ok: false, error: 'room_read_only' });
  const kind = String(req.body?.kind || '');
  if (!KINDS.includes(kind)) return res.status(400).json({ ok: false, error: 'bad_kind' });
  const image = await toWebp(req.body?.image);
  if (!image) return res.status(400).json({ ok: false, error: 'not_a_picture' });
  // A reviewer's own upload needs no one else's approval.
  const uploaded = req.body?.uploaded === true && !ctx.reviewer;
  const { id, status } = await drawingModel.create({ roomId: ctx.room.id, userId: req.user.id, kind, image, uploaded });
  if (status === 'pending') tellRoom(req, ctx.room.room_code, 'drawing-pending', { id, kind });
  return res.json({ ok: true, id, url: urlFor(ctx.room.room_code, id), status });
}

/** GET /play/:roomCode/drawings/:id -> the picture (or the placeholder while it waits) */
async function serve(req, res) {
  const room = await roomModel.findRoomMetaByCode(String(req.params.roomCode || ''));
  const membership = room && req.user ? await roomModel.findMembership(req.user.id, room.id) : null;
  if (!room || !membership) return res.status(404).end();
  const d = await drawingModel.findWithImage(req.params.id, room.id);
  if (!d) return res.status(404).end();
  const visible = d.status === 'approved' || d.user_id === req.user.id || isReviewer(req.user, room, membership);
  res.set('Cache-Control', 'private, no-cache'); // a review changes what this answers
  res.set('ETag', `"${d.id}-${visible ? d.status : 'hidden'}"`);
  if (req.fresh) return res.status(304).end();
  if (!visible) return res.type('image/svg+xml').send(PLACEHOLDER);
  return res.type('image/webp').send(d.image);
}

/** GET /play/:roomCode/drawings-pending (reviewers) -> { ok, items: [{ id, kind, name, url, createdAt }] } */
async function pending(req, res) {
  const ctx = await memberOf(req, res);
  if (!ctx) return;
  if (!ctx.reviewer) return res.status(403).json({ ok: false, error: 'forbidden' });
  const rows = await drawingModel.listPending(ctx.room.id);
  return res.json({
    ok: true,
    items: rows.map((r) => ({ id: r.id, kind: r.kind, name: r.character_name, url: urlFor(ctx.room.room_code, r.id), createdAt: r.created_at })),
  });
}

/** POST /play/:roomCode/drawings/:id/review  { approve: bool } (reviewers) -> { ok, status } */
async function review(req, res) {
  const ctx = await memberOf(req, res);
  if (!ctx) return;
  if (!ctx.reviewer) return res.status(403).json({ ok: false, error: 'forbidden' });
  const row = await drawingModel.review(req.params.id, ctx.room.id, req.body?.approve === true, req.user.id);
  if (!row) return res.status(404).json({ ok: false, error: 'not_pending' });
  logger.info('Drawing reviewed', { roomId: ctx.room.id, drawingId: row.id, status: row.status, by: req.user.id });
  tellRoom(req, ctx.room.room_code, 'drawing-reviewed', { id: row.id, status: row.status, by: row.user_id });
  // A character picture: everyone refetches that player's piece.
  if (row.kind === 'character' && tableState.updatePiece(ctx.room.room_code, row.user_id, undefined, 'r' + row.id.slice(0, 8) + row.status[0])) {
    const io = req.app.get('io');
    const snap = tableState.snapshot(ctx.room.room_code);
    if (io && snap) io.to(`room:${ctx.room.room_code}`).emit('table-snapshot', snap);
  }
  return res.json({ ok: true, status: row.status });
}

module.exports = { create, serve, pending, review, isReviewer, toWebp, urlFor, PLACEHOLDER };
