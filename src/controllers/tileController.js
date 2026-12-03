/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Tiles: the play-side HTML gallery (/tiles) and a JSON API (/api/tiles) the
 * public website reads so its local gallery stays in sync with the DB (the
 * single source of truth). Both share buildTiles().
 */
const tileModel = require('../models/tileModel.js');
const { variantSet } = require('../utils/imageVariants.js');
const { getRequestLanguage } = require('../utils/url.js');

/**
 * Responsive variant URLs for a tile, derived from its base image_path by the
 * naming convention seedTiles.js writes (<slug>-400 / <slug> / <slug>-full).
 * Returns null for the blank tile (no art). Consumers deliver per context: the
 * grid uses sm/md, the lightbox and print use full.
 */
function variants(base) {
  return variantSet(base, '-400');
}

/**
 * Localized tiles with the few display fields the gallery needs, each carrying
 * its responsive image variants. Asset paths are relative (/img/tiles/...); the
 * website is served the same paths through its own nginx proxy, so they stay
 * same-origin.
 */
async function buildTiles(lng) {
  const tiles = (await tileModel.getLocalizedTiles(lng || 'en'))
    .map((t) => ({ ...t, img: variants(t.image_path) }));
  return { total: tiles.length, tiles };
}

async function renderGallery(req, res) {
  const lng = getRequestLanguage(req);
  const { total, tiles } = await buildTiles(lng);
  res.render('tiles', { tiles, total });
}

/**
 * GET /api/tiles - JSON tile data for the website's local gallery. Asset paths
 * are relative; the website reaches them through its own nginx proxy, so they
 * stay same-origin (CSP- and CORS-clean). Trimmed to the rendered fields.
 */
async function apiTiles(req, res) {
  const lng = (typeof req.query.lng === 'string' ? req.query.lng : 'en');
  const { total, tiles } = await buildTiles(lng);
  const out = tiles.map((t) => ({
    tile_number: t.tile_number,
    name: t.name || '',
    // image is the responsive variant set ({sm, md, full}); null for blank tiles.
    // md is the default display size; full is the top-resolution master.
    image: t.img,
    alt: t.alt || '',
    copies: t.copies || 0,
    blank: !t.image_path,
    illustrator_name: t.show_illustrator ? (t.illustrator_name || null) : null,
  }));
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ total, lng, tiles: out });
}

module.exports = { renderGallery, apiTiles, buildTiles };
