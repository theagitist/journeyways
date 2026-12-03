/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Card model: fetches cards with card_types. Supports i18n via getLocalizedCards(lng).
 * Title and content in DB store i18next keys (e.g., cards.movement_01.title).
 */
const db = require('../db.js');
const { i18next } = require('../config/i18n.js');

/**
 * @typedef {Object} CardRow
 * @property {number} id
 * @property {number} card_type_id
 * @property {string|null} card_number - Type letter + index (e.g., R1, B12)
 * @property {string} title - i18n key (e.g., cards.encounter_01.title)
 * @property {string} content - i18n key (e.g., cards.encounter_01.content)
 * @property {string|null} image_path
 * @property {number} copies - How many times the design was printed in the board game; 0 = unique
 * @property {string|null} author_name - Quote author (Reflection/blue cards)
 * @property {string|null} author_link
 * @property {string|null} illustrator_name - Art author (seeded "Adri M.")
 * @property {string|null} illustrator_link
 * @property {0|1} show_author
 * @property {0|1} show_illustrator
 * @property {string} type_name - from card_types
 * @property {string} card_back_path
 * @property {string} theme_color
 * @property {string} code_letter - Card-number prefix (R/G/B/K/P)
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
 * Fetches all cards joined with card_types.
 * @returns {Promise<CardRow[]>}
 */
async function findAll() {
  const { rows } = await db.query(
    `SELECT c.id, c.card_type_id, c.card_number, c.title, c.content, c.image_path,
            c.copies, c.author_name, c.author_link,
            c.illustrator_name, c.illustrator_link, c.show_author, c.show_illustrator,
            ct.type_name, ct.card_back_path, ct.theme_color, ct.code_letter
     FROM cards c
     JOIN card_types ct ON c.card_type_id = ct.id
     ORDER BY ct.id, c.id`
  );
  return rows;
}

/**
 * Fetches all cards and resolves title/content keys to localized strings.
 * @param {string} lng - Language code (en, fr, es)
 * @returns {Promise<Array<{ id: number, card_type_id: number, title: string, content: string, image_path: string|null, type_name: string, card_back_path: string, theme_color: string }>>}
 */
async function getLocalizedCards(lng) {
  const cards = await findAll();
  const t = (key) => i18next.t(key, { lng: lng || 'en' });
  return cards.map((card) => ({
    ...card,
    title: t(card.title),
    content: t(card.content),
    alt: artAlt('card_art', card.image_path, lng),
  }));
}

module.exports = {
  findAll,
  getLocalizedCards,
};
