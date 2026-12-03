/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Profile picture upload config. Uses memoryStorage so the controller can re-encode
 * through sharp before writing to disk (rejects non-images regardless of Content-Type
 * or extension, and strips EXIF).
 */
const multer = require('multer');

const MAX_SIZE = 2 * 1024 * 1024; // 2MB
const ALLOWED_MIMES = ['image/png', 'image/jpeg', 'image/webp'];

function fileFilter(req, file, cb) {
  if (ALLOWED_MIMES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only PNG, JPEG, and WebP images are allowed'), false);
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE },
  fileFilter,
});

const singleAvatar = upload.single('avatar');

module.exports = {
  singleAvatar,
  upload,
  MAX_SIZE,
};
