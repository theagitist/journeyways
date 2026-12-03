/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Multer configuration for persistent uploads on the journeyways volume.
 * Uses UPLOAD_PATH from environment (e.g. /mnt/journeywaysdata/assets/uploads).
 *
 * Assets flow: Files are saved to UPLOAD_DIR with unique filenames (timestamp-random).
 * Stored paths are relative (e.g. uploads/filename.png) for DB and CDN URLs.
 * Served from the UPLOAD_PATH mount; not by Node.
 */
const path = require('node:path');
const multer = require('multer');

const UPLOAD_DIR = process.env.UPLOAD_PATH || '/mnt/journeywaysdata/assets/uploads';

const storage = multer.diskStorage({
  destination(req, file, cb) {
    cb(null, UPLOAD_DIR);
  },
  filename(req, file, cb) {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ext = path.extname(file.originalname) || '';
    cb(null, `${unique}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

module.exports = { upload, UPLOAD_DIR };
