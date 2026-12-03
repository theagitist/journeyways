/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Per-room researcher guard. Runs after authenticateJWT (needs req.user).
 * Resolves the room from req.params.roomCode (or req.body.roomCode) and allows
 * the request only when the room is a research room AND the requester is either
 * a researcher of that room or a global admin.
 *
 * Returns 404 (not 403) on every failure mode (missing room, open-play room,
 * or insufficient rights) so the endpoint never signals that a given research
 * room exists or that the caller lacks access, matching the no-enumeration
 * policy used by profileImageController.serveAvatar. On success it attaches
 * req.room and req.researchAccess = { isAdmin, isResearcher }.
 */
const roomModel = require('../models/roomModel.js');
const researcherModel = require('../models/researcherModel.js');
const { AppError } = require('../utils/appError.js');

function notFound() {
  return new AppError('Not found', 404, { key: 'errors.room_not_found' });
}

async function requireRoomResearcher(req, res, next) {
  if (!req.user) return next(notFound());
  const raw = req.params.roomCode || req.body?.roomCode || '';
  const roomCode = String(raw).trim().toUpperCase();
  if (!roomCode) return next(notFound());

  const room = await roomModel.findByRoomCode(roomCode);
  if (!room || room.purpose !== 'research') return next(notFound());

  const isAdmin = req.user.role === 'admin';
  const isResearcher = isAdmin ? false : await researcherModel.isRoomResearcher(req.user.id, room.id);
  if (!isAdmin && !isResearcher) return next(notFound());

  req.room = room;
  req.researchAccess = { isAdmin, isResearcher: isAdmin ? false : isResearcher };
  next();
}

module.exports = { requireRoomResearcher };
