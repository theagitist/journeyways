/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room routes: POST /rooms/create, POST /rooms/join.
 * Requires authenticateJWT.
 */
const express = require('express');
const roomController = require('../controllers/roomController.js');
const invitationController = require('../controllers/invitationController.js');
const sessionController = require('../controllers/sessionController.js');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const { rateLimit } = require('../middleware/rateLimit.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

// Room codes are 4 chars from a 32-char alphabet (~1M codes). Without a tight
// per-IP limit, an attacker could enumerate the keyspace from a single host.
// 5 attempts per minute is generous for legitimate "I mistyped the code" use.
const joinLimiter = rateLimit({ windowMs: 60 * 1000, max: 5 });
// Sending an invitation triggers an email; bound it per IP.
const inviteLimiter = rateLimit({ windowMs: 60 * 1000, max: 15 });
// Scheduling sessions is a cheap DB write but still worth a sane per-IP bound.
const scheduleLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 });

router.post('/create', authenticateJWT, csrfVerify, catchAsync(roomController.createRoom));
router.post('/join', authenticateJWT, joinLimiter, csrfVerify, catchAsync(roomController.joinRoom));

// Accept an invitation. No authenticateJWT here: the handler reads the global
// optional auth and redirects to login when signed out, so the emailed link is
// friendly rather than producing a 401.
router.get('/invite/:token', catchAsync(invitationController.acceptInvite));

// Invitation management (creator or admin).
router.get('/:roomCode/invitations', authenticateJWT, catchAsync(invitationController.renderInvites));
router.post(
  '/:roomCode/invitations',
  authenticateJWT,
  inviteLimiter,
  csrfVerify,
  catchAsync(invitationController.createInvite)
);

// Scheduled session management (creator or admin).
router.get('/:roomCode/sessions', authenticateJWT, catchAsync(sessionController.renderSessions));
router.post(
  '/:roomCode/sessions',
  authenticateJWT,
  scheduleLimiter,
  csrfVerify,
  catchAsync(sessionController.createSession)
);
router.post(
  '/:roomCode/sessions/:id/delete',
  authenticateJWT,
  csrfVerify,
  catchAsync(sessionController.deleteSession)
);

module.exports = router;
