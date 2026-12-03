/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Pictures to review (the room's creator, researchers, admins): uploaded
 * pictures wait here until a person approves or turns them down. Nothing is
 * judged automatically (see drawingController). Opened from the avatar menu;
 * the avatar shows a dot while something is waiting.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var socket = window.JW_SOCKET;
  var openBtn = document.getElementById('review-open');
  if (!DATA.isReviewer || !openBtn || !socket) return;
  var T = (DATA.i18n && DATA.i18n.review) || {};
  function tr(k, f) { return typeof T[k] === 'string' ? T[k] : f; }
  var base = '/play/' + encodeURIComponent(DATA.roomCode || '');
  var countEl = document.getElementById('review-count');
  var dot = document.getElementById('review-dot');
  var items = [];
  var dlg = null;

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return (m && m.content) || '';
  }
  function paintCount() {
    var n = items.length;
    if (countEl) { countEl.textContent = String(n); countEl.classList.toggle('hidden', n === 0); }
    if (dot) dot.classList.toggle('hidden', n === 0);
  }
  function load() {
    return fetch(base + '/drawings-pending').then(function (r) { return r.json(); }).then(function (d) {
      items = (d && d.ok && d.items) || [];
      paintCount();
      if (dlg) paintList();
    }).catch(function () { /* try again on the next event */ });
  }

  function paintList() {
    var list = dlg.querySelector('.jw-review-list');
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!items.length) { list.appendChild(el('p', 'text-sm text-base-content/60', tr('empty', 'Nothing is waiting.'))); return; }
    items.forEach(function (it) {
      var row = el('div', 'jw-review-item');
      var img = el('img');
      img.src = it.url; img.alt = '';
      row.appendChild(img);
      var side = el('div', 'jw-review-side');
      side.appendChild(el('p', 'jw-review-who', it.name || tr('someone', 'Someone')));
      side.appendChild(el('p', 'jw-review-kind', tr('kind_' + it.kind, it.kind)));
      var actions = el('div', 'flex gap-2 mt-2');
      var yes = el('button', 'btn btn-primary btn-xs', tr('approve', 'Approve'));
      var no = el('button', 'btn btn-ghost btn-xs text-error', tr('reject', 'Turn down'));
      [[yes, true], [no, false]].forEach(function (p) {
        p[0].type = 'button';
        p[0].addEventListener('click', function () {
          yes.disabled = no.disabled = true;
          fetch(base + '/drawings/' + it.id + '/review', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
            body: JSON.stringify({ approve: p[1] }),
          }).then(load);
        });
        actions.appendChild(p[0]);
      });
      side.appendChild(actions);
      row.appendChild(side);
      list.appendChild(row);
    });
  }

  openBtn.addEventListener('click', function () {
    if (document.activeElement) document.activeElement.blur(); // closes the avatar menu
    dlg = el('dialog', 'modal');
    var box = el('div', 'modal-box jw-review-box');
    box.appendChild(el('h3', 'jw-draw-title', tr('title', 'Pictures to review')));
    box.appendChild(el('p', 'jw-draw-hint', tr('intro', 'Uploaded pictures are shown to the others only once you approve them. Nothing is checked automatically.')));
    box.appendChild(el('div', 'jw-review-list'));
    var act = el('div', 'modal-action');
    var close = el('button', 'btn btn-ghost btn-sm', tr('close', 'Close'));
    close.type = 'button';
    act.appendChild(close);
    box.appendChild(act);
    dlg.appendChild(box);
    document.body.appendChild(dlg);
    function done() { if (dlg) { dlg.close(); dlg.remove(); dlg = null; } }
    close.addEventListener('click', done);
    dlg.addEventListener('close', function () { if (dlg) { dlg.remove(); dlg = null; } });
    paintList();
    dlg.showModal();
    load();
  });

  socket.on('drawing-pending', function (d) { if (d && d.roomCode === DATA.roomCode) load(); });
  socket.on('drawing-reviewed', function (d) { if (d && d.roomCode === DATA.roomCode) load(); });
  load();
})();
