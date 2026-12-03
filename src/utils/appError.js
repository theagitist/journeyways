/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * AppError: Centralized custom error for operational (predictable) failures.
 * Distinguishes expected errors (validation, not found) from programming bugs.
 * Use in controllers and middleware: throw new AppError('message', 400).
 *
 * @extends Error
 */
class AppError extends Error {
  /**
   * @param {string} message - English fallback message. Logged as-is and shown
   *   to the user only when no `i18n.key` is provided or the locale lookup
   *   misses (i18next `defaultValue`).
   * @param {number} [statusCode=500] - HTTP status (e.g. 400, 404, 500)
   * @param {{ key?: string, opts?: object }} [i18n] - Optional i18n key and
   *   interpolation options. errorMiddleware translates with
   *   `req.t(key, { defaultValue: message, ...opts })` so fr/es users see the
   *   localized string while logs and string-matching code (e.g.
   *   `registerErrorToCode`) keep reading the English `message`.
   */
  constructor(message, statusCode = 500, i18n) {
    super(message);
    this.statusCode = statusCode;
    this.status = statusCode >= 400 && statusCode < 500 ? 'fail' : 'error';
    this.isOperational = true;

    if (i18n && typeof i18n === 'object') {
      if (typeof i18n.key === 'string' && i18n.key.length > 0) {
        this.i18nKey = i18n.key;
      }
      if (i18n.opts && typeof i18n.opts === 'object') {
        this.i18nOpts = i18n.opts;
      }
    }

    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = { AppError };
