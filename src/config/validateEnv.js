/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Environment validator. Call after dotenv.config().
 * Returns { isValid, missing }; caller may run in Safe Mode instead of exiting.
 */
const REQUIRED_VARS = [
  'DB_HOST',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'JWT_SECRET',
  'LOG_PATH',
  'UPLOAD_PATH',
  'SESSION_SECRET',
  'TURNSTILE_SITE_KEY',
  'TURNSTILE_SECRET_KEY',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
  'APP_URL',
];

/**
 * Validates that all REQUIRED_VARS are set (defined, non-null, non-empty string).
 * Returns { isValid, missing } instead of exiting. Caller decides how to handle.
 */
function validateEnv() {
  const missing = [];
  for (const key of REQUIRED_VARS) {
    const val = process.env[key];
    if (val === undefined || val === null || (typeof val === 'string' && val.trim() === '')) {
      missing.push(key);
    }
  }
  if (missing.length > 0) {
    console.error('Missing required environment variable(s): ' + missing.join(', '));
    console.error('Set them in .env and try again. App running in Safe Mode.');
  }
  return { isValid: missing.length === 0, missing };
}

module.exports = { validateEnv, REQUIRED_VARS };
