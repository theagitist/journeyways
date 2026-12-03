/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * System routes: /status (HTML) and /api/status (JSON). Uses systemController.
 */
const express = require('express');
const systemController = require('../controllers/systemController.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.get('/api/status', catchAsync(systemController.getStatus));
router.get('/status', catchAsync(systemController.getStatusPage));

module.exports = router;
