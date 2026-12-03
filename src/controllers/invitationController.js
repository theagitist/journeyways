/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room invitations. The creator of a room (or an admin) invites people by email.
 *  - If an account already exists for that email, the invitee gets a localized
 *    "join the room" email. Clicking the link joins an open-play room outright,
 *    or routes a research room through the consent interstitial first.
 *  - If no account exists, the invitee gets a multilingual email inviting them
 *    to register with that email; the invitation is then honoured automatically
 *    on verification for open-play rooms (see authController), or via the same
 *    link after they sign in for research rooms.
 */
const roomModel = require('../models/roomModel.js');
const userModel = require('../models/userModel.js');
const researcherModel = require('../models/researcherModel.js');
const invitationModel = require('../models/invitationModel.js');
const { buildQuestionViewModel } = require('./roomController.js');
const { sendRoomInviteEmail } = require('./emailController.js');
const { getLocalizedUrl } = require('../utils/url.js');
const { EMAIL_REGEX } = require('../utils/validators.js');
const { logger } = require('../config/logger.js');

const APP_URL = process.env.APP_URL || 'https://play.journeyways.ca';

/** Creator-or-admin gate for managing a room's invitations. */
function canManage(req, room) {
  return room.created_by === req.user.id || req.user.role === 'admin';
}

function invitesUrl(req, roomCode) {
  return getLocalizedUrl(`/rooms/${roomCode}/invitations`, req);
}

/**
 * GET /rooms/:roomCode/invitations - the creator's invitation management page.
 */
async function renderInvites(req, res) {
  const roomCode = (req.params.roomCode || '').trim().toUpperCase();
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');
  if (!canManage(req, room)) return res.redirect('/auth/dashboard');

  const invites = await invitationModel.listForRoom(room.id);
  res.render('room_invitations', {
    room,
    invites,
    success: req.query.success || undefined,
    error: req.query.error || undefined,
  });
}

/**
 * POST /rooms/:roomCode/invitations - create or refresh an invitation and email it.
 */
async function createInvite(req, res) {
  const roomCode = (req.params.roomCode || '').trim().toUpperCase();
  const room = await roomModel.findRoomMetaByCode(roomCode);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');
  if (!canManage(req, room)) return res.redirect('/auth/dashboard');

  const email = invitationModel.normalizeEmail(req.body?.email);
  if (!email || email.length > 100 || !EMAIL_REGEX.test(email)) {
    return res.redirect(`${invitesUrl(req, roomCode)}?error=invite_email_invalid`);
  }

  const { token } = await invitationModel.invite({ roomId: room.id, email, invitedBy: req.user.id });
  const existing = await userModel.findByEmail(email);
  const acceptUrl = `${APP_URL}/rooms/invite/${token}`;
  const registerUrl = `${APP_URL}/auth/register`;
  const inviterName = req.user.username;

  // Fire and forget: the invitation row already exists; an SMTP hiccup should
  // not fail the request. Errors are logged.
  const send = existing
    ? sendRoomInviteEmail({
        to: email,
        mode: 'existing',
        roomName: room.room_name,
        inviterName,
        acceptUrl,
        registerUrl,
        lng: (existing.preferences && existing.preferences.language) || 'en',
      })
    : sendRoomInviteEmail({ to: email, mode: 'new', roomName: room.room_name, inviterName, acceptUrl, registerUrl });
  Promise.resolve(send)
    .then((r) => { if (r && r.error) logger.warn('Room invite email failed', { message: r.error.message }); })
    .catch((err) => logger.warn('Room invite email threw', { message: err.message }));

  res.redirect(`${invitesUrl(req, roomCode)}?success=invited`);
}

/**
 * GET /rooms/invite/:token - accept an invitation. Requires the signed-in user
 * to match the invited email. Open-play rooms join immediately; research rooms
 * render the consent interstitial (the subsequent /rooms/join consumes the
 * invitation). Honoured regardless of the room's scheduled opening.
 */
async function acceptInvite(req, res) {
  const invite = await invitationModel.findByToken(req.params.token);
  if (!invite) return res.redirect('/auth/dashboard?error=invite_invalid');

  // Not signed in: send them to log in; the link in their email still works
  // afterwards. (No account yet -> they register, then return via the link.)
  if (!req.user) return res.redirect('/auth/login');

  if (invitationModel.normalizeEmail(req.user.email) !== invite.email) {
    return res.redirect('/auth/dashboard?error=invite_other_account');
  }

  const room = await roomModel.findByRoomCode(invite.room_code);
  if (!room) return res.redirect('/auth/dashboard?error=room_not_found');

  const alreadyMember = await roomModel.findMembership(req.user.id, room.id);
  if (alreadyMember) {
    await invitationModel.markAccepted(room.id, invite.email, req.user.id);
    return res.redirect(`/play/${room.room_code}`);
  }

  if (room.purpose === 'research') {
    // Invitations never bypass research consent; show the interstitial. The
    // consent POST to /rooms/join creates membership and consumes the invite.
    const researchers = await researcherModel.listResearchers(room.id);
    return res.render('room_research_consent', {
      roomCode: room.room_code,
      roomName: room.room_name,
      researchers,
      questions: buildQuestionViewModel(room.demographic_questions),
    });
  }

  // Open-play: join immediately.
  await roomModel.joinRoom(req.user.id, room.room_code);
  await invitationModel.markAccepted(room.id, invite.email, req.user.id);
  res.redirect(`/play/${room.room_code}`);
}

module.exports = { renderInvites, createInvite, acceptInvite };
