/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The room's feed: the text chat and the log of game actions in one list, in
 * time order, in a translucent panel floating over the right of the table. The
 * bottom bar (latest action + chat button) opens and closes it. A chat message shows its
 * author, time and text; a game action is one small dim line, and repeats fold
 * into "x3". Everything is written with textContent. The server decides whether
 * a room's chat is saved; this file only shows it. The log lines come from
 * game-table.js through the 'jw-log' DOM event, already localized. Markup is in
 * views/room.ejs, styles in /css/game-table.css.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var socket = window.JW_SOCKET;
  var panel = document.getElementById('room-chat');
  var toggle = document.getElementById('chat-toggle');
  if (!socket || !panel || !toggle) return;

  var roomCode = DATA.roomCode || '';
  var myId = (typeof DATA.currentUserId === 'number') ? DATA.currentUserId : null;
  var isOrganizer = !!DATA.isOrganizer;
  var TXT = (DATA.i18n && DATA.i18n.chat && typeof DATA.i18n.chat === 'object') ? DATA.i18n.chat : {};
  function tx(key, fallback) { return typeof TXT[key] === 'string' ? TXT[key] : fallback; }

  var list = document.getElementById('chat-list');
  var form = document.getElementById('chat-form');
  var input = document.getElementById('chat-input');
  var badge = document.getElementById('chat-unread');
  var empty = document.getElementById('chat-empty');
  var showLog = document.getElementById('chat-show-log');
  var earlier = document.getElementById('chat-earlier');
  var OPEN_KEY = 'jw-chat-open';
  var LOG_KEY = 'jw-chat-log';
  var unread = 0;
  var chats = []; // { id, by, name, body, at }
  var logs = [];  // { id, name, text, at }

  function stored(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function store(key, v) { try { localStorage.setItem(key, v); } catch (e) { /* private mode: not remembered */ } }

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function ms(at) { var t = new Date(at).getTime(); return isNaN(t) ? 0 : t; }
  function timeOf(at) {
    var d = new Date(at);
    return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // --- Panel ----------------------------------------------------------------
  // Closed is a class, not the hidden attribute, so the panel can slide (CSS).
  function isOpen() { return !panel.classList.contains('is-closed'); }
  function paintUnread() {
    badge.hidden = unread === 0;
    badge.textContent = unread > 99 ? '99+' : String(unread);
  }
  function toBottom() { list.scrollTop = list.scrollHeight; }
  function setOpen(open, focus) {
    panel.classList.toggle('is-closed', !open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    store(OPEN_KEY, open ? '1' : '0');
    if (open) {
      unread = 0;
      paintUnread();
      toBottom();
      if (focus) input.focus();
    }
  }
  function paintEmpty() {
    empty.hidden = chats.length > 0 || (showLog.checked && logs.length > 0);
  }

  // --- Lines ----------------------------------------------------------------
  function chatNode(m) {
    var mine = m.by === myId;
    var li = el('li', 'jw-chat-msg' + (mine ? ' is-mine' : ''));
    li.setAttribute('data-id', m.id);
    var head = el('div', 'jw-chat-msg-head');
    head.appendChild(el('span', 'jw-chat-name', m.name || tx('someone', 'Someone')));
    head.appendChild(el('time', 'jw-chat-time', timeOf(m.at)));
    if (mine || isOrganizer) {
      var del = el('button', 'jw-chat-del', '×');
      del.type = 'button';
      del.title = tx('delete', 'Delete message');
      del.setAttribute('aria-label', tx('delete', 'Delete message'));
      del.addEventListener('click', function () { socket.emit('chat-delete', { roomCode: roomCode, id: m.id }); });
      head.appendChild(del);
    }
    li.appendChild(head);
    li.appendChild(el('p', 'jw-chat-body', m.body));
    return li;
  }

  // A game action. The same player doing the same thing again right after does
  // not add a line: the last one counts up ("moved a tile x3") and a click on it
  // opens the latest of them.
  function appendLog(e) {
    var last = list.lastElementChild;
    if (last && last.jwLog && last.jwLog.name === e.name && last.jwLog.text === e.text) {
      last.jwLog.id = e.id;
      last.jwLog.n += 1;
      last.jwLog.count.textContent = ' ×' + last.jwLog.n;
      last.firstChild.title = new Date(e.at).toLocaleString();
      return;
    }
    var li = el('li', 'jw-feed-log');
    var btn = el('button');
    btn.type = 'button';
    btn.title = new Date(e.at).toLocaleString();
    btn.appendChild(el('span', 'jw-feed-who', e.name));
    btn.appendChild(document.createTextNode(' ' + e.text));
    var count = el('span', 'jw-feed-count');
    btn.appendChild(count);
    li.jwLog = { id: e.id, name: e.name, text: e.text, n: 1, count: count };
    btn.addEventListener('click', function () {
      document.dispatchEvent(new CustomEvent('jw-log-open', { detail: { id: li.jwLog.id } }));
    });
    li.appendChild(btn);
    list.appendChild(li);
  }

  // Both histories arrive separately; the list is rebuilt from the two in time
  // order. Live lines are simply added at the end, in the order they arrive.
  function rebuild(keepPlace) {
    var fromBottom = list.scrollHeight - list.scrollTop;
    var all = chats.map(function (m) { return { t: ms(m.at), chat: m }; })
      .concat(logs.map(function (e) { return { t: ms(e.at), log: e }; }));
    all.sort(function (a, b) { return a.t - b.t; });
    while (list.firstChild) list.removeChild(list.firstChild);
    all.forEach(function (x) { if (x.chat) list.appendChild(chatNode(x.chat)); else appendLog(x.log); });
    paintEmpty();
    // Earlier messages were added above: stay on the line the reader was on.
    if (keepPlace) list.scrollTop = list.scrollHeight - fromBottom; else toBottom();
  }
  function addLive(build, mine) {
    // Stay at the bottom only if the reader is already there.
    var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    build();
    paintEmpty();
    if (atBottom || mine) toBottom();
  }

  // --- Chat -----------------------------------------------------------------
  socket.on('chat-history', function (d) {
    if (!d || d.roomCode !== roomCode || !Array.isArray(d.messages)) return;
    // A page of earlier messages goes above the ones already here; anything
    // else is the latest page (at load and after a reconnect).
    chats = d.before ? d.messages.concat(chats) : d.messages;
    if (earlier) earlier.hidden = !d.more;
    rebuild(!!d.before);
  });
  socket.on('chat-message', function (d) {
    if (!d || d.roomCode !== roomCode || !d.message) return;
    var m = d.message;
    chats.push(m);
    addLive(function () { list.appendChild(chatNode(m)); }, m.by === myId);
    if (!isOpen() && m.by !== myId) { unread += 1; paintUnread(); }
  });
  socket.on('chat-deleted', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    chats = chats.filter(function (m) { return m.id !== d.id; });
    Array.prototype.forEach.call(list.querySelectorAll('.jw-chat-msg'), function (li) {
      if (li.getAttribute('data-id') === d.id) list.removeChild(li);
    });
    paintEmpty();
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var body = input.value.trim();
    if (!body) return;
    socket.emit('chat-send', { roomCode: roomCode, body: body });
    input.value = '';
    input.focus();
  });

  if (earlier) {
    earlier.addEventListener('click', function () {
      if (chats.length) socket.emit('chat-history', { roomCode: roomCode, before: chats[0].id });
    });
  }

  // --- Log of game actions (from game-table.js) -----------------------------
  document.addEventListener('jw-log', function (ev) {
    var d = ev.detail || {};
    if (d.reset) { logs = d.entries || []; rebuild(); return; }
    (d.entries || []).forEach(function (e) {
      logs.push(e);
      addLive(function () { appendLog(e); }, false);
    });
  });

  showLog.addEventListener('change', function () {
    list.classList.toggle('is-chat-only', !showLog.checked);
    store(LOG_KEY, showLog.checked ? '1' : '0');
    paintEmpty();
    toBottom();
  });

  // The whole bottom bar opens and closes the panel; the button in it also puts
  // the cursor in the message box.
  (document.getElementById('room-activity-log') || toggle).addEventListener('click', function (e) {
    // The menu and the Journal button at the left of the bar are not the chat's.
    if (e.target.closest && e.target.closest('.jw-bar-tools')) return;
    setOpen(!isOpen(), toggle.contains(e.target));
  });
  document.getElementById('chat-close').addEventListener('click', function () { setOpen(false); toggle.focus(); });
  // A press anywhere outside the panel closes it (the bar toggles it itself;
  // pop-ups opened from it, such as an action's detail or the lightbox, do not count).
  document.addEventListener('pointerdown', function (e) {
    if (!isOpen() || !e.target.closest) return;
    if (e.target.closest('#room-chat, #room-activity-log, dialog, #lightbox, [class*="backdrop"]')) return;
    setOpen(false);
  });

  // Ask for the latest messages at load and after every reconnect (a message
  // sent while this tab was offline would otherwise be missed).
  function requestHistory() { socket.emit('chat-history', { roomCode: roomCode }); }
  socket.on('connect', requestHistory);
  if (socket.connected) requestHistory();

  showLog.checked = stored(LOG_KEY) !== '0';
  list.classList.toggle('is-chat-only', !showLog.checked);
  setOpen(stored(OPEN_KEY) === '1', false);
  paintUnread();
  paintEmpty();
})();
