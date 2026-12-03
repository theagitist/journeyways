/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Legal routes: Terms of Service and Privacy Policy. Public, no authentication.
 */
const express = require('express');
const legalController = require('../controllers/legalController.js');

const router = express.Router();

router.get('/terms', legalController.renderToS);
router.get('/privacy', legalController.renderPrivacy);
router.get('/security', legalController.renderSecurity);

module.exports = router;
