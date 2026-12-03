/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Wraps async route handlers so rejected promises are passed to next(err),
 * avoiding try/catch in every controller.
 */

/**
 * @param {import('express').RequestHandler} fn - Async route handler (req, res, next)
 * @returns {import('express').RequestHandler} Wrapped handler that forwards errors to next
 */
function catchAsync(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { catchAsync };
