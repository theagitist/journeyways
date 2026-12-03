/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Read-only JSON API consumed by the JOURNEYWAYS website's local card and tile
 * galleries.
 *
 * Locked to the JOURNEYWAYS domains in code (not only at nginx): the website
 * reaches it through its own nginx proxy, which presents Host www.journeyways.ca;
 * a direct hit to play.journeyways.ca/api/cards (or any fork on another domain)
 * fails the host check and gets a 404. This keeps the cards "in the game" even
 * if the repo is cloned or forked. The data is public game content, so no
 * secret is needed; the gate just prevents the endpoint from becoming an open
 * cross-origin API.
 */
const express = require('express');
const cardController = require('../controllers/cardController.js');
const tileController = require('../controllers/tileController.js');
const { catchAsync } = require('../utils/catchAsync.js');

const router = express.Router();

const ALLOWED_HOSTS = new Set([
  'www.journeyways.ca',
  'journeyways.ca',
  'localhost',
  '127.0.0.1',
]);

function requireJourneywaysHost(req, res, next) {
  const host = String(req.headers.host || '').toLowerCase().split(':')[0];
  if (!ALLOWED_HOSTS.has(host)) return res.status(404).end();
  next();
}

router.get('/cards', requireJourneywaysHost, catchAsync(cardController.apiCards));
router.get('/tiles', requireJourneywaysHost, catchAsync(tileController.apiTiles));

module.exports = router;
