/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Dashboard live-presence client. Hydrates the per-room "online" badge from
 * window.DASHBOARD_DATA.initialPresence (snapshot rendered by the controller),
 * then subscribes to live updates over socket.io via `watch-rooms`.
 *
 * The server is the source of truth for presence (see src/socket/roomHandler.js,
 * `emitPresenceUpdate`). The dashboard receives one `presence-update` per
 * roomCode after any change, with the full members list.
 */
(function () {
  var DATA = window.DASHBOARD_DATA || {};
  var roomCodes = Array.isArray(DATA.roomCodes) ? DATA.roomCodes : [];
  var currentUserId = (typeof DATA.currentUserId === 'number') ? DATA.currentUserId : null;
  var I18N = DATA.i18n || {};
  var initialPresence = DATA.initialPresence || {};

  // Shared HTML escaper from the one component module (loaded before this
  // script on the dashboard). Falls back to a local copy if it is ever absent.
  var escapeHtml = (window.JWComponents && window.JWComponents.escapeHtml) || function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  };

  function cssEscape(s) {
    if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function findSlot(roomCode) {
    var item = document.querySelector('[data-room-code="' + cssEscape(roomCode) + '"]');
    return item ? item.querySelector('.online-badge-slot') : null;
  }

  // The card's always-visible "{count} active" line. Updated from the same
  // presence count as the badge so the two never disagree.
  function updateActiveCount(roomCode, count) {
    var item = document.querySelector('[data-room-code="' + cssEscape(roomCode) + '"]');
    var slot = item ? item.querySelector('.active-count-slot') : null;
    if (!slot) return;
    var total = slot.getAttribute('data-total') || '0';
    var template = I18N.active || '{count}/{total} active';
    slot.textContent = template.replace('{count}', count || 0).replace('{total}', total);
  }

  function renderBadge(slot, count, members) {
    if (!slot) return;
    if (!count || count <= 0) {
      slot.innerHTML = '';
      return;
    }
    var label = I18N.online || 'online';
    var youLabel = I18N.you || 'you';
    var safeMembers = Array.isArray(members) ? members : [];
    var items = safeMembers.map(function (m) {
      var isYou = currentUserId && m.userId === currentUserId;
      return '<li class="px-2 py-1 text-[#ffffff]/90 flex items-center gap-1">' +
        '<span>' + escapeHtml(m.username) + '</span>' +
        (isYou ? '<span class="text-[#ffffff]/50">(' + escapeHtml(youLabel) + ')</span>' : '') +
        '</li>';
    }).join('');

    // Pulse dot communicates liveness; the chip uses the same #10b981 the
    // page already established for "online" so the badge reads as the same
    // element even after redraw.
    slot.innerHTML =
      '<span class="dropdown dropdown-end">' +
        '<span tabindex="0" role="button" class="cursor-pointer inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 bg-[#10b981]/10 border border-[#10b981]/30 text-[#10b981] text-[11px] font-sans uppercase tracking-wider hover:bg-[#10b981]/20 hover:border-[#10b981]/50 transition-colors">' +
          '<span class="relative inline-flex w-1.5 h-1.5">' +
            '<span class="absolute inline-flex w-full h-full rounded-full bg-[#10b981] opacity-75 animate-ping"></span>' +
            '<span class="relative inline-flex w-1.5 h-1.5 rounded-full bg-[#10b981]"></span>' +
          '</span>' +
          '<span>' + count + ' ' + escapeHtml(label) + '</span>' +
        '</span>' +
        '<ul tabindex="0" class="dropdown-content menu rounded-lg bg-base-200 border border-base-content/10 shadow-lg z-30 mt-1 min-w-[10rem] p-2 text-sm">' +
          items +
        '</ul>' +
      '</span>';
  }

  // Hydrate before the socket connects so the SSR snapshot is replayed
  // identically. Without this the badge would briefly disappear between
  // page load and the first `presence-update` from the server.
  Object.keys(initialPresence).forEach(function (code) {
    var snap = initialPresence[code] || {};
    renderBadge(findSlot(code), snap.count || 0, snap.members || []);
    updateActiveCount(code, snap.count || 0);
  });

  if (roomCodes.length === 0) return;
  if (typeof io !== 'function') return;

  var socket = io();
  socket.on('connect', function () {
    socket.emit('watch-rooms', { roomCodes: roomCodes });
  });
  socket.on('presence-update', function (data) {
    if (!data || typeof data.roomCode !== 'string') return;
    renderBadge(findSlot(data.roomCode), data.count || 0, data.members || []);
    updateActiveCount(data.roomCode, data.count || 0);
  });
})();
