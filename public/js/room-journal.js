/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * My Journal: the player's own entries in this room, oldest first. Read them,
 * add one, edit or delete one. Saved through /play/:roomCode/journal/entries
 * (journals.story_entries); the server answers with the whole list, which is
 * then drawn again. Text is always set with textContent.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var T = DATA.i18n || {};
  var list = document.getElementById('journal-entries-list');
  var empty = document.getElementById('journal-entries-empty');
  var form = document.getElementById('journal-entry-form');
  var input = document.getElementById('journal-entry-text');
  if (!list || !form || !input) return;

  var base = '/play/' + encodeURIComponent(DATA.roomCode || '') + '/journal/entries';
  var entries = Array.isArray(DATA.journalEntries) ? DATA.journalEntries : [];
  var lang = document.documentElement.lang || 'en';

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function when(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  }
  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return (m && m.content) || '';
  }
  // One request; on success the list is replaced by the server's copy.
  function send(method, url, body) {
    return fetch(url, {
      method: method,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        if (!d || !d.ok) throw new Error((d && d.error) || 'save_failed');
        entries = d.entries || [];
        render();
      });
  }
  function failed(btn) {
    btn.disabled = false;
    btn.classList.add('btn-error');
    setTimeout(function () { btn.classList.remove('btn-error'); }, 1500);
  }

  function renderEntry(e) {
    var li = el('li', 'journal-entry border-l-2 border-archival-gold/40 pl-3');
    var head = el('div', 'flex items-baseline justify-between gap-2 mb-1');
    var stamp = when(e.timestamp) + (e.edited ? ' · ' + (T.journal_edited || 'edited') : '');
    head.appendChild(el('span', 'text-[10px] uppercase tracking-[0.12em] text-archival-gold/70', stamp));
    var editBtn = el('button', 'btn btn-ghost btn-xs', T.journal_edit || 'Edit');
    editBtn.type = 'button';
    head.appendChild(editBtn);
    li.appendChild(head);
    var body = el('p', 'text-sm text-archival-paper whitespace-pre-wrap break-words leading-relaxed', e.text || '');
    if (e.drawing && e.drawing.url) {
      var pic = el('img', 'jw-entry-pic');
      pic.src = e.drawing.url;
      pic.alt = '';
      li.appendChild(pic);
    }
    if (e.text) li.appendChild(body);

    editBtn.addEventListener('click', function () {
      editBtn.hidden = true;
      body.hidden = true;
      var box = el('div', 'space-y-2');
      var ta = el('textarea', 'textarea textarea-bordered w-full bg-archival-bg/50 border-archival-border text-archival-paper text-sm min-h-[6rem] leading-relaxed');
      ta.maxLength = 20000;
      ta.value = e.text || '';
      var row = el('div', 'flex gap-2');
      var save = el('button', 'btn btn-primary btn-xs', T.journal_save || 'Save');
      var cancel = el('button', 'btn btn-ghost btn-xs', T.journal_cancel || 'Cancel');
      var del = el('button', 'btn btn-ghost btn-xs text-error/80 ml-auto', T.journal_delete || 'Delete');
      [save, cancel, del].forEach(function (b) { b.type = 'button'; row.appendChild(b); });
      box.appendChild(ta);
      box.appendChild(row);
      li.appendChild(box);
      ta.focus();
      cancel.addEventListener('click', render);
      save.addEventListener('click', function () {
        var text = ta.value.trim();
        if (!text && !e.drawing) { ta.focus(); return; }
        save.disabled = true;
        send('PATCH', base + '/' + encodeURIComponent(e.id), { text: text }).catch(function () { failed(save); });
      });
      del.addEventListener('click', function () {
        if (!window.confirm(T.journal_delete_confirm || 'Delete this entry?')) return;
        del.disabled = true;
        send('DELETE', base + '/' + encodeURIComponent(e.id)).catch(function () { failed(del); });
      });
      ta.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save.click(); }
      });
    });
    return li;
  }

  function render() {
    while (list.firstChild) list.removeChild(list.firstChild);
    entries.forEach(function (e) { list.appendChild(renderEntry(e)); });
    if (empty) empty.classList.toggle('hidden', entries.length > 0);
  }

  // A drawing for the new entry (the drawing pad saves it; the entry points to it).
  var drawing = null;
  var drawBox = document.getElementById('journal-entry-drawing');
  var drawBtn = document.getElementById('journal-entry-draw');
  function paintDrawing() {
    if (!drawBox) return;
    drawBox.classList.toggle('hidden', !drawing);
    if (drawing) drawBox.querySelector('img').src = drawing.url;
  }
  if (drawBtn) drawBtn.addEventListener('click', function () {
    if (!window.JWDrawPad) return;
    window.JWDrawPad.open({ kind: 'journal', title: (T.draw && T.draw.journal_title) || 'Draw in your journal' }).then(function (d) {
      if (d) { drawing = d; paintDrawing(); }
    });
  });
  var drawRemove = document.getElementById('journal-entry-drawing-remove');
  if (drawRemove) drawRemove.addEventListener('click', function () { drawing = null; paintDrawing(); });

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var text = input.value.trim();
    if (!text && !drawing) { input.focus(); return; }
    var btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    send('POST', base, drawing ? { text: text, drawingId: drawing.id } : { text: text }).then(function () {
      input.value = '';
      drawing = null;
      paintDrawing();
      btn.disabled = false;
      var last = list.lastElementChild;
      if (last) last.scrollIntoView({ block: 'nearest' });
    }).catch(function () { failed(btn); });
  });
  input.addEventListener('keydown', function (ev) { // Ctrl/Cmd+Enter adds the entry
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); form.requestSubmit(); }
  });

  render();

  // --- Closing character sheet -----------------------------------------------
  // The booklet's second sheet, for the end of the game: shown once the game has
  // ended (the table says so) or once the player has filled any of it in.
  var closing = document.getElementById('closing-sheet');
  var closingForm = document.getElementById('closing-form');
  if (!closing || !closingForm) return;
  var saved = DATA.closing || null;
  var portrait = saved && saved.sketch ? saved.sketch : null;
  var portraitImg = document.getElementById('closing-portrait-img');
  function paintPortrait() {
    if (!portraitImg) return;
    portraitImg.classList.toggle('hidden', !portrait);
    if (portrait) portraitImg.src = portrait.url;
  }
  ((saved && saved.answers) || []).forEach(function (a) {
    var f = closingForm.querySelector('[name="' + a.key + '"]');
    if (f) f.value = a.answer || '';
  });
  paintPortrait();
  function showClosing() { closing.classList.remove('hidden'); }
  if (saved) showClosing();

  var closingTimer = null;
  function saveClosing() {
    var answers = {};
    Array.prototype.forEach.call(closingForm.querySelectorAll('[name]'), function (f) { answers[f.name] = f.value; });
    fetch('/play/' + encodeURIComponent(DATA.roomCode || '') + '/journal/closing', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(portrait ? { answers: answers, sketchId: portrait.id } : { answers: answers }),
    }).catch(function () { /* the next change tries again */ });
  }
  closingForm.addEventListener('input', function () {
    clearTimeout(closingTimer);
    closingTimer = setTimeout(saveClosing, 800);
  });
  var portraitBtn = document.getElementById('closing-look_now');
  if (portraitBtn) portraitBtn.addEventListener('click', function () {
    if (!window.JWDrawPad) return;
    window.JWDrawPad.open({ kind: 'closing', title: (T.draw && T.draw.closing_title) || 'What do I look like now?' }).then(function (d) {
      if (d) { portrait = d; paintPortrait(); saveClosing(); }
    });
  });

  // The table tells when the game has ended; the end notice can open the sheet.
  if (window.JW_SOCKET) window.JW_SOCKET.on('table-snapshot', function (snap) {
    if (snap && snap.roomCode === DATA.roomCode && snap.ended) showClosing();
  });
  document.addEventListener('jw-open-closing', function () {
    showClosing();
    var toggle = document.getElementById('journal-toggle');
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    setTimeout(function () { closing.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 350);
  });
})();
