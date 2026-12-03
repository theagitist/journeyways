/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Play routes: mounted at /play (e.g. GET /play/:roomCode, POST /play/create).
 * Requires authenticateJWT for room access.
 */
const express = require('express');
const roomController = require('../controllers/roomController.js');
const journalController = require('../controllers/journalController.js');
const drawingController = require('../controllers/drawingController.js');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.post('/create', authenticateJWT, csrfVerify, catchAsync(roomController.createRoom));
router.get('/:roomCode', authenticateJWT, catchAsync(roomController.renderRoom));
// The picture on a player's piece (their character sketch, or their profile picture).
router.get('/:roomCode/piece/:userId', authenticateJWT, catchAsync(journalController.servePiece));
router.post('/:roomCode/journal', authenticateJWT, csrfVerify, catchAsync(journalController.updateCharacter));
router.patch('/:roomCode/journal', authenticateJWT, csrfVerify, catchAsync(journalController.updateOrigins));
// Pictures players make (tiles, sticky notes, journal, closing sheet); see drawingController.
router.post('/:roomCode/drawings', authenticateJWT, csrfVerify, catchAsync(drawingController.create));
router.get('/:roomCode/drawings-pending', authenticateJWT, catchAsync(drawingController.pending));
router.get('/:roomCode/drawings/:id', authenticateJWT, catchAsync(drawingController.serve));
router.post('/:roomCode/drawings/:id/review', authenticateJWT, csrfVerify, catchAsync(drawingController.review));
router.post('/:roomCode/journal/entries', authenticateJWT, csrfVerify, catchAsync(journalController.addEntry));
router.patch('/:roomCode/journal/entries/:entryId', authenticateJWT, csrfVerify, catchAsync(journalController.editEntry));
router.put('/:roomCode/journal/closing', authenticateJWT, csrfVerify, catchAsync(journalController.saveClosing));
router.delete('/:roomCode/journal/entries/:entryId', authenticateJWT, csrfVerify, catchAsync(journalController.deleteEntry));

module.exports = router;
