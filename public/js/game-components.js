/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * THE single renderer for every JOURNEYWAYS game component. One source of
 * truth, used isomorphically: required in Node for server-side EJS (the play
 * /cards and /tiles galleries, via app.locals) and loaded as a <script> in the
 * browser (window.JWComponents) for the game table, the dashboard easter egg,
 * and the public website. Do NOT hand-write a component's markup anywhere else:
 * every surface must call these functions so a component renders identically
 * across all outlets. The matching styles are the single CSS source
 * /css/game-components.css.
 *
 * Components so far: cards and tiles. More are coming (player tokens, meeples,
 * etc.) — add their renderers HERE (e.g. tokenFace) and their styles to
 * game-components.css; never start a second renderer.
 *
 * Each component has two sides:
 *   - cardFace / tileFace : the face-up component (art, text).
 *   - cardBack / tileBack : the face-down back. A card back is its deck-colour
 *     back image; a tile back is the shared spiral back (tile-back.webp).
 *
 * Normalized card face object:
 *   { color, deckSlug, isText, title, content, author, number, copies,
 *     image: { sm, md, full } | null, alt }  (alt = localized art description)
 * Normalized tile face object:
 *   { name, number, isBlank, copies, credit, image: { sm, md, full } | null, alt }
 *
 * Functions return HTML strings. Server EJS prints them with <%- %>; browser
 * code wraps them into a node (e.g. via a <template>) and may add context
 * classes. All dynamic values are HTML-escaped here.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JWComponents = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // --- Shared client DOM helpers --------------------------------------------
  // Browser-only (they touch document); never called server-side. Kept here so
  // every surface that loads this module (galleries, game table, dashboard egg,
  // website) shares ONE implementation instead of re-declaring its own.

  // Parse one element of HTML (typically a component returned above) into a node.
  function nodeFromHTML(html) {
    var t = document.createElement('template');
    t.innerHTML = String(html).trim();
    return t.content.firstElementChild;
  }

  // Build an element: el('div', { class, style, text, ...attrs }, [childNodes]).
  // 'style' sets cssText, 'text' sets textContent, anything else is an attribute.
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'style') n.style.cssText = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  // Every card of a kind shares one text size (game-components.css). A card
  // whose text overflows the space under its art steps down a fixed ladder, so
  // the deck shows only a few sizes. It is measured, not guessed from length,
  // so it holds in every language. Browser-only: cards are fitted as they
  // appear, when they resize (a hidden card has no size until shown), and once
  // the card font has loaded. Server-rendered cards start at full size.
  var FIT_STEPS = [1, 0.88, 0.78, 0.7];
  function fitCard(card) {
    var body = card.querySelector('.jw-card-body');
    if (!body || !body.clientHeight) return;
    for (var i = 0; i < FIT_STEPS.length; i++) {
      card.style.setProperty('--text-scale', FIT_STEPS[i]);
      if (body.scrollHeight <= body.clientHeight + 1) return;
    }
  }
  function fitCards() {
    var seen = new WeakSet();
    var ro = new ResizeObserver(function (entries) {
      entries.forEach(function (e) { fitCard(e.target); });
    });
    function scan(node) {
      var list = node.matches && node.matches('.jw-card') ? [node] : [];
      if (node.querySelectorAll) list = list.concat([].slice.call(node.querySelectorAll('.jw-card')));
      list.forEach(function (c) { if (!seen.has(c)) { seen.add(c); ro.observe(c); } });
    }
    scan(document);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); }); });
    }).observe(document.documentElement, { childList: true, subtree: true });
    if (document.fonts) document.fonts.load('1em Nunito').then(function () {
      document.querySelectorAll('.jw-card').forEach(fitCard);
    });
  }
  if (typeof document !== 'undefined' && typeof ResizeObserver !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitCards);
    else fitCards();
  }

  // --- Card face ------------------------------------------------------------
  function cardClasses(face, opts) {
    var c = ['jw-card'];
    if (face.isText || !face.image) c.push('jw-card--text');
    if (face.deckSlug === 'countdown') c.push('jw-card--black');
    if (opts.interactive) c.push('is-zoomable');
    if (opts.extraClass) c.push(opts.extraClass);
    return c.join(' ');
  }

  function cardFace(face, opts) {
    opts = opts || {};
    face = face || {};
    var style = '--suit: ' + esc(face.color || '#9ca3af') + ';';
    if (opts.index != null) style += ' --i: ' + Number(opts.index) + ';';
    if (opts.count != null) style += ' --n: ' + Number(opts.count) + ';';
    var label = face.title || face.number || 'card';
    var attrs = '';
    if (opts.interactive) {
      attrs = ' role="button" tabindex="0"'
        + ' data-deck="' + esc(face.deckSlug || '') + '"'
        + (opts.index != null ? ' data-index="' + Number(opts.index) + '"' : '')
        + ' aria-label="View ' + esc(label) + ' up close"';
    }
    // The outer <article> is the CSS query container (sized by its slot); the
    // inset .jw-card-face holds all visuals + content so every cqw metric scales
    // against the card's own width. See game-components.css.
    var h = '<article class="' + cardClasses(face, opts) + '" style="' + style + '"'
      + (face.number ? ' data-card="' + esc(face.number) + '"' : '') + attrs + '>';
    h += '<div class="jw-card-face">';
    h += '<span class="jw-card-suit" aria-hidden="true"></span>';
    if (opts.showCopies && face.copies > 1) {
      h += '<span class="jw-card-copies" title="copies in the deck">×' + esc(face.copies) + '</span>';
    }
    if (face.title) h += '<h3 class="jw-card-title">' + esc(face.title) + '</h3>';
    if (face.image) {
      var csm = face.image.sm || face.image.md || '';
      h += '<div class="jw-card-art"><img src="' + esc(csm) + '"';
      if (face.image.sm && face.image.md) {
        h += ' srcset="' + esc(face.image.sm) + ' 400w, ' + esc(face.image.md) + ' 1000w" sizes="(max-width: 640px) 45vw, 180px"';
      }
      h += ' alt="' + esc(face.alt || face.title || face.number || '') + '" loading="lazy" /></div>';
    }
    h += '<div class="jw-card-body"><p class="jw-card-text">' + esc(face.content || '') + '</p>';
    if (face.author) h += '<p class="jw-card-author">- ' + esc(face.author) + ' -</p>';
    h += '</div>';
    if (face.number) h += '<span class="jw-card-id">' + esc(face.number) + '</span>';
    h += '</div></article>';
    return h;
  }

  // --- Card back (deck-colour back image) -----------------------------------
  function cardBack(opts) {
    opts = opts || {};
    var back = opts.back || (opts.backs && (opts.backs.sm || opts.backs.md)) || '';
    var cls = 'jw-card-back' + (opts.extraClass ? ' ' + opts.extraClass : '');
    var style = back ? ' style="--back: url(\'' + esc(back) + '\');"' : '';
    return '<div class="' + cls + '"' + style + ' aria-hidden="true"></div>';
  }

  // --- Tile face ------------------------------------------------------------
  // Default: the framed square gallery tile (interactive button optional).
  // opts.bare: a plain <img> / blank <div> token for the game-table felt (keeps
  // its own positioning class via opts.extraClass), matching legacy buildTileImg.
  function tileFace(face, opts) {
    opts = opts || {};
    face = face || {};
    var blank = face.isBlank || !face.image;

    if (opts.bare) {
      if (blank) {
        return '<div class="' + ((opts.extraClass || '') + ' jw-placed-tile--blank').trim() + '">' + esc(opts.blankText || 'Blank') + '</div>';
      }
      var bsm = face.image.sm || face.image.md || '';
      var bimg = '<img class="' + esc(opts.extraClass || '') + '" src="' + esc(bsm) + '"';
      if (face.image.sm && face.image.md) bimg += ' srcset="' + esc(face.image.sm) + ' 400w, ' + esc(face.image.md) + ' 900w"';
      bimg += ' alt="' + esc(face.alt || face.name || 'Map tile') + '" />';
      return bimg;
    }

    var cls = ['jw-tile'];
    if (blank) cls.push('jw-tile--blank');
    if (opts.extraClass) cls.push(opts.extraClass);
    var tag = opts.interactive ? 'button' : 'div';
    var open = '<' + tag + ' class="' + cls.join(' ') + '"' + (opts.interactive ? ' type="button"' : '');
    if (opts.interactive) {
      open += ' data-name="' + esc(face.name || '') + '"'
        + ' data-id="' + esc(face.number || '') + '"'
        + ' data-md="' + esc(face.image ? (face.image.md || '') : '') + '"'
        + ' data-full="' + esc(face.image ? (face.image.full || '') : '') + '"'
        + ' data-credit="' + esc(face.credit || '') + '"'
        + ' data-alt="' + esc(face.alt || '') + '"'
        + ' data-copies="' + esc(face.copies != null ? face.copies : '') + '"'
        + ' aria-label="' + esc((face.name || 'Map') + ' tile') + '"';
    }
    open += '>';
    var h = open;
    if (blank) {
      h += '<span class="jw-tile-blank-text">' + esc(opts.blankText || 'Make your own') + '</span>';
      if (opts.showCopies && face.copies > 0) {
        h += '<span class="jw-tile-copies" title="copies in the set">×' + esc(face.copies) + '</span>';
      }
    } else {
      var tsm = face.image.sm || face.image.md || '';
      h += '<img class="jw-tile-art" src="' + esc(tsm) + '"';
      if (face.image.sm && face.image.md) h += ' srcset="' + esc(face.image.sm) + ' 400w, ' + esc(face.image.md) + ' 900w" sizes="(max-width: 640px) 45vw, 200px"';
      h += ' alt="' + esc(face.alt || face.name || '') + '" loading="lazy" />';
    }
    if (face.number) h += '<span class="jw-tile-id">' + esc(face.number) + '</span>';
    h += '</' + tag + '>';
    return h;
  }

  // --- Tile back (shared painted back) --------------------------------------
  function tileBack(opts) {
    opts = opts || {};
    var cls = 'jw-tile-back jw-tile-back-art' + (opts.extraClass ? ' ' + opts.extraClass : '');
    return '<div class="' + cls + '" aria-hidden="true"></div>';
  }

  return {
    cardFace: cardFace,
    cardBack: cardBack,
    tileFace: tileFace,
    tileBack: tileBack,
    cardClasses: cardClasses,
    escapeHtml: esc,
    nodeFromHTML: nodeFromHTML,
    el: el,
  };
});
