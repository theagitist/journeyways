/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Card gallery route (read-only deck browser). Public: it shows only game card
 * content (prompts, quotes) and is linked from the public website nav. Global
 * optionalAuthenticateJWT still populates req.user when a player is signed in,
 * so the navbar adapts.
 */
const express = require('express');
const cardController = require('../controllers/cardController.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.get('/', catchAsync(cardController.renderGallery));

module.exports = router;
