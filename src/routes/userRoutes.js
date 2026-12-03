/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * User profile routes: GET /profile, POST /profile/update, POST /profile/upload.
 */
const express = require('express');
const { authenticateJWT } = require('../middleware/authMiddleware.js');
const { csrfVerify } = require('../middleware/csrfMiddleware.js');
const userController = require('../controllers/userController.js');
const { singleAvatar } = require('../utils/uploader.js');
const { catchAsync } = require('../utils/catchAsync.js');
const { getLocalizedUrl } = require('../utils/url.js');

const router = express.Router();

function withUploadErrorHandling(req, res, next) {
  singleAvatar(req, res, (err) => {
    if (err) {
      const profileUrl = getLocalizedUrl('/profile', res.locals.language);
      const msg = err.code === 'LIMIT_FILE_SIZE' ? (res.locals.t && res.locals.t('profile.upload_error_size')) || 'File too large (max 2MB).' : (err.message || (res.locals.t && res.locals.t('profile.upload_error')) || 'Upload failed.');
      req.flash('error', msg);
      return res.redirect(profileUrl);
    }
    next();
  });
}

router.get('/profile', authenticateJWT, catchAsync(userController.getProfile));
router.post('/profile/update', authenticateJWT, csrfVerify, catchAsync(userController.updateProfile));
// csrfVerify runs after multer so req.body._csrf is populated from the multipart form
router.post('/profile/upload', authenticateJWT, withUploadErrorHandling, csrfVerify, catchAsync(userController.handleUpload));

module.exports = router;
