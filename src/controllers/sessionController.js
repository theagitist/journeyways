/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Scheduled play sessions. The creator of a room (or an admin) schedules
 * upcoming sessions; every member sees the next one on their dashboard card.
 * Mirrors the creator-or-admin management pattern used for invitations.
 */
const roomModel = require('../models/roomModel.js');
const sessionModel = require('../models/sessionModel.js');
const { parseAvailableAt } = require('./roomController.js');
const { getLocalizedUrl } = require('../utils/url.js');

/** Creator-or-admin gate for managing a room's sessions. */
function canManage(req, room) {
  return room.created_by === req.user.id || req.user.role === 'admin';
}

function sessionsUrl(req, roomCode) {
  return getLocalizedUrl(`/rooms/${roomCode}/sessions`, req);
}

/**
 * GET /rooms/:roomCode/sessions - the organizer's session schedule page.
 */
async function renderSessions(req, res) {
  const roomCode = (req.params.roomCode || '').trim().toUpperCase();
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');
  if (!canManage(req, room)) return res.redirect('/auth/dashboard');

  const sessions = await sessionModel.listUpcomingForRoom(room.id);
  res.render('room_sessions', {
    room,
    sessions,
    success: req.query.success || undefined,
    error: req.query.error || undefined,
  });
}

/**
 * POST /rooms/:roomCode/sessions - schedule a new session.
 */
async function createSession(req, res) {
  const roomCode = (req.params.roomCode || '').trim().toUpperCase();
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');
  if (!canManage(req, room)) return res.redirect('/auth/dashboard');

  const scheduledAt = parseAvailableAt(req.body?.scheduled_at);
  if (!scheduledAt) {
    return res.redirect(`${sessionsUrl(req, roomCode)}?error=session_time_invalid`);
  }
  // Must be in the future. Interpret the normalized string as server local time.
  if (new Date(scheduledAt.replace(' ', 'T')).getTime() <= Date.now()) {
    return res.redirect(`${sessionsUrl(req, roomCode)}?error=session_time_past`);
  }

  const title = typeof req.body?.title === 'string' ? req.body.title : null;
  await sessionModel.create({ roomId: room.id, scheduledAt, title, createdBy: req.user.id });
  res.redirect(`${sessionsUrl(req, roomCode)}?success=scheduled`);
}

/**
 * POST /rooms/:roomCode/sessions/:id/delete - remove a scheduled session.
 */
async function deleteSession(req, res) {
  const roomCode = (req.params.roomCode || '').trim().toUpperCase();
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');
  if (!canManage(req, room)) return res.redirect('/auth/dashboard');

  const id = Number.parseInt(req.params.id, 10);
  if (Number.isInteger(id)) {
    await sessionModel.remove(id, room.id);
  }
  res.redirect(`${sessionsUrl(req, roomCode)}?success=removed`);
}

module.exports = { renderSessions, createSession, deleteSession };
