/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room page client. Socket.io join, sketchpad, origins autosave, PDF export.
 * Data + i18n are provided by the inline bootstrap in room.ejs as
 * window.ROOM_DATA. This file is pure JS (no EJS) so it can be served by
 * express.static with a long Cache-Control and a CSP nonce on the <script>.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var I18N = DATA.i18n || {};
  var roomCode = DATA.roomCode || '';
  var charData = DATA.charData || null;

  function csrfHeader() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return (meta && meta.content) || '';
  }

  // Device advisory: the game is played on a computer for now (mouse or
  // trackpad; dragging pieces and the hover zoom need one). Shown once per
  // session on a narrow screen (phones) or on a device with no fine pointer at
  // all (a touch-only tablet or phone). A tablet with a trackpad or mouse
  // attached has a fine pointer and is not warned.
  (function maybeShowPhoneWarning() {
    if (typeof window.matchMedia !== 'function') return;
    var narrow = window.matchMedia('(max-width: 767px)').matches;
    var touchOnly = !window.matchMedia('(any-pointer: fine)').matches;
    if (!narrow && !touchOnly) return;
    try {
      if (sessionStorage.getItem('jw_phone_dismissed') === '1') return;
    } catch (_) { /* sessionStorage may be blocked; show anyway */ }
    var dlg = document.getElementById('phone-warning-modal');
    if (!dlg || typeof dlg.showModal !== 'function') return;
    dlg.showModal();
    var btn = document.getElementById('phone-warning-continue');
    if (btn) {
      btn.addEventListener('click', function () {
        try { sessionStorage.setItem('jw_phone_dismissed', '1'); } catch (_) {}
        dlg.close();
      });
    }
  })();

  var socket = io();
  // Share the one socket with the game-table module (loaded after this file)
  // so the shared table reuses the same connection and room join.
  window.JW_SOCKET = socket;
  // Join on every connect, not once: after the server restarts, the socket
  // reconnects as a new one that is in no room, and would miss every update.
  socket.on('connect', function () { socket.emit('join-room', { roomCode: roomCode }); });

  var btnStart = document.getElementById('btn-start-journey');
  if (btnStart) {
    btnStart.addEventListener('click', function () {
      btnStart.disabled = true;
      socket.emit('start-game', { roomCode: roomCode });
    });
  }

  socket.on('game-started', function (data) {
    if (data.roomCode !== roomCode) return;
    var overlay = document.getElementById('lobby-overlay');
    var canvas = document.getElementById('canvas-container');
    var main = document.querySelector('main');
    if (overlay) overlay.style.display = 'none';
    if (canvas) canvas.style.display = 'block';
    if (main) main.classList.remove('phase-lobby'), main.classList.add('phase-journey');
  });

  // Lobby presence roster. The server is the source of truth: presence-list
  // (snapshot on join), presence-join, presence-leave. We keep a local Map so
  // multi-tab joins (same userId) coalesce to one chip.
  var rosterMembers = new Map();
  window.JW_ROSTER = rosterMembers; // read by room-lock.js (is this the last researcher here?)
  var currentUserId = (typeof DATA.currentUserId === 'number') ? DATA.currentUserId : null;
  // Whether this viewer may grant/revoke the researcher tag (a researcher of
  // this research room or a global admin). Set from the presence-list payload.
  var viewerCanTag = false;

  // Builds the role tag chips for a member: creator, then researcher, then
  // admin. Labels come from I18N so they localize. Returns an array of <span>.
  function buildTagChips(m) {
    var chips = [];
    function chip(text, gold) {
      var span = document.createElement('span');
      span.className = 'inline-flex items-center rounded-full border text-[10px] uppercase tracking-[0.15em] px-2 py-0.5 leading-none ' +
        (gold ? 'border-archival-gold/50 text-archival-gold' : 'border-base-content/30 text-base-content/70');
      span.textContent = text;
      return span;
    }
    if (m && m.isCreator) chips.push(chip(I18N.tag_creator || 'Creator', true));
    if (m && m.isResearcher) chips.push(chip(I18N.tag_researcher || 'Researcher', true));
    if (m && m.isAdmin) chips.push(chip(I18N.tag_admin || 'Admin', false));
    return chips;
  }

  // Sends a grant or revoke, then flips the local flag and re-renders.
  function postTagChange(member, makeResearcher) {
    var verb = makeResearcher ? 'grant' : 'revoke';
    fetch('/research/' + encodeURIComponent(roomCode) + '/' + verb + '/' + encodeURIComponent(member.userId), {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfHeader() }
    }).then(function (r) {
      if (r.ok || r.status === 200 || r.status === 302) {
        member.isResearcher = makeResearcher;
        rosterMembers.set(member.userId, member);
        renderRoster();
      }
    }).catch(function () { /* leave UI unchanged on failure */ });
  }

  // Builds the grant/revoke button for a member row (presence dropdown only),
  // or null when no control applies (no permission, self, or the creator).
  function buildTagButton(m) {
    if (!viewerCanTag) return null;
    if (currentUserId && m.userId === currentUserId) return null;
    if (m.isCreator) return null; // the creator can never be untagged
    var makeResearcher = !m.isResearcher;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-xs text-[10px] ml-auto ' + (makeResearcher ? 'text-archival-gold' : 'text-base-content/60');
    btn.textContent = makeResearcher ? (I18N.tag_grant || 'Make researcher') : (I18N.tag_revoke || 'Remove researcher tag');
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      postTagChange(m, makeResearcher);
    });
    return btn;
  }
  var rosterEl = document.getElementById('lobby-roster');
  var rosterListEl = document.getElementById('lobby-roster-list');
  var rosterCountEl = document.getElementById('lobby-roster-count');
  var presenceBarEl = document.getElementById('presence-bar');
  var presenceCountEl = document.getElementById('presence-count');
  var presenceListEl = document.getElementById('presence-list');

  function formatCount(n) {
    var template = (n === 1)
      ? (I18N.travellers_waiting_one || '1 traveller waiting')
      : (I18N.travellers_waiting_other || '{count} travellers waiting');
    return template.replace('{count}', String(n));
  }

  function renderLobbyRoster() {
    if (!rosterEl || !rosterListEl) return;
    if (rosterMembers.size === 0) {
      rosterEl.classList.add('hidden');
      return;
    }
    rosterEl.classList.remove('hidden');
    if (rosterCountEl) rosterCountEl.textContent = formatCount(rosterMembers.size);
    var html = '';
    rosterMembers.forEach(function () {
      // Avatar URL is escaped via encodeURI; username and "(you)" tag are set
      // via textContent below to avoid XSS.
      html += '<li class="flex items-center gap-2 bg-base-200/70 border border-archival-gold/20 rounded-full pl-1.5 pr-3 py-1 shadow-sm" data-pfp-wrap>' +
        '<img data-pfp alt="" class="w-7 h-7 rounded-full object-cover bg-base-100 ring-1 ring-archival-gold/30" />' +
        '<span class="text-xs text-base-content/90 font-sans" data-username></span>' +
        '<span class="text-[10px] text-archival-gold/70 font-sans" data-you></span>' +
        '<span class="flex items-center gap-1" data-tags></span>' +
        '</li>';
    });
    rosterListEl.innerHTML = html;
    var lis = rosterListEl.querySelectorAll('li');
    var idx = 0;
    rosterMembers.forEach(function (m) {
      var li = lis[idx++];
      if (!li) return;
      var img = li.querySelector('[data-pfp]');
      if (img) img.src = m.avatarUrl || '';
      var nameSpan = li.querySelector('[data-username]');
      if (nameSpan) nameSpan.textContent = m.username || '';
      var youSpan = li.querySelector('[data-you]');
      if (youSpan && currentUserId && m.userId === currentUserId) {
        youSpan.textContent = '(' + (I18N.you || 'you') + ')';
      }
      var tagsSpan = li.querySelector('[data-tags]');
      if (tagsSpan) {
        buildTagChips(m).forEach(function (c) { tagsSpan.appendChild(c); });
      }
    });
  }

  // A picture that fails to load is hidden (a listener, since the page's
  // security policy does not run inline onerror attributes).
  function hideBrokenImages(root) {
    Array.prototype.forEach.call(root.querySelectorAll('img'), function (img) {
      img.addEventListener('error', function () { img.style.display = 'none'; });
    });
  }

  function renderPresenceBar() {
    if (!presenceBarEl) return;
    if (rosterMembers.size === 0) {
      presenceBarEl.classList.add('hidden');
      return;
    }
    presenceBarEl.classList.remove('hidden');

    var members = Array.from(rosterMembers.values());

    if (presenceCountEl) presenceCountEl.textContent = String(members.length);

    // Dropdown list: full names with "(you)" tag for current user.
    if (presenceListEl) {
      var listHtml = '';
      members.forEach(function () {
        listHtml += '<li class="px-2 py-1 flex items-center gap-2">' +
          '<img data-pfp alt="" class="w-5 h-5 rounded-full object-cover bg-base-100" />' +
          '<span class="text-xs text-base-content/90" data-name></span>' +
          '<span class="text-xs text-base-content/50" data-you></span>' +
          '<span class="flex items-center gap-1" data-tags></span>' +
          '<span class="flex items-center ml-auto" data-actions></span>' +
          '</li>';
      });
      presenceListEl.innerHTML = listHtml;
      hideBrokenImages(presenceListEl);
      var lis = presenceListEl.querySelectorAll('li');
      members.forEach(function (m, idx) {
        var li = lis[idx];
        if (!li) return;
        var img = li.querySelector('[data-pfp]');
        if (img) img.src = m.avatarUrl || '';
        var nameSpan = li.querySelector('[data-name]');
        if (nameSpan) nameSpan.textContent = m.username || '';
        var youSpan = li.querySelector('[data-you]');
        if (youSpan && currentUserId && m.userId === currentUserId) {
          youSpan.textContent = '(' + (I18N.you || 'you') + ')';
        }
        var tagsSpan = li.querySelector('[data-tags]');
        if (tagsSpan) {
          buildTagChips(m).forEach(function (c) { tagsSpan.appendChild(c); });
        }
        var actionsSpan = li.querySelector('[data-actions]');
        if (actionsSpan) {
          var btn = buildTagButton(m);
          if (btn) actionsSpan.appendChild(btn);
        }
      });
    }
  }

  function renderRoster() {
    renderLobbyRoster();
    renderPresenceBar();
  }

  socket.on('presence-list', function (data) {
    if (!data || data.roomCode !== roomCode) return;
    if (data.viewerCan) viewerCanTag = !!data.viewerCan.tag;
    rosterMembers.clear();
    (data.members || []).forEach(function (m) {
      rosterMembers.set(m.userId, m);
    });
    renderRoster();
  });

  socket.on('presence-join', function (data) {
    if (!data || data.roomCode !== roomCode || !data.member) return;
    rosterMembers.set(data.member.userId, data.member);
    renderRoster();
  });

  socket.on('presence-leave', function (data) {
    if (!data || data.roomCode !== roomCode) return;
    rosterMembers.delete(data.userId);
    renderRoster();
  });

  // A researcher tag was granted or revoked for a member of this room. Patch
  // the roster so chips update live, no reconnect needed. If it's about the
  // current viewer, recompute whether they may manage tags.
  socket.on('presence-role-changed', function (data) {
    if (!data || data.roomCode !== roomCode) return;
    var m = rosterMembers.get(data.userId);
    if (m) {
      m.isResearcher = !!data.isResearcher;
      rosterMembers.set(data.userId, m);
    }
    if (currentUserId && data.userId === currentUserId) {
      var self = rosterMembers.get(currentUserId);
      viewerCanTag = !!data.isResearcher || (self && !!self.isAdmin);
    }
    renderRoster();
  });

  var sketchpadCanvas = null;
  var sketchpadBackground = '#f4f1ea';
  var currentBrushColor = '#A69076';
  var isEraserMode = false;
  var sketchpadHistory = [];

  function debounce(fn, ms) {
    var timeout;
    return function () {
      var args = arguments;
      var ctx = this;
      clearTimeout(timeout);
      timeout = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }

  var autosaveStatusEl = document.getElementById('autosave-status');

  function setAutosaveState(cls, text) {
    if (!autosaveStatusEl) return;
    autosaveStatusEl.className = 'text-xs font-sans ' + (cls || 'autosave-neutral');
    autosaveStatusEl.textContent = text || '';
    autosaveStatusEl.style.opacity = '1';
  }

  function showSavingIndicator() {
    if (window.saveTimeout) {
      clearTimeout(window.saveTimeout);
      window.saveTimeout = null;
    }
    setAutosaveState('autosave-saving', I18N.journal_saving || 'Saving…');
  }

  function onSaveSuccess() {
    if (!autosaveStatusEl) return;
    autosaveStatusEl.innerText = I18N.journal_saved || 'Saved';
    autosaveStatusEl.className = 'text-xs font-sans text-success';
    autosaveStatusEl.style.opacity = '1';

    if (window.saveTimeout) clearTimeout(window.saveTimeout);
    window.saveTimeout = setTimeout(function () {
      autosaveStatusEl.style.opacity = '0';
    }, 1000);
  }

  function onSaveError() {
    if (window.saveTimeout) {
      clearTimeout(window.saveTimeout);
      window.saveTimeout = null;
    }
    setAutosaveState('autosave-error', I18N.journal_save_failed || 'Save failed');
  }

  function gatherOriginsPayload(includeSketch) {
    var form = document.getElementById('character-origins-form');
    if (!form) return {};
    var fd = new FormData(form);
    var body = {};
    fd.forEach(function (v, k) { body[k] = v; });
    if (includeSketch && sketchpadCanvas) {
      body.sketch = sketchpadCanvas.toJSON();
      // The sketch (drawn, uploaded, or both) doubles as the player's piece on
      // the table: send a small picture of it (about 128px). An empty sketch
      // sends '' (no piece; the table then shows the profile picture).
      body.piece = sketchpadCanvas.getObjects().length
        ? sketchpadCanvas.toDataURL({ format: 'jpeg', quality: 0.85, multiplier: 128 / (sketchpadCanvas.getWidth() || 300) })
        : '';
    }
    return body;
  }

  function autosaveOrigins(payload) {
    if (!payload || Object.keys(payload).length === 0) return;
    fetch('/play/' + roomCode + '/journal', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfHeader() },
      body: JSON.stringify(payload)
    })
      .then(function (r) {
        return r.json().then(function (data) {
          return { ok: data && data.ok, status: r.status };
        }).catch(function () {
          return { ok: false, status: r.status };
        });
      })
      .then(function (result) {
        if (result.ok) onSaveSuccess();
        else onSaveError();
      })
      .catch(function () { onSaveError(); });
  }

  var debouncedTextAutosave = debounce(function () {
    var body = gatherOriginsPayload(true);
    autosaveOrigins(body);
  }, 1000);

  function applyBrushSettings() {
    if (!sketchpadCanvas) return;
    sketchpadCanvas.freeDrawingBrush.color = isEraserMode ? sketchpadBackground : currentBrushColor;
    sketchpadCanvas.freeDrawingBrush.width = isEraserMode ? 16 : parseInt(document.getElementById('sketchpad-brush-size').value, 10) || 2;
  }

  function sketchpadCalcOffset() {
    if (sketchpadCanvas) sketchpadCanvas.calcOffset();
  }

  function initSketchpad() {
    var el = document.getElementById('sketchpad-canvas');
    if (!el || typeof fabric === 'undefined') return;
    sketchpadCanvas = new fabric.Canvas('sketchpad-canvas', {
      width: 300,
      height: 300,
      backgroundColor: '#f4f1ea',
      stopContextMenu: true,
      selection: false,
      isDrawingMode: true
    });
    var container = sketchpadCanvas.getElement().parentElement;
    if (container) {
      container.style.padding = '0';
      container.style.margin = '0';
    }
    applyBrushSettings();
    sketchpadCalcOffset();

    var penBtn = document.getElementById('sketchpad-pen');
    var eraserBtn = document.getElementById('sketchpad-eraser');
    if (penBtn) {
      penBtn.addEventListener('click', function () {
        sketchpadCanvas.isDrawingMode = true;
        isEraserMode = false;
        sketchpadCanvas.freeDrawingBrush.color = currentBrushColor;
        sketchpadCanvas.freeDrawingBrush.width = parseInt(document.getElementById('sketchpad-brush-size').value, 10) || 2;
        penBtn.classList.add('btn-primary');
        eraserBtn.classList.remove('btn-primary');
      });
    }
    if (eraserBtn) {
      eraserBtn.addEventListener('click', function () {
        sketchpadCanvas.isDrawingMode = true;
        isEraserMode = true;
        sketchpadCanvas.freeDrawingBrush.color = sketchpadBackground;
        sketchpadCanvas.freeDrawingBrush.width = 16;
        eraserBtn.classList.add('btn-primary');
        penBtn.classList.remove('btn-primary');
      });
    }
    penBtn.classList.add('btn-primary');

    var colorSwatches = document.querySelectorAll('.sketchpad-swatch');
    colorSwatches.forEach(function (sw) {
      sw.addEventListener('click', function () {
        var c = sw.getAttribute('data-color');
        currentBrushColor = c;
        if (!isEraserMode) {
          sketchpadCanvas.freeDrawingBrush.color = c;
        }
        colorSwatches.forEach(function (s) { s.classList.remove('sketchpad-active'); });
        sw.classList.add('sketchpad-active');
      });
    });

    var brushSlider = document.getElementById('sketchpad-brush-size');
    if (brushSlider) {
      brushSlider.addEventListener('input', function () {
        if (!isEraserMode) {
          sketchpadCanvas.freeDrawingBrush.width = parseInt(brushSlider.value, 10) || 2;
        }
      });
    }

    var sketchAutosave = debounce(function () {
      autosaveOrigins(gatherOriginsPayload(true));
    }, 1000);

    var undoBtn = document.getElementById('sketchpad-undo');
    function updateUndoButton() {
      if (undoBtn) undoBtn.disabled = sketchpadHistory.length <= 1;
    }
    if (undoBtn) {
      undoBtn.addEventListener('click', function () {
        if (sketchpadHistory.length <= 1) return;
        sketchpadHistory.pop();
        var prev = sketchpadHistory[sketchpadHistory.length - 1];
        sketchpadCanvas.loadFromJSON(prev, function () {
          sketchpadCanvas.isDrawingMode = true;
          sketchpadCanvas.renderAll();
          applyBrushSettings();
          updateUndoButton();
          sketchpadCalcOffset();
          sketchAutosave();
        });
      });
    }

    var HISTORY_MAX = 20;
    function pushHistory() {
      var state = sketchpadCanvas.toJSON();
      if (sketchpadHistory.length >= HISTORY_MAX) {
        sketchpadHistory.shift();
      }
      sketchpadHistory.push(state);
      updateUndoButton();
      sketchAutosave();
    }
    sketchpadCanvas.on('path:created', pushHistory);

    // Upload a picture instead of (or under) a drawing. It is redrawn here as a
    // square the size of the pad, which also drops the file's metadata
    // (location, device). A new upload replaces the previous one; strokes stay.
    var uploadBtn = document.getElementById('sketchpad-upload');
    var uploadInput = document.getElementById('sketchpad-upload-input');
    if (uploadBtn && uploadInput) {
      uploadBtn.addEventListener('click', function () { uploadInput.click(); });
      uploadInput.addEventListener('change', function () {
        var file = uploadInput.files && uploadInput.files[0];
        uploadInput.value = '';
        if (!file) return;
        var reader = new FileReader(); // data: URL (the page's CSP has no blob:)
        reader.onload = function () {
          var img = new Image();
          img.onload = function () {
            var size = sketchpadCanvas.getWidth() || 300;
            var side = Math.min(img.width, img.height);
            var c = document.createElement('canvas');
            c.width = c.height = size;
            var ctx = c.getContext('2d');
            ctx.fillStyle = sketchpadBackground; // behind a transparent picture
            ctx.fillRect(0, 0, size, size);
            ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
            fabric.Image.fromURL(c.toDataURL('image/jpeg', 0.8), function (pic) {
              sketchpadCanvas.getObjects('image').forEach(function (o) { sketchpadCanvas.remove(o); });
              pic.set({ left: 0, top: 0 });
              sketchpadCanvas.add(pic);
              sketchpadCanvas.sendToBack(pic);
              sketchpadCanvas.renderAll();
              pushHistory();
            });
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
    }
    sketchpadCanvas.on('object:modified', sketchAutosave);

    var savedSketch = (charData && charData.sketch) ? charData.sketch : null;
    function onSketchLoaded() {
      sketchpadCanvas.isDrawingMode = true;
      sketchpadCanvas.renderAll();
      applyBrushSettings();
      sketchpadHistory = [sketchpadCanvas.toJSON()];
      updateUndoButton();
      sketchpadCalcOffset();
      // Refresh the journal-log preview now that the saved sketch has finished
      // loading. Important when the page renders directly on the journal view.
      // Direct call (not via window): updateJournalSketch is a hoisted function
      // declaration in this IIFE, and fabric's loadFromJSON callback can fire
      // synchronously for brush-only sketches, before any later assignment runs.
      updateJournalSketch();
    }
    if (savedSketch && typeof savedSketch === 'object') {
      sketchpadCanvas.loadFromJSON(savedSketch, onSketchLoaded);
    } else if (typeof savedSketch === 'string' && savedSketch) {
      try {
        sketchpadCanvas.loadFromJSON(JSON.parse(savedSketch), onSketchLoaded);
      } catch (_) {
        sketchpadHistory = [sketchpadCanvas.toJSON()];
        updateUndoButton();
      }
    } else {
      sketchpadHistory = [sketchpadCanvas.toJSON()];
      updateUndoButton();
    }

    var clearModal = document.getElementById('sketchpad-clear-modal');
    var clearBtn = document.getElementById('sketchpad-clear');
    var clearConfirm = document.getElementById('sketchpad-clear-confirm');
    var clearCancel = document.getElementById('sketchpad-clear-cancel');
    if (clearBtn && clearModal) {
      clearBtn.addEventListener('click', function () { clearModal.showModal(); });
    }
    if (clearCancel) clearCancel.addEventListener('click', function () { clearModal.close(); });
    if (document.getElementById('sketchpad-clear-backdrop')) {
      document.getElementById('sketchpad-clear-backdrop').addEventListener('click', function () { clearModal.close(); });
    }
    if (clearConfirm && clearModal) {
      clearConfirm.addEventListener('click', function () {
        sketchpadCanvas.clear();
        sketchpadCanvas.setBackgroundColor(sketchpadBackground, function () {
          sketchpadCanvas.renderAll();
          sketchpadHistory = [sketchpadCanvas.toJSON()];
          updateUndoButton();
          applyBrushSettings();
          sketchpadCalcOffset();
          clearModal.close();
        });
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSketchpad);
  } else {
    initSketchpad();
  }

  window.addEventListener('resize', sketchpadCalcOffset);
  var drawerToggle = document.getElementById('room-drawer');
  if (drawerToggle) {
    drawerToggle.addEventListener('change', function () {
      setTimeout(function () {
        sketchpadCalcOffset();
        if (sketchpadCanvas) sketchpadCanvas.renderAll();
      }, 100);
    });
  }

  var SIDEBAR_DEFAULT = 350;                // "restore" width
  var SIDEBAR_WIDE = 'max(350px, 40vw)';    // maximized; also the starting width (room.ejs)
  var SIDEBAR_MIN = 300;
  var journalSidebar = document.getElementById('journal-sidebar');
  var resizeHandle = document.getElementById('journal-resize-handle');
  var sidebarHide = document.getElementById('sidebar-hide');
  var toggleExpand = document.getElementById('toggle-expand');
  var toggleExpandIcon = document.getElementById('toggle-expand-icon');
  var journalToggle = document.getElementById('journal-toggle');
  var drawerWrapper = document.querySelector('.room-drawer');
  var JOURNAL_KEY = 'jw-journal-open';
  // Wide screens: the floating panel, closed by .journal-drawer-hidden (CSS in
  // game-table.css). Narrow screens: the drawer, opened by its checkbox.
  var wideScreen = window.matchMedia('(min-width: 1024px)');
  function journalIsOpen() {
    if (!drawerWrapper) return false;
    return wideScreen.matches ? !drawerWrapper.classList.contains('journal-drawer-hidden') : !!(drawerToggle && drawerToggle.checked);
  }
  function paintJournalToggle() {
    if (journalToggle) journalToggle.setAttribute('aria-expanded', journalIsOpen() ? 'true' : 'false');
  }
  function setJournalOpen(open) {
    if (!drawerWrapper) return;
    drawerWrapper.classList.toggle('journal-drawer-hidden', !open);
    if (drawerToggle) drawerToggle.checked = open;
    paintJournalToggle();
    if (open) setTimeout(function () { sidebarResizeComplete(); focusNewEntry(); }, 320); // once the panel is up
  }
  // Showing the journal puts the cursor in the new entry box (when the journal
  // page, not the character sheet, is showing), scrolled into view.
  function focusNewEntry() {
    var box = document.getElementById('journal-entry-text');
    if (box && box.offsetParent && journalIsOpen()) box.focus();
  }

  function getDrawerSide() {
    return journalSidebar ? journalSidebar.closest('.drawer-side') : null;
  }

  function updateToggleExpandState() {
    if (!toggleExpand || !toggleExpandIcon || !journalSidebar) return;
    var ds = getDrawerSide();
    var isExpanded = !!(ds && ds.classList.contains('journal-cover'));
    var restoreLabel = I18N.sidebar_restore || 'Restore sidebar';
    var maximizeLabel = I18N.sidebar_maximize || 'Maximize sidebar';
    toggleExpand.setAttribute('aria-label', isExpanded ? restoreLabel : maximizeLabel);
    toggleExpand.setAttribute('title', isExpanded ? restoreLabel : maximizeLabel);
    toggleExpandIcon.innerHTML = isExpanded
      ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2"/>'
      : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l5-5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"/>';
  }

  function sidebarResizeComplete() {
    sketchpadCalcOffset();
    if (sketchpadCanvas) sketchpadCanvas.renderAll();
    updateToggleExpandState();
  }

  // The Journal button in the bottom bar raises and lowers the panel; the
  // panel's own close button lowers it. The choice is remembered (as the chat's
  // is) and wins over the closed start of a game already under way; the lobby
  // always starts with the journal open.
  function userSetsJournal(open) {
    setJournalOpen(open);
    try { localStorage.setItem(JOURNAL_KEY, open ? '1' : '0'); } catch (e) { /* private mode: not remembered */ }
  }
  if (journalToggle) journalToggle.addEventListener('click', function () { userSetsJournal(!journalIsOpen()); });
  if (sidebarHide) sidebarHide.addEventListener('click', function () { userSetsJournal(false); if (journalToggle) journalToggle.focus(); });
  if (drawerToggle) drawerToggle.addEventListener('change', paintJournalToggle); // narrow screens: a tap outside the drawer closes it
  // Wide screens: a press anywhere outside the panel closes it too (the Journal
  // button toggles it itself; dialogs and the lightbox do not count).
  document.addEventListener('pointerdown', function (e) {
    if (!wideScreen.matches || !journalIsOpen() || !e.target.closest) return;
    if (e.target.closest('#journal-sidebar, #journal-resize-handle, #journal-toggle, dialog, #lightbox, [class*="backdrop"]')) return;
    userSetsJournal(false);
  });
  if (drawerWrapper && drawerWrapper.classList.contains('journal-drawer-hidden')) {
    var rememberedJournal = null;
    try { rememberedJournal = localStorage.getItem(JOURNAL_KEY); } catch (e) { /* not remembered */ }
    if (rememberedJournal === '1') setJournalOpen(true);
  } else {
    setTimeout(focusNewEntry, 320); // the page loaded with the journal showing
  }
  paintJournalToggle();

  if (toggleExpand && journalSidebar) {
    toggleExpand.addEventListener('click', function () {
      var ds = getDrawerSide();
      if (!ds) return;
      var isExpanded = ds.classList.contains('journal-cover');
      if (isExpanded) {
        // Back to the default width.
        ds.classList.remove('journal-cover');
        journalSidebar.style.width = SIDEBAR_DEFAULT + 'px';
      } else {
        // Widen the panel. It floats over the table either way, so the
        // table does not resize.
        ds.classList.add('journal-cover');
        journalSidebar.style.width = SIDEBAR_WIDE;
      }
      setTimeout(function () {
        // The sketchpad follows the panel's width.
        sketchpadCalcOffset();
        if (sketchpadCanvas) sketchpadCanvas.renderAll();
        updateToggleExpandState();
      }, 320);
    });
    updateToggleExpandState();
  }

  if (resizeHandle && journalSidebar) {
    var resizing = false;
    resizeHandle.addEventListener('mousedown', function (e) {
      e.preventDefault();
      resizing = true;
      journalSidebar.classList.add('sidebar-resizing');
    });
    document.addEventListener('mousemove', function (e) {
      if (!resizing) return;
      var maxW = Math.floor(window.innerWidth * 0.4);
      var newW = e.clientX - journalSidebar.getBoundingClientRect().left; // the handle is on the panel's right edge
      newW = Math.max(SIDEBAR_MIN, Math.min(maxW, newW));
      journalSidebar.style.width = newW + 'px';
      sketchpadCalcOffset();
      if (sketchpadCanvas) sketchpadCanvas.renderAll();
    });
    document.addEventListener('mouseup', function () {
      if (resizing) {
        resizing = false;
        journalSidebar.classList.remove('sidebar-resizing');
        sidebarResizeComplete();
      }
    });
  }

  // Tell the room this player is writing in their journal (presence only, never
  // the content). Throttled; the table's activity bar shows "is writing in their
  // journal" to others. The durable, content-free log row is written server-side
  // on autosave.
  var lastWritingAct = 0;
  function emitWritingActivity() {
    var now = Date.now();
    if (now - lastWritingAct < 2000) return;
    lastWritingAct = now;
    socket.emit('room-activity', { roomCode: roomCode, verb: 'writing' });
  }

  var originsPage = document.getElementById('origins-page');
  if (originsPage) {
    originsPage.addEventListener('input', function (e) {
      if (e.target.classList.contains('origins-input')) {
        showSavingIndicator();
        debouncedTextAutosave();
        emitWritingActivity();
        if (e.target.id === 'origins-my-name') {
          var alertEl = document.getElementById('name-validation-alert');
          if (alertEl && !alertEl.classList.contains('hidden')) {
            e.target.classList.remove('input-error', 'border-error');
            alertEl.classList.add('hidden');
          }
        }
      }
    });
  }

  var journalLogPage = document.getElementById('journal-log-page');
  var doneBtn = document.getElementById('origins-done-btn');
  var backBtn = document.getElementById('back-to-origins-btn');

  function updateJournalSummary() {
    var form = document.getElementById('character-origins-form');
    var nameEl = document.getElementById('journal-summary-name');
    if (form && nameEl) {
      var nameVal = (form.querySelector('input[name="my_name"]') || {}).value || '';
      nameEl.textContent = nameVal || '';
    }
  }

  function updateJournalSketch() {
    var img = document.getElementById('journal-sketch-img');
    var frame = document.getElementById('journal-sketch-frame');
    if (!img || !frame) return;
    var hasSketch = sketchpadCanvas && typeof sketchpadCanvas.getObjects === 'function' && sketchpadCanvas.getObjects().length > 0;
    if (!hasSketch) {
      frame.classList.add('hidden');
      img.removeAttribute('src');
      return;
    }
    try {
      img.src = sketchpadCanvas.toDataURL({ format: 'png', quality: 1 });
      frame.classList.remove('hidden');
    } catch (_) {
      frame.classList.add('hidden');
    }
  }

  function showJournalPage() {
    updateJournalSummary();
    updateJournalSketch();
    if (originsPage) {
      originsPage.style.opacity = '0';
      originsPage.style.pointerEvents = 'none';
      setTimeout(function () {
        originsPage.classList.add('hidden');
      }, 300);
    }
    if (journalLogPage) {
      journalLogPage.classList.remove('hidden');
      journalLogPage.style.opacity = '0';
      setTimeout(function () {
        journalLogPage.style.opacity = '1';
      }, 10);
    }
  }

  function showOriginsPage() {
    if (journalLogPage) {
      journalLogPage.style.opacity = '0';
      setTimeout(function () {
        journalLogPage.classList.add('hidden');
      }, 300);
    }
    if (originsPage) {
      originsPage.classList.remove('hidden');
      originsPage.style.opacity = '0';
      setTimeout(function () {
        originsPage.style.opacity = '1';
      }, 10);
    }
  }

  function validateNameField() {
    var nameInput = document.getElementById('origins-my-name');
    var alertEl = document.getElementById('name-validation-alert');
    var val = (nameInput && nameInput.value) ? nameInput.value.trim() : '';
    var valid = val.length > 0;
    if (nameInput) {
      nameInput.classList.toggle('input-error', !valid);
      nameInput.classList.toggle('border-error', !valid);
    }
    if (alertEl) {
      alertEl.classList.toggle('hidden', valid);
    }
    return valid;
  }

  if (doneBtn) {
    doneBtn.addEventListener('click', function () {
      var nameInput = document.getElementById('origins-my-name');
      var val = (nameInput && nameInput.value) ? nameInput.value.trim() : '';
      if (!val) {
        validateNameField();
        alert(I18N.validation_name_required || 'Please enter your name.');
        return;
      }
      if (!validateNameField()) return;
      var body = gatherOriginsPayload(true);
      body.roomCode = roomCode;
      fetch('/journals/complete-origins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfHeader() },
        body: JSON.stringify(body)
      })
        .then(function (r) {
          return r.json().then(function (data) {
            return { ok: data && data.ok, status: r.status };
          }).catch(function () {
            return { ok: false, status: r.status };
          });
        })
        .then(function (result) {
          if (result.ok) {
            onSaveSuccess();
            showJournalPage();
          } else {
            onSaveError();
          }
        })
        .catch(function () { onSaveError(); });
    });
  }
  if (backBtn) {
    backBtn.addEventListener('click', function () {
      var body = { journal_state: 'origins' };
      autosaveOrigins(body);
      showOriginsPage();
    });
  }

  var originsLabels = {
    my_name: I18N.origins_my_name || '',
    where_from: I18N.origins_where_from || '',
    where_now: I18N.origins_where_now || '',
    what_who: I18N.origins_what_who || '',
    why: I18N.origins_why || '',
    goal: I18N.origins_goal || '',
    sketchpad: I18N.origins_sketchpad || ''
  };

  function exportIdentity() {
    var JsPDF = (window.jspdf && window.jspdf.jsPDF)
      || (typeof jspdf !== 'undefined' && jspdf.jsPDF)
      || (window.jsPDF);
    if (!JsPDF) {
      console.error('exportIdentity: jsPDF not loaded. window.jspdf=', typeof window.jspdf);
      alert('PDF library failed to load. Please refresh the page (Cmd/Ctrl+Shift+R) and try again.');
      return;
    }
    try {
      _buildAndSavePdf(JsPDF);
    } catch (err) {
      console.error('exportIdentity failed:', err);
      alert('Could not generate the PDF: ' + (err && err.message ? err.message : 'unknown error'));
    }
  }

  function _buildAndSavePdf(JsPDF) {
    var form = document.getElementById('character-origins-form');
    if (!form) return;
    var getVal = function (name) {
      var el = form.querySelector('[name="' + name + '"]');
      return (el && el.value) ? String(el.value).trim() : '';
    };
    var name = getVal('my_name') || 'Character';
    var doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
    var pageW = doc.internal.pageSize.getWidth();
    var margin = 18;
    var x = margin;
    var y = 20;
    var lineH = 6;
    var labelH = 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(14);
    doc.setTextColor(26, 24, 20);
    doc.text('JOURNEYWAYS. ' + (I18N.character_origins || 'Character Sheet'), pageW / 2, y, { align: 'center' });
    y += 10;

    doc.setFontSize(10);
    // The booklet's order: the four questions, the look, the name, the goal.
    var fields = [
      { key: 'where_from', label: originsLabels.where_from },
      { key: 'where_now', label: originsLabels.where_now },
      { key: 'what_who', label: originsLabels.what_who },
      { key: 'why', label: originsLabels.why },
      { key: 'sketchpad', label: originsLabels.sketchpad },
      { key: 'my_name', label: originsLabels.my_name },
      { key: 'goal', label: originsLabels.goal }
    ];
    fields.forEach(function (f) {
      if (f.key === 'sketchpad') {
        if (!sketchpadCanvas || !sketchpadCanvas.getObjects().length) return;
        if (y > 180) { doc.addPage(); y = 20; }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(50, 50, 50);
        doc.text(f.label || 'Sketch', x, y);
        y += labelH;
        try {
          var imgW = Math.min(80, pageW - 2 * margin);
          doc.addImage(sketchpadCanvas.toDataURL({ format: 'png', quality: 1 }), 'PNG', x, y, imgW, imgW);
          y += imgW + 8;
        } catch (e) { /* skip sketch on error */ }
        return;
      }
      var val = getVal(f.key);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(50, 50, 50);
      doc.text(f.label, x, y);
      y += labelH;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(40, 40, 40);
      var lines = doc.splitTextToSize(val || '', pageW - 2 * margin);
      doc.text(lines, x, y);
      y += lines.length * lineH + 4;
      if (y > 260) { doc.addPage(); y = 20; }
    });

    var safeName = (name || 'Character').replace(/[^a-zA-Z0-9\-_\s]/g, '').trim() || 'Character';
    doc.save(safeName + '_Character_Sheet.pdf');
  }

  // Sanity check at script load. If jsPDF isn't there when the user
  // eventually clicks Export, the click handler will alert with the
  // same diagnostic. This log helps debug from the console.
  if (!(window.jspdf && window.jspdf.jsPDF) && !window.jsPDF) {
    console.warn('room-client: jsPDF not detected at load. Export will fail until /js/vendor/jspdf.umd.min.js loads.');
  }

  var exportBtn = document.getElementById('export-identity-btn');
  if (exportBtn) exportBtn.addEventListener('click', exportIdentity);
})();
