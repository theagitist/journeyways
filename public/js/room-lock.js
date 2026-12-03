/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Research rooms are playable only while a researcher is in them (server:
 * src/socket/roomLock.js). This file shows players the countdown and the
 * read-only state, makes text fields read-only meanwhile, and warns the last
 * researcher before they leave.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var socket = window.JW_SOCKET;
  if (!socket || !DATA.isResearchRoom) return;
  var L = (DATA.i18n && DATA.i18n.lock) || {};
  var roomCode = DATA.roomCode;
  var me = DATA.currentUserId;

  var banner = document.createElement('div');
  banner.className = 'jw-lock-banner';
  banner.setAttribute('role', 'status');
  banner.hidden = true;
  document.body.appendChild(banner);

  var tick = null;
  var hideTimer = null;
  function show(text) { clearTimeout(hideTimer); banner.textContent = text; banner.hidden = false; }
  function stopTick() { if (tick) { clearInterval(tick); tick = null; } }

  // Text fields become read-only (players can still read and scroll them).
  function setReadOnly(on) {
    document.body.classList.toggle('room-readonly', on);
    Array.prototype.forEach.call(document.querySelectorAll('textarea, input[type="text"], input:not([type])'), function (el) {
      if (on && !el.readOnly) { el.readOnly = true; el.dataset.lockRo = '1'; }
      if (!on && el.dataset.lockRo) { el.readOnly = false; delete el.dataset.lockRo; }
    });
  }

  function locked() { stopTick(); setReadOnly(true); show(L.read_only); }

  function countdown(until) {
    stopTick();
    setReadOnly(false);
    function paint() {
      var s = Math.max(0, Math.round((until - Date.now()) / 1000));
      show(String(L.pending || '').replace('{s}', s));
    }
    paint();
    tick = setInterval(paint, 1000);
  }

  function writable() {
    var was = !banner.hidden;
    stopTick();
    setReadOnly(false);
    if (!was) return;
    show(L.back);
    hideTimer = setTimeout(function () { banner.hidden = true; }, 4000);
  }

  function mine(data) { return data && data.roomCode === roomCode; }
  socket.on('room-lock-state', function (d) {
    if (!mine(d)) return;
    if (d.readOnly) locked();
    else if (d.until) countdown(d.until);
  });
  socket.on('room-lock-pending', function (d) { if (mine(d)) countdown(d.until); });
  socket.on('room-locked', function (d) { if (mine(d)) locked(); });
  socket.on('room-writable', function (d) { if (mine(d)) writable(); });

  // The last researcher is warned before leaving: leaving starts the countdown.
  function lastResearcher() {
    var roster = window.JW_ROSTER;
    if (!roster) return false;
    var self = roster.get(me);
    if (!self || !self.isResearcher) return false;
    var n = 0;
    roster.forEach(function (m) { if (m.isResearcher) n += 1; });
    return n === 1;
  }

  var dlg = document.getElementById('researcher-leave-modal');
  var leaving = false;
  var target = null;

  document.addEventListener('click', function (e) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#') return;
    if (!dlg || leaving || !lastResearcher()) return;
    e.preventDefault();
    e.stopPropagation();
    target = a.href;
    dlg.showModal();
  }, true);

  if (dlg) {
    document.getElementById('researcher-leave-stay').addEventListener('click', function () { dlg.close(); });
    document.getElementById('researcher-leave-go').addEventListener('click', function () {
      leaving = true;
      var go = function () { window.location.href = target; };
      var fallback = setTimeout(go, 1500);
      socket.emit('researcher-leaving', { roomCode: roomCode }, function () { clearTimeout(fallback); go(); });
    });
  }

  // Closing the tab or reloading: the browser's own prompt. Without the
  // confirmation above, the server treats it as a lost connection (a short
  // grace for a reload, then the countdown).
  window.addEventListener('beforeunload', function (e) {
    if (leaving || !lastResearcher()) return;
    e.preventDefault();
    e.returnValue = '';
  });
})();
