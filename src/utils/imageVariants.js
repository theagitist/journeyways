/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * One builder for the responsive image variant URLs every component uses. The
 * seeders (seedCards.js, seedTiles.js) write three sizes by naming convention:
 * a small grid variant (<stem>-<sm>.webp), the medium base (the stored path),
 * and the full master (<stem>-full.webp). Card faces and tiles use a 400px
 * small variant; deck backs use 300px. Keep this the single source so the
 * controllers never re-derive the convention.
 *
 * @param {string|null} base - The stored base image path (the medium variant),
 *   e.g. /img/cards/<slug>.webp. Falsy input returns null (text-only cards, the
 *   blank tile).
 * @param {string} [smSuffix='-400'] - The small-variant suffix ('-400' or '-300').
 * @returns {{ sm: string, md: string, full: string } | null}
 */
// Cache-bust suffix for art whose filenames are reused when the image changes (e.g. a
// restyle replacing a webp in place). Bump ASSET_VER on art changes so caches and
// browsers refetch; leave unset for no suffix.
const VER = process.env.ASSET_VER ? ('?v=' + process.env.ASSET_VER) : '';

function variantSet(base, smSuffix = '-400') {
  if (!base) return null;
  const stem = base.replace(/\.webp$/, '');
  return { sm: stem + smSuffix + '.webp' + VER, md: base + VER, full: stem + '-full.webp' + VER };
}

module.exports = { variantSet };
