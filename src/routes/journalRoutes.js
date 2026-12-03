/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Journal routes: mounted at /journals.
 * Requires authenticateJWT.
 */
const express = require('express');
const journalController = require('../controllers/journalController.js');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.post('/complete-origins', authenticateJWT, csrfVerify, catchAsync(journalController.completeOrigins));

module.exports = router;
