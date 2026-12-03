/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The drawing pad: a dialog to draw a picture, or upload one, and save it to
 * the room (POST /play/:roomCode/drawings). Used to create a blank tile, to
 * draw a sticky-note tile, to draw in a journal entry and for the portrait on
 * the closing character sheet. Same tools as the character sketch (fabric.js,
 * already on the room page): pen, eraser, colours, brush size, undo, upload,
 * clear.
 *
 *   JWDrawPad.open({ kind, title, hint, background }) -> Promise<{ id, url, status } | null>
 *
 * null when the player cancels. An upload marks the picture 'uploaded', so it
 * waits for a reviewer before others see it (drawingController). Uploads are
 * redrawn onto the pad, which also drops their metadata; the server
 * re-encodes everything again anyway.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var T = (DATA.i18n && DATA.i18n.draw) || {};
  function tr(k, f) { return typeof T[k] === 'string' ? T[k] : f; }
  var COLORS = ['#2D2D2D', '#7A6F5D', '#4E5E4A', '#8C4B3E', '#A69076', '#3B6EA5', '#C2577A', '#D9A21B'];
  var SAVE_SIDE = 900; // px of the saved picture

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function btn(cls, txt, label) {
    var b = el('button', cls, txt);
    b.type = 'button';
    if (label) { b.setAttribute('aria-label', label); b.title = label; }
    return b;
  }
  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return (m && m.content) || '';
  }

  function open(opts) {
    opts = opts || {};
    var bg = opts.background || '#f4f1ea';
    return new Promise(function (resolve) {
      var dlg = el('dialog', 'modal jw-draw-dialog');
      var box = el('div', 'modal-box jw-draw-box');
      box.appendChild(el('h3', 'jw-draw-title', opts.title || tr('title', 'Draw')));
      if (opts.hint) box.appendChild(el('p', 'jw-draw-hint', opts.hint));

      var bar = el('div', 'jw-draw-tools');
      var pen = btn('btn btn-xs btn-primary', tr('pen', 'Pen'));
      var eraser = btn('btn btn-xs btn-outline', tr('eraser', 'Eraser'));
      bar.appendChild(pen); bar.appendChild(eraser);
      var swatches = el('div', 'jw-draw-swatches');
      COLORS.forEach(function (c, i) {
        var sw = btn('jw-draw-swatch' + (i === 0 ? ' is-active' : ''), null, c);
        sw.style.backgroundColor = c;
        sw.setAttribute('data-color', c);
        swatches.appendChild(sw);
      });
      bar.appendChild(swatches);
      var size = el('input', 'range range-xs range-primary jw-draw-size');
      size.type = 'range'; size.min = '1'; size.max = '30'; size.value = '4';
      size.setAttribute('aria-label', tr('brush_size', 'Brush size'));
      bar.appendChild(size);
      var undo = btn('btn btn-xs btn-ghost', tr('undo', 'Undo'));
      var upload = btn('btn btn-xs btn-outline', tr('upload', 'Upload a picture'));
      var clear = btn('btn btn-xs btn-ghost text-error/80', tr('clear', 'Clear'));
      var file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
      [undo, upload, clear, file].forEach(function (b) { bar.appendChild(b); });
      box.appendChild(bar);

      var stage = el('div', 'jw-draw-stage');
      var cnv = el('canvas');
      stage.appendChild(cnv);
      box.appendChild(stage);
      var note = el('p', 'jw-draw-note', tr('upload_note', 'An uploaded picture is shown to the others once the facilitator approves it.'));
      note.hidden = true;
      box.appendChild(note);

      var foot = el('div', 'modal-action');
      var cancel = btn('btn btn-ghost btn-sm', tr('cancel', 'Cancel'));
      var save = btn('btn btn-primary btn-sm', opts.saveLabel || tr('save', 'Save'));
      foot.appendChild(cancel); foot.appendChild(save);
      box.appendChild(foot);
      dlg.appendChild(box);
      document.body.appendChild(dlg);

      var side = Math.min(480, Math.floor(window.innerWidth * 0.8), Math.floor(window.innerHeight * 0.55));
      var canvas = new fabric.Canvas(cnv, { width: side, height: side, backgroundColor: bg, isDrawingMode: true, selection: false, stopContextMenu: true });
      var color = COLORS[0], erasing = false, uploaded = false, history = [canvas.toJSON()], done = false;
      function brush() {
        canvas.freeDrawingBrush.color = erasing ? bg : color;
        canvas.freeDrawingBrush.width = erasing ? Math.max(16, +size.value * 2) : +size.value;
      }
      function paint() {
        save.disabled = canvas.getObjects().length === 0;
        undo.disabled = history.length <= 1;
        note.hidden = !uploaded;
      }
      function push() { history.push(canvas.toJSON()); if (history.length > 30) history.shift(); paint(); }
      brush(); paint();
      canvas.on('path:created', push);
      pen.addEventListener('click', function () { erasing = false; brush(); pen.className = 'btn btn-xs btn-primary'; eraser.className = 'btn btn-xs btn-outline'; });
      eraser.addEventListener('click', function () { erasing = true; brush(); eraser.className = 'btn btn-xs btn-primary'; pen.className = 'btn btn-xs btn-outline'; });
      swatches.addEventListener('click', function (e) {
        var sw = e.target.closest('.jw-draw-swatch');
        if (!sw) return;
        color = sw.getAttribute('data-color');
        Array.prototype.forEach.call(swatches.children, function (s) { s.classList.toggle('is-active', s === sw); });
        if (!erasing) brush();
      });
      size.addEventListener('input', brush);
      undo.addEventListener('click', function () {
        if (history.length <= 1) return;
        history.pop();
        canvas.loadFromJSON(history[history.length - 1], function () {
          canvas.isDrawingMode = true; canvas.renderAll(); brush();
          uploaded = canvas.getObjects('image').length > 0;
          paint();
        });
      });
      clear.addEventListener('click', function () {
        canvas.clear();
        canvas.setBackgroundColor(bg, function () { canvas.renderAll(); uploaded = false; push(); brush(); });
      });
      // Upload: cropped to a square and redrawn under the strokes.
      upload.addEventListener('click', function () { file.click(); });
      file.addEventListener('change', function () {
        var f = file.files && file.files[0];
        file.value = '';
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          var img = new Image();
          img.onload = function () {
            var s = Math.min(img.width, img.height);
            var c = document.createElement('canvas');
            c.width = c.height = side;
            var ctx = c.getContext('2d');
            ctx.fillStyle = bg; ctx.fillRect(0, 0, side, side);
            ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, side, side);
            fabric.Image.fromURL(c.toDataURL('image/jpeg', 0.9), function (pic) {
              canvas.getObjects('image').forEach(function (o) { canvas.remove(o); });
              pic.set({ left: 0, top: 0, selectable: false });
              canvas.add(pic); canvas.sendToBack(pic); canvas.renderAll();
              uploaded = true;
              push();
            });
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(f);
      });

      function finish(result) {
        if (done) return;
        done = true;
        canvas.dispose();
        if (dlg.open) dlg.close();
        dlg.remove();
        resolve(result);
      }
      cancel.addEventListener('click', function () { finish(null); });
      dlg.addEventListener('cancel', function (e) { e.preventDefault(); finish(null); }); // Escape
      save.addEventListener('click', function () {
        if (!canvas.getObjects().length) return;
        save.disabled = true;
        var image = canvas.toDataURL({ format: 'jpeg', quality: 0.92, multiplier: SAVE_SIDE / side });
        fetch('/play/' + encodeURIComponent(DATA.roomCode || '') + '/drawings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
          body: JSON.stringify({ image: image, kind: opts.kind, uploaded: uploaded }),
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (!d || !d.ok) throw new Error('save_failed');
          finish({ id: d.id, url: d.url, status: d.status });
        }).catch(function () {
          save.disabled = false;
          save.textContent = tr('retry', 'Try again');
        });
      });
      dlg.showModal();
    });
  }

  window.JWDrawPad = { open: open };
})();
