/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Tile gallery interaction: tap a square map tile to open it in the shared
 * lightbox (/js/lightbox.js), larger, with its name, id, and (when shown) the
 * illustrator credit. Illustrated tiles show the medium image; the blank tile
 * shows a "draw your own" square instead of art. prev/next cycle the set.
 */
(function () {
  var tiles = Array.prototype.slice.call(document.querySelectorAll('.jw-tile'));
  if (!tiles.length || !window.gallerySets || !window.openLightboxFromSet) return;

  window.gallerySets.tiles = tiles.map(function (tile) {
    var name = tile.getAttribute('data-name') || '';
    var id = tile.getAttribute('data-id') || '';
    var md = tile.getAttribute('data-md') || '';
    var credit = tile.getAttribute('data-credit') || '';
    var copies = parseInt(tile.getAttribute('data-copies') || '0', 10);

    var bits = [id];
    if (credit) bits.push('Illustration by ' + credit);
    if (copies > 0) bits.push(copies + ' in the set');
    var subtitle = bits.join('  ·  ');

    if (!md) {
      // Blank tile: a warm dashed square inviting players to make their own place.
      return {
        node: function () {
          var div = document.createElement('div');
          div.className = 'jw-lb-blank';
          var span = document.createElement('span');
          span.textContent = 'Make your own';
          div.appendChild(span);
          return div;
        },
        title: name,
        subtitle: subtitle
      };
    }
    return { src: md, alt: tile.dataset.alt || name, title: name, subtitle: subtitle };
  });

  // The tiles are real <button>s, so Enter/Space already fire click natively.
  tiles.forEach(function (tile, i) {
    tile.addEventListener('click', function () { window.openLightboxFromSet('tiles', i); });
  });
})();
