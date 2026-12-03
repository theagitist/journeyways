/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Cards: the play-side HTML gallery (/cards) and a JSON API (/api/cards) that
 * the public website reads so its own local gallery stays in sync with the DB
 * (the single source of truth). Both share buildDecks().
 */
const cardModel = require('../models/cardModel.js');
const { variantSet } = require('../utils/imageVariants.js');
const { getRequestLanguage } = require('../utils/url.js');
const { i18next } = require('../config/i18n.js');

// Deck display order, plus a slug (for the back image) and a distinct reveal
// effect per deck so opening each one feels different.
const DECK_META = {
  Encounter:  { slug: 'encounter',  effect: 'fan' },
  Movement:   { slug: 'movement',   effect: 'spread' },
  Reflection: { slug: 'reflection', effect: 'cascade' },
  Countdown:  { slug: 'countdown',  effect: 'deal' },
  Group:      { slug: 'group',      effect: 'pop' },
};
const DECK_ORDER = Object.keys(DECK_META);

/**
 * Responsive variant URLs for a card face, derived from its base image_path by
 * the naming convention seedCards.js writes (<slug>-400 / <slug> / <slug>-full).
 * Returns null for text-only cards. Consumers deliver per context: the gallery
 * grid uses sm/md, print and the API's full field use the master.
 */
function faceVariants(base) {
  return variantSet(base, '-400');
}

/** Responsive variant URLs for a deck back (<slug>-300 / <slug> / <slug>-full). */
function backVariants(slug) {
  return variantSet(`/img/cards/backs/back-${slug}.webp`, '-300');
}

/**
 * Groups localized cards into ordered decks with back image + effect metadata.
 * Each card carries its responsive face variants, each deck its back variants.
 * Asset paths are relative (/img/cards/...); the website is served the same paths
 * through its own nginx proxy, so they stay same-origin.
 */
async function buildDecks(lng) {
  const cards = await cardModel.getLocalizedCards(lng || 'en');
  const byType = {};
  for (const c of cards) {
    (byType[c.type_name] = byType[c.type_name] || []).push(c);
  }
  const known = DECK_ORDER.filter((t) => byType[t]);
  const extra = Object.keys(byType).filter((t) => !DECK_ORDER.includes(t));
  const decks = [...known, ...extra].map((type) => {
    const meta = DECK_META[type] || { slug: type.toLowerCase(), effect: 'fan' };
    return {
      // Display name localized via card_types.<slug> (defaults to the English
      // type). slug stays English so IDs/back-image paths are stable.
      type: i18next.t(`card_types.${meta.slug}`, { lng: lng || 'en', defaultValue: type }),
      // Colour name of the deck's suit ("Red"; es/fr agree with "carta"/"carte"),
      // singular and plural, so every surface names the suits the same way.
      colour_name: i18next.t(`card_colours.${meta.slug}`, { lng: lng || 'en', defaultValue: '' }),
      colour_name_plural: i18next.t(`card_colours_plural.${meta.slug}`, { lng: lng || 'en', defaultValue: '' }),
      slug: meta.slug,
      effect: meta.effect,
      back: backVariants(meta.slug),
      color: byType[type][0].theme_color,
      letter: byType[type][0].code_letter,
      cards: byType[type].map((c) => ({ ...c, img: faceVariants(c.image_path) })),
    };
  });
  return { total: cards.length, decks };
}

async function renderGallery(req, res) {
  const lng = getRequestLanguage(req);
  const { total, decks } = await buildDecks(lng);
  res.render('cards', { decks, total });
}

/**
 * GET /api/cards - JSON deck data for the website's local gallery. Asset paths
 * are relative (/img/cards/...); the website is served the same paths through
 * its own nginx proxy, so they stay same-origin (CSP- and CORS-clean). Trimmed
 * to just the fields the gallery renders.
 */
async function apiCards(req, res) {
  const lng = (typeof req.query.lng === 'string' ? req.query.lng : 'en');
  const { total, decks } = await buildDecks(lng);
  const out = decks.map((d) => ({
    type: d.type,
    colour_name: d.colour_name,
    colour_name_plural: d.colour_name_plural,
    slug: d.slug,
    effect: d.effect,
    color: d.color,
    letter: d.letter,
    back: d.back,
    cards: d.cards.map((c) => ({
      card_number: c.card_number,
      title: c.title || '',
      content: c.content || '',
      // image is the responsive variant set ({sm, md, full}); null for text cards.
      image: c.img,
      alt: c.alt || '',
      copies: c.copies || 0,
      author_name: c.show_author ? (c.author_name || null) : null,
    })),
  }));
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ total, lng, decks: out });
}

module.exports = { renderGallery, apiCards, buildDecks };
