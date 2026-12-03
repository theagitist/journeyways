/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * One shared lightbox for the play galleries, ported from the public site so the
 * two stay on par. Pages register a set in window.gallerySets and call
 * window.openLightboxFromSet(setName, index); no page duplicates the markup or
 * styling. An item is either an image ({ src, alt, title, subtitle }) or a rich
 * DOM node ({ node: fn } returning an element, e.g. a whole card).
 */
(function () {
  var gallerySets = {};
  var currentSet = null;
  var currentIndex = 0;

  function buildLightboxDOM() {
    if (document.getElementById('lightbox')) return;
    var lb = document.createElement('div');
    lb.id = 'lightbox';
    lb.className = 'lightbox';
    lb.innerHTML =
      '<div class="lightbox-box">' +
        '<button class="lightbox-close" type="button" aria-label="Close">&times;</button>' +
        '<button class="lightbox-nav lightbox-prev" type="button" aria-label="Previous">&#10094;</button>' +
        '<button class="lightbox-nav lightbox-next" type="button" aria-label="Next">&#10095;</button>' +
        '<div class="lightbox-stage" id="lightbox-stage"><img class="lightbox-content" id="lightbox-img" src="" alt=""></div>' +
        '<div class="lightbox-caption"><h3 id="lightbox-title"></h3><p id="lightbox-subtitle"></p></div>' +
      '</div>';
    document.body.appendChild(lb);
    lb.addEventListener('click', function (e) { if (e.target === lb) closeLightbox(); });
    lb.querySelector('.lightbox-close').addEventListener('click', closeLightbox);
    lb.querySelector('.lightbox-prev').addEventListener('click', function () { navigateLightbox(-1); });
    lb.querySelector('.lightbox-next').addEventListener('click', function () { navigateLightbox(1); });
  }

  function openLightboxFromSet(setName, index) {
    if (!gallerySets[setName]) return;
    currentSet = setName;
    currentIndex = index;
    var lightbox = document.getElementById('lightbox');
    if (!lightbox) return;
    if (gallerySets[setName].length <= 1) lightbox.classList.add('single-image');
    else lightbox.classList.remove('single-image');
    lightbox.classList.add('active');
    document.body.style.overflow = 'hidden';
    updateLightbox();
  }

  function updateLightbox() {
    var set = gallerySets[currentSet];
    var item = set && set[currentIndex];
    var stage = document.getElementById('lightbox-stage');
    var img = document.getElementById('lightbox-img');
    var title = document.getElementById('lightbox-title');
    var subtitle = document.getElementById('lightbox-subtitle');
    var caption = document.querySelector('.lightbox-caption');
    if (!item || !stage) return;

    var prevNode = stage.querySelector('.lightbox-node');
    if (prevNode) prevNode.remove();

    if (item.node) {
      if (img) img.style.display = 'none';
      var node = (typeof item.node === 'function') ? item.node() : item.node;
      if (node) { node.classList.add('lightbox-node'); stage.appendChild(node); }
    } else if (img) {
      img.style.display = '';
      img.src = item.src;
      img.alt = item.alt || '';
    }

    if (title) title.textContent = item.title || '';
    if (subtitle) subtitle.textContent = item.subtitle || '';
    if (caption) caption.style.display = (item.title || item.subtitle) ? '' : 'none';
  }

  function navigateLightbox(direction) {
    var set = gallerySets[currentSet];
    if (!set) return;
    currentIndex += direction;
    if (currentIndex < 0) currentIndex = set.length - 1;
    else if (currentIndex >= set.length) currentIndex = 0;
    updateLightbox();
  }

  function closeLightbox() {
    var lb = document.getElementById('lightbox');
    if (lb) {
      lb.classList.remove('active');
      document.body.style.overflow = '';
    }
  }

  buildLightboxDOM();
  window.gallerySets = gallerySets;
  window.openLightboxFromSet = openLightboxFromSet;
  window.closeLightbox = closeLightbox;
  window.navigateLightbox = navigateLightbox;

  document.addEventListener('keydown', function (event) {
    var lightbox = document.getElementById('lightbox');
    if (!lightbox || !lightbox.classList.contains('active')) return;
    if (event.key === 'Escape') closeLightbox();
    else if (event.key === 'ArrowLeft') navigateLightbox(-1);
    else if (event.key === 'ArrowRight') navigateLightbox(1);
  });
})();
