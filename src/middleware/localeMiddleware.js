/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Gate for localized route mounts (/:lang/...). Calls next('route') when
 * req.params.lang is not in SUPPORTED_LANGS so the matching router is
 * skipped and Express continues to try other routes instead of 404'ing.
 */
const { SUPPORTED_LANGS } = require('../utils/url.js');

function requireLocale(req, res, next) {
  if (!SUPPORTED_LANGS.includes(req.params.lang)) return next('route');
  next();
}

module.exports = { requireLocale, SUPPORTED_LANGS };
