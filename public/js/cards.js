/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Card gallery interaction: click a face-down deck pile to deal its cards out
 * (CSS handles the per-deck reveal animation), one deck open at a time. Clicking
 * a dealt card opens it in the shared lightbox (/js/lightbox.js) as the whole
 * card, scaled up. The deck row stays pinned below the navbar and shrinks once
 * the page scrolls past it; opening a deck never scrolls the page.
 */
(function () {
  var piles = Array.prototype.slice.call(document.querySelectorAll('.jw-pile'));
  var panels = Array.prototype.slice.call(document.querySelectorAll('.jw-panel'));
  if (!piles.length) return;

  function closeAll() {
    panels.forEach(function (p) { p.classList.remove('is-open'); p.setAttribute('aria-hidden', 'true'); });
    piles.forEach(function (b) { b.classList.remove('is-active'); b.setAttribute('aria-expanded', 'false'); });
  }

  // Restart the CSS deal animation by forcing a reflow before adding is-open.
  // No scrolling: the row is sticky, so the chosen deck appears below in place.
  function openPanel(panel, pile) {
    closeAll();
    void panel.offsetWidth;
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    pile.classList.add('is-active');
    pile.setAttribute('aria-expanded', 'true');
  }

  piles.forEach(function (pile) {
    pile.addEventListener('click', function () {
      var panel = document.getElementById(pile.getAttribute('data-target'));
      if (!panel) return;
      if (panel.classList.contains('is-open')) closeAll();
      else openPanel(panel, pile);
    });
  });

  panels.forEach(function (panel) {
    var close = panel.querySelector('[data-close]');
    if (close) close.addEventListener('click', function () { closeAll(); });
  });

  // Register each deck as a lightbox set: the item is the whole card, cloned so
  // the close-up is exactly the grid card (the CSS scales it with zoom).
  // prev/next stay bounded to the deck.
  if (window.gallerySets) {
    panels.forEach(function (panel) {
      var slug = panel.id.replace(/^panel-/, '');
      var cards = Array.prototype.slice.call(panel.querySelectorAll('.jw-card'));
      window.gallerySets['cards-' + slug] = cards.map(function (card) {
        return { node: function () {
          var clone = card.cloneNode(true);
          clone.classList.remove('is-zoomable');
          clone.removeAttribute('role');
          clone.removeAttribute('tabindex');
          return clone;
        } };
      });
    });

    var openCard = function (card) {
      var slug = card.getAttribute('data-deck');
      var index = parseInt(card.getAttribute('data-index') || '0', 10);
      if (slug && window.openLightboxFromSet) window.openLightboxFromSet('cards-' + slug, index);
    };
    panels.forEach(function (panel) {
      Array.prototype.slice.call(panel.querySelectorAll('.jw-card')).forEach(function (card) {
        card.addEventListener('click', function () { openCard(card); });
        card.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCard(card); }
        });
      });
    });
  }

  // Esc closes the open deck (only when the lightbox is not handling Esc itself).
  document.addEventListener('keydown', function (e) {
    var lb = document.getElementById('lightbox');
    if (lb && lb.classList.contains('active')) return;
    if (e.key === 'Escape') closeAll();
  });

  // Pin the deck row right below the (sticky) navbar and shrink it once the page
  // scrolls past the sentinel. Measuring the navbar keeps the offset correct
  // regardless of its rendered height.
  var row = document.querySelector('.jw-decks-row');
  var sentinel = document.querySelector('.jw-decks-sentinel');
  var navbar = document.querySelector('nav.navbar') || document.querySelector('nav');
  var navH = navbar ? Math.round(navbar.getBoundingClientRect().height) : 64;
  if (row) row.style.setProperty('--jw-nav-h', navH + 'px');
  if (row && sentinel && 'IntersectionObserver' in window) {
    var obs = new IntersectionObserver(function (entries) {
      row.classList.toggle('is-stuck', !entries[0].isIntersecting);
    }, { rootMargin: '-' + navH + 'px 0px 0px 0px', threshold: 0 });
    obs.observe(sentinel);
  }
})();
