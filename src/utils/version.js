/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Reads app version from project root VERSION file.
 */
const path = require('node:path');
const fs = require('node:fs');

let APP_VERSION = '0.0.1';
try {
  const versionPath = path.join(__dirname, '../../VERSION');
  APP_VERSION = fs.readFileSync(versionPath, 'utf8').trim() || APP_VERSION;
} catch {
  // keep default
}

module.exports = { APP_VERSION };
