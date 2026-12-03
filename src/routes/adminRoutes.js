/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Admin routes: protected by authenticateJWT (strict) + isAdmin. Mount at /admin.
 * Strict JWT auth runs first so expired/invalid tokens produce 401, not a silent
 * redirect from isAdmin's null-user fallback.
 */
const express = require('express');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { isAdmin } = require('../middleware/adminMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const adminController = require('../controllers/adminController.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

router.use(authenticateJWT, isAdmin);

router.get('/dashboard', catchAsync(adminController.getDashboard));
router.get('/rooms', catchAsync(adminController.manageRooms));
router.get('/system', catchAsync(adminController.getSystem));
router.post('/system/update', csrfVerify, catchAsync(adminController.updateSystemSettings));
router.post('/rooms/delete/:id', csrfVerify, catchAsync(adminController.deleteRoom));
router.post('/toggle-role/:id', csrfVerify, catchAsync(adminController.toggleRole));
router.post('/resend-verification/:id', csrfVerify, catchAsync(adminController.resendVerification));
router.post('/delete/:id', csrfVerify, catchAsync(adminController.deletePlayer));
router.post('/purge-unverified', csrfVerify, catchAsync(adminController.purgeUnverified));
router.post('/create-player', csrfVerify, catchAsync(adminController.createPlayer));
router.get('/pending-deletions', adminController.getPendingDeletions);
router.post('/pending-deletions/:id/cancel', csrfVerify, adminController.cancelPendingDeletion);
router.post('/pending-deletions/:id/delete-now', csrfVerify, adminController.deleteNowFromPending);

module.exports = router;
