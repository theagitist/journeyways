/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Tile model: fetches the map tiles. Supports i18n via getLocalizedTiles(lng).
 * The `name` column stores an i18next key (e.g. tiles.mirror_lake), not raw text.
 */
const db = require('../db.js');
const { i18next } = require('../config/i18n.js');

/**
 * @typedef {Object} TileRow
 * @property {number} id
 * @property {number} tile_set_id - Owning set; 0 is the canonical map
 * @property {string|null} tile_number - Letter T + index (e.g., T1, T12)
 * @property {string} name - i18n key (e.g., tiles.mirror_lake)
 * @property {string|null} image_path - Tile art; null for the blank tile
 * @property {number} copies - Physical copies; 0 = unique. Blank tiles repeat
 * @property {string|null} illustrator_name - Art author (seeded "Adri M.")
 * @property {string|null} illustrator_link
 * @property {0|1} show_illustrator
 */

/**
 * Localized description of a component's art (card_art.<file> / tile_art.<file>
 * in the locales, keyed by the image file name), '' when there is no art.
 */
function artAlt(ns, imagePath, lng) {
  if (!imagePath) return '';
  const slug = imagePath.split('/').pop().replace(/\.webp$/, '');
  return i18next.t(`${ns}.${slug}`, { lng: lng || 'en', defaultValue: '' });
}

/**
 * Fetches all tiles in the canonical set, in tile order.
 * @returns {Promise<TileRow[]>}
 */
async function findAll() {
  const { rows } = await db.query(
    `SELECT id, tile_set_id, tile_number, name, image_path, copies,
            illustrator_name, illustrator_link, show_illustrator
     FROM tiles
     WHERE tile_set_id = 0
     ORDER BY id`
  );
  return rows;
}

/**
 * Fetches all tiles and resolves the name key to a localized string.
 * @param {string} lng - Language code (en, fr, es)
 * @returns {Promise<TileRow[]>}
 */
async function getLocalizedTiles(lng) {
  const tiles = await findAll();
  const t = (key) => i18next.t(key, { lng: lng || 'en' });
  return tiles.map((tile) => ({ ...tile, name: t(tile.name), alt: artAlt('tile_art', tile.image_path, lng) }));
}

module.exports = {
  findAll,
  getLocalizedTiles,
};
