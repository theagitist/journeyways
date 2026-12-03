/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Researcher routes: the reading and management surface for research rooms.
 * Mounted at /research and /:lang/research. Every route runs authenticateJWT
 * then requireRoomResearcher (research room + researcher-of-room or admin;
 * 404 on any failure). State-changing routes add a rate limit and csrfVerify.
 */
const express = require('express');
const researcherController = require('../controllers/researcherController.js');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { requireRoomResearcher } = require('../middleware/researcherMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const { rateLimit } = require('../middleware/rateLimit.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

// Tag grant/revoke and config saves are infrequent, deliberate actions; a
// generous per-IP cap bounds abuse without getting in a researcher's way.
const tagLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 });

router.get(
  '/:roomCode/participants',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  catchAsync(researcherController.listParticipants)
);
router.get(
  '/:roomCode/participants/:userId',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  catchAsync(researcherController.readParticipant)
);
router.post(
  '/:roomCode/grant/:userId',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  tagLimiter,
  csrfVerify,
  catchAsync(researcherController.grantResearcher)
);
router.post(
  '/:roomCode/revoke/:userId',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  tagLimiter,
  csrfVerify,
  catchAsync(researcherController.revokeResearcher)
);
router.get(
  '/:roomCode/demographics',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  catchAsync(researcherController.renderDemographicConfig)
);
router.post(
  '/:roomCode/demographics',
  authenticateJWT,
  catchAsync(requireRoomResearcher),
  tagLimiter,
  csrfVerify,
  catchAsync(researcherController.saveDemographicConfig)
);

module.exports = router;
