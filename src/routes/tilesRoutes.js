/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Tile gallery route (read-only map-tile browser). Public, like the card
 * gallery: it shows only game tile art and is linked from the public website.
 * Global optionalAuthenticateJWT still populates req.user when a player is
 * signed in, so the navbar adapts.
 */
const express = require('express');
const tileController = require('../controllers/tileController.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.get('/', catchAsync(tileController.renderGallery));

module.exports = router;
