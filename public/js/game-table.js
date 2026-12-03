/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Shared game table client (JOURNEY phase). Renders the server's table snapshot
 * inside #canvas-container: face-down card and tile piles (thickness, never a
 * count), picked-up items shown for inspection, placed items players arrange,
 * the players' pieces standing on tiles, and the row of Black cards set apart.
 * Reuses the one socket created by room-client.js (window.JW_SOCKET) and the
 * shared lightbox (window.openLightboxFromSet).
 *
 * Coordinates for placed items are fractions of the field that the server
 * shares, so every client agrees on positions across viewports. Pile layout is
 * deterministic from index, so it needs no shared coordinates.
 */
(function () {
  var DATA = window.ROOM_DATA || {};
  var roomCode = DATA.roomCode || '';
  var myId = (typeof DATA.currentUserId === 'number') ? DATA.currentUserId : null;
  var isOrganizer = !!DATA.isOrganizer;
  var socket = window.JW_SOCKET;
  var container = document.getElementById('canvas-container');
  if (!socket || !container) return;

  // --- DOM helpers ----------------------------------------------------------
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }

  var field = el('div', 'jw-table');
  var felt = el('div', 'jw-table-felt');
  field.appendChild(felt);
  container.appendChild(field);

  // Two layers, both in fixed logical pixels so every screen agrees:
  //  - the board (HUD), one screen of 1440x810 scaled to fit the field. The
  //    piles, the card rail, the discard space and the countdown live here and
  //    never move.
  //  - the map (BOARD, size sent by the server), larger than the screen, holding
  //    the placed tiles and the pieces. Positions on it are fractions of it. Each
  //    player scrolls their own view of it (pan), with arrows or the wheel.
  var HUD = { w: 1440, h: 810 };
  var BOARD = { w: 2880, h: 1620, cell: 136 };
  var board = el('div', 'jw-board');
  var mapView = el('div', 'jw-map-view');
  var map = el('div', 'jw-map');
  mapView.appendChild(map);
  board.appendChild(mapView);
  field.appendChild(board);
  var pan = { x: (BOARD.w - HUD.w) / 2, y: (BOARD.h - HUD.h) / 2 }; // top-left of the view, in map px
  var zoom = 1; // map px per board px: below 1 shows more of the map, above 1 less
  var ZOOM_MAX = 2;
  function zoomMin() { return Math.max(HUD.w / BOARD.w, HUD.h / BOARD.h); } // the whole map fills the view
  function viewW() { return HUD.w / zoom; } // how much of the map the view shows, in map px
  function viewH() { return HUD.h / zoom; }
  function fitBoard() {
    var k = Math.min(field.clientWidth / HUD.w, field.clientHeight / HUD.h, 1.5);
    if (!(k > 0)) return; // the field is hidden (lobby)
    board.style.width = HUD.w + 'px';
    board.style.height = HUD.h + 'px';
    board.style.transform = 'translate(-50%, -50%) scale(' + k + ')';
    map.style.width = BOARD.w + 'px';
    map.style.height = BOARD.h + 'px';
    applyPan(false);
  }
  // A dropped connection (a server restart, a network blip) is said out loud, so
  // a table that stops answering for a few seconds is not a mystery.
  var offlineEl = el('div', 'jw-offline hidden');
  field.appendChild(offlineEl);
  socket.on('disconnect', function () {
    offlineEl.textContent = tx('reconnecting', 'Connection lost. Reconnecting…');
    offlineEl.classList.remove('hidden');
  });
  socket.on('connect', function () { offlineEl.classList.add('hidden'); });

  fitBoard();
  if (window.ResizeObserver) new ResizeObserver(fitBoard).observe(field);
  else window.addEventListener('resize', fitBoard);

  // Table strings, localized per viewer (the `table` namespace of the locales).
  var TXT = (DATA.i18n && DATA.i18n.table && typeof DATA.i18n.table === 'object') ? DATA.i18n.table : {};
  function tx(key, fallback, vars) {
    var s = typeof TXT[key] === 'string' ? TXT[key] : fallback;
    if (vars) Object.keys(vars).forEach(function (k) { s = s.replace('{' + k + '}', vars[k]); });
    return s;
  }

  var state = null;
  var dragging = false;     // suppress re-render while a drag is in flight
  var pendingState = null;  // last snapshot received during a drag

  function amInspecting() {
    return !!(state && state.inspections && state.inspections.some(function (i) { return i.by === myId; }));
  }
  // Setup: each player places one tile before any card is picked.
  function inSetup() {
    return !!(state && state.setup && !state.setup.done);
  }
  function placedMySetupTile() {
    return inSetup() && state.setup.placedBy.indexOf(myId) !== -1;
  }

  // --- Card / tile rendering ------------------------------------------------
  function imgFull(image) {
    return image ? (image.full || image.md || image.sm) : '';
  }

  // Cards and tiles render through THE single component renderer
  // (window.JWComponents, /js/game-components.js) so the table matches the
  // galleries and the website exactly. nodeFromHTML is shared from the same
  // module. The table uses the compact card variant.
  function buildCardNode(face) {
    return window.JWComponents.nodeFromHTML(window.JWComponents.cardFace(face, {}));
  }

  function buildTileImg(face, cls) {
    if (face && face.sticky) cls = (cls || '') + ' jw-placed-tile--sticky';
    return window.JWComponents.nodeFromHTML(window.JWComponents.tileFace(face, { bare: true, extraClass: cls }));
  }

  // --- Lightbox -------------------------------------------------------------
  function openFaceLightbox(face) {
    if (!window.openLightboxFromSet || !window.gallerySets) return;
    if (face.kind === 'card') {
      window.gallerySets['jw-table-view'] = [{ node: function () {
        var n = buildCardNode(face);
        n.classList.remove('is-zoomable');
        return n;
      } }];
    } else {
      if (!face.image) return; // nothing to enlarge on a blank tile
      // No title: a tile's name is deliberately withheld from players so the art
      // alone speaks and does not steer their reading. Neutral alt for the same
      // reason (the lightbox hides the caption entirely when there is no title).
      window.gallerySets['jw-table-view'] = [{ src: imgFull(face.image), alt: face.alt || 'Tile' }];
    }
    window.openLightboxFromSet('jw-table-view', 0);
  }

  // --- Pile thickness -------------------------------------------------------
  // Build a layered box-shadow that grows with the (coarse) stack level. The
  // raw card count is never sent; only this level is.
  function stackShadow(stack, edges) {
    var parts = [];
    var n = Math.max(1, stack || 1);
    for (var i = 1; i <= n; i++) {
      var o = i * 1.6;
      parts.push(o.toFixed(1) + 'px ' + o.toFixed(1) + 'px 0 ' + edges[Math.min(i - 1, edges.length - 1)]);
    }
    parts.push((n * 1.6 + 4).toFixed(1) + 'px ' + (n * 1.6 + 6).toFixed(1) + 'px 18px rgba(0,0,0,0.5)');
    return parts.join(', ');
  }
  var CARD_EDGES = ['#e7e2d6', '#dcd7c9', '#d1ccbd', '#c6c1b1', '#bbb6a5', '#b0ab99', '#a59f8d', '#9a9481'];
  var TILE_BACK_EDGES = ['#e7e2d6', '#dcd7c9', '#d1ccbd', '#c6c1b1', '#bbb6a5', '#b0ab99', '#a59f8d', '#9a9481'];

  // --- Placed tile piles ----------------------------------------------------
  // How many tiles sit beneath each placed tile at the exact same spot (stacked
  // tiles adopt one shared position, so an exact key is reliable across clients).
  function computePileDepth(placed) {
    var depth = {};
    var seen = {};
    placed.forEach(function (it) {
      if (it.kind !== 'tile') { depth[it.id] = 0; return; }
      var key = it.fx + ',' + it.fy;
      var n = seen[key] || 0;
      depth[it.id] = n;       // tiles already counted at this spot are below this one
      seen[key] = n + 1;
    });
    return depth;
  }
  // Offset paper edges below the top tile of a pile (no blur), a few sheets at
  // most, so a stack reads as a small pile without hiding the top tile's art.
  var TILE_PILE_EDGES = ['#e7e2d6', '#d9d3c5', '#cbc5b5', '#bdb7a6'];
  function placedPileShadow(beneath) {
    var parts = [];
    var n = Math.min(beneath, TILE_PILE_EDGES.length);
    for (var i = 1; i <= n; i++) {
      var o = i * 3;
      parts.push(o + 'px ' + o + 'px 0 ' + TILE_PILE_EDGES[i - 1]);
    }
    return parts.join(', ');
  }

  // --- Positioning ----------------------------------------------------------
  // Sizes are in board (logical) pixels, never the window's.
  function fieldSize() { // the map
    return { w: BOARD.w, h: BOARD.h };
  }

  // Pile pixel sizes mirror game-table.css: a card pile is 92px wide at 5:7; a
  // tile pile is 1.2x the card width (post-it 3in vs poker 2.5in), square. The
  // layout below is derived from these so piles never overlap each other.
  var PILE_CARD_W = 108;
  var PILE_CARD_H = PILE_CARD_W * 7 / 5;   // 151.2
  var PILE_TILE_W = PILE_CARD_W * 1.2;     // 129.6
  var PILE_TILE_H = PILE_TILE_W;           // square
  var PILE_GAP = 16;                       // minimum gap between adjacent piles
  var PILE_MARGIN = 16;                    // gap from the field edge

  // Compute non-overlapping pile centres (as field fractions). Card piles and
  // tile piles live in disjoint lanes: a left lane holds the tile column, card
  // piles fill the width to its right. Within a lane, piles are spaced by at
  // least their own size + a gap (so they can never overlap), and otherwise
  // spread to fill the lane. If a lane is too small to hold every pile at that
  // spacing, the surplus overflows (clipped by overflow:hidden) rather than
  // overlapping.
  function computeLayout(nCards, nTiles) {
    var fs = HUD;
    var cards = [];
    var tiles = [];

    // Left lane: the tile column, top to bottom.
    var tileLaneW = PILE_MARGIN + PILE_TILE_W + PILE_GAP;
    var tileX = PILE_MARGIN + PILE_TILE_W / 2;
    if (nTiles > 0) {
      var spanH = fs.h - 2 * PILE_MARGIN - PILE_TILE_H; // first centre to last centre
      var idealT = nTiles > 1 ? spanH / (nTiles - 1) : 0;
      var stepT = Math.max(PILE_TILE_H + PILE_GAP, idealT);
      var y0 = PILE_MARGIN + PILE_TILE_H / 2;
      for (var i = 0; i < nTiles; i++) {
        tiles.push({ fx: tileX / fs.w, fy: (y0 + i * stepT) / fs.h });
      }
    }

    // Card piles: a centred row across the top, in the width right of the lane.
    if (nCards > 0) {
      var laneX0 = tileLaneW;
      var laneW = fs.w - laneX0 - PILE_MARGIN;
      var stepC = PILE_CARD_W + PILE_GAP;
      var clusterW = nCards * PILE_CARD_W + (nCards - 1) * PILE_GAP;
      var startX = laneX0 + Math.max(0, (laneW - clusterW) / 2);
      var cardY = PILE_MARGIN + 18 + PILE_CARD_H / 2; // + room for the top scroll tab
      for (var j = 0; j < nCards; j++) {
        cards.push({ fx: (startX + j * stepC + PILE_CARD_W / 2) / fs.w, fy: cardY / fs.h });
      }
    }
    return { cards: cards, tiles: tiles };
  }

  function placeAt(node, fx, fy) {
    node.style.left = (fx * 100) + '%';
    node.style.top = (fy * 100) + '%';
  }
  // Where a pointer is, as fractions of the board (HUD) or, with `onMap`, of the
  // map (its rect already includes the pan and the scale).
  function fracFromClient(clientX, clientY, onMap) {
    var r = (onMap ? map : board).getBoundingClientRect(); // as drawn
    var fx = (clientX - r.left) / (r.width || 1);
    var fy = (clientY - r.top) / (r.height || 1);
    return { fx: Math.max(0, Math.min(1, fx)), fy: Math.max(0, Math.min(1, fy)) };
  }

  // --- Scrolling the map ----------------------------------------------------
  // Each player moves their own view of the map: arrows on the edges where the
  // map runs past the view, or the wheel / trackpad anywhere on the table.
  var PAN_STEP = 0.4; // of the view, per arrow click
  var PAN_DIRS = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
  // Wide, shallow chevrons drawn to fill their edge tab.
  var PAN_PATHS = {
    left: ['0 0 22 132', 'M15 40 L7 66 L15 92'], right: ['0 0 22 132', 'M7 40 L15 66 L7 92'],
    up: ['0 0 132 22', 'M40 15 L66 7 L92 15'], down: ['0 0 132 22', 'M40 7 L66 15 L92 7'],
  };
  function applyPan(glide) {
    zoom = Math.max(zoomMin(), Math.min(ZOOM_MAX, zoom));
    pan.x = Math.max(0, Math.min(BOARD.w - viewW(), pan.x));
    pan.y = Math.max(0, Math.min(BOARD.h - viewH(), pan.y));
    map.classList.toggle('is-gliding', !!glide);
    map.style.transform = 'translate(' + (-pan.x * zoom) + 'px, ' + (-pan.y * zoom) + 'px) scale(' + zoom + ')';
    updatePanArrows();
    aimZooms();
  }
  // Which edges the map runs past: a placed tile, with a cell of room to grow,
  // lies beyond that edge of the view (and the view can still move that way).
  function panOverflow() {
    var o = { left: false, right: false, up: false, down: false };
    var m = BOARD.cell * 1.5;
    ((state && state.placed) || []).forEach(function (it) {
      if (it.kind !== 'tile') return;
      var x = it.fx * BOARD.w, y = it.fy * BOARD.h;
      if (x - m < pan.x) o.left = true;
      if (x + m > pan.x + viewW()) o.right = true;
      if (y - m < pan.y) o.up = true;
      if (y + m > pan.y + viewH()) o.down = true;
    });
    o.left = o.left && pan.x > 0;
    o.right = o.right && pan.x < BOARD.w - viewW();
    o.up = o.up && pan.y > 0;
    o.down = o.down && pan.y < BOARD.h - viewH();
    return o;
  }
  function updatePanArrows() {
    if (!state) return; // also: the first fitBoard runs before PAN_DIRS is set
    var o = panOverflow();
    Object.keys(PAN_DIRS).forEach(function (d) {
      var b = board.querySelector('.jw-pan--' + d);
      if (b) b.hidden = !o[d];
    });
  }
  function renderPanArrows() {
    Object.keys(PAN_DIRS).forEach(function (d) {
      var b = el('button', 'jw-pan jw-pan--' + d);
      b.type = 'button';
      b.setAttribute('aria-label', tx('pan_' + d, 'Scroll the map ' + d));
      b.innerHTML = '<svg viewBox="' + PAN_PATHS[d][0] + '" aria-hidden="true"><path d="' + PAN_PATHS[d][1] +
        '" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      b.addEventListener('click', function (e) {
        e.stopPropagation(); // not a drop of a held item
        pan.x += PAN_DIRS[d][0] * PAN_STEP * viewW();
        pan.y += PAN_DIRS[d][1] * PAN_STEP * viewH();
        applyPan(true);
      });
      board.appendChild(b);
    });
    updatePanArrows();
  }
  // Zoom by `factor` keeping the map spot under the pointer where it is.
  function zoomAt(factor, clientX, clientY) {
    var at = fracFromClient(clientX, clientY); // on the board
    var mx = pan.x + at.fx * viewW(), my = pan.y + at.fy * viewH();
    zoom = Math.max(zoomMin(), Math.min(ZOOM_MAX, zoom * factor));
    pan.x = mx - at.fx * viewW();
    pan.y = my - at.fy * viewH();
    applyPan(false);
  }
  // A mouse wheel turns in notches (a multiple of 120 in wheelDelta, or lines);
  // a trackpad scrolls in small steps.
  // ponytail: a heuristic; a fast trackpad flick can look like a notch now and then.
  function isMouseWheel(e) {
    if (e.deltaMode !== 0) return true;
    if (e.deltaX !== 0) return false;
    var w = e.wheelDeltaY;
    return typeof w === 'number' && w !== 0 && w % 120 === 0;
  }
  function afterViewMove(e) { // the held item stays under the pointer, over a new spot of the map
    if (!amInspecting()) return;
    trackPointer(e.clientX, e.clientY);
    streamPickMove(lastPointer.fx, lastPointer.fy);
  }
  // Pinch (sent as a wheel with ctrlKey) or a mouse wheel: zoom at the pointer.
  // Two-finger scroll on a trackpad: move the view.
  field.addEventListener('wheel', function (e) {
    if (!state) return;
    e.preventDefault(); // also keeps the browser's own page zoom off the table
    if (e.ctrlKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    else if (isMouseWheel(e)) zoomAt(Math.exp(-(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY) * 0.0015), e.clientX, e.clientY);
    else {
      pan.x += e.deltaX / zoom;
      pan.y += e.deltaY / zoom;
      applyPan(false);
    }
    afterViewMove(e);
  }, { passive: false });
  // Safari reports a pinch as gesture events instead.
  var gestureZoom = 1;
  field.addEventListener('gesturestart', function (e) { e.preventDefault(); gestureZoom = zoom; });
  field.addEventListener('gesturechange', function (e) {
    e.preventDefault();
    zoomAt((gestureZoom * e.scale) / zoom, e.clientX, e.clientY);
    afterViewMove(e);
  });

  // The placed tile nearest to a drop point within a pixel threshold, ignoring
  // the tile being moved. Used to stack a tile precisely onto another.
  function nearestPlacedTile(fx, fy, s, thrPx, excludeId) {
    var best = null, bestD = Infinity;
    (state.placed || []).forEach(function (it) {
      if (it.kind !== 'tile' || it.id === excludeId) return;
      var dx = (it.fx - fx) * s.w, dy = (it.fy - fy) * s.h;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d <= thrPx && d < bestD) { bestD = d; best = it; }
    });
    return best;
  }

  // Snapping: a tile dropped near an existing tile stacks onto it (adopting its
  // exact position); otherwise tiles snap to a grid centred on the field centre.
  // Cards need no snapping: placed cards are shown in the card rail.
  // Holding Alt opts out of both ("suggested ... but the player can decide not to").
  function applySnap(kind, fx, fy, altFree, excludeId) {
    if (altFree) return { fx: fx, fy: fy };
    var s = fieldSize();
    if (kind === 'tile') {
      // Grid cell = the placed-tile size (130px, --jw-placed-tile-w in
      // game-table.css) plus a few px so adjacent tiles keep a small gap.
      var cell = BOARD.cell;
      // Within ~0.6 of a cell of an existing tile, stack onto it exactly.
      var near = nearestPlacedTile(fx, fy, s, cell * 0.6, excludeId);
      if (near) return { fx: near.fx, fy: near.fy };
      var stepX = cell / s.w, stepY = cell / s.h;
      return {
        fx: Math.max(0, Math.min(1, 0.5 + Math.round((fx - 0.5) / stepX) * stepX)),
        fy: Math.max(0, Math.min(1, 0.5 + Math.round((fy - 0.5) / stepY) * stepY)),
      };
    }
    return { fx: fx, fy: fy };
  }

  // --- Render ---------------------------------------------------------------
  function clearField() {
    while (board.lastChild !== mapView) board.removeChild(board.lastChild); // mapView stays first, with its pan
    while (map.firstChild) map.removeChild(map.firstChild);
    // The setup banner and the "Look closer" button live on the field, unscaled.
    Array.prototype.forEach.call(field.querySelectorAll('.jw-setup-banner'), function (n) { field.removeChild(n); });
  }

  function render() {
    if (!state) return;
    if (dragging) { pendingState = state; return; }
    clearField();

    var cps = state.cardPiles || [];
    var tps = state.tilePiles || [];
    var layout = computeLayout(cps.length, tps.length);

    // Card piles across the top.
    cps.forEach(function (p, i) {
      var fx = layout.cards[i].fx;
      var fy = layout.cards[i].fy;
      var pile = el('button', 'jw-tpile jw-tpile--card');
      pile.type = 'button';
      placeAt(pile, fx, fy);
      if (p.top && p.top.back) {
        pile.style.backgroundImage = "url('" + p.top.back + "')";
        pile.style.boxShadow = stackShadow(p.stack, CARD_EDGES);
        if (inSetup()) pile.classList.add('jw-tpile--locked'); // cards come after setup
        pile.setAttribute('aria-label', tx('card_pile', 'Card pile, face down'));
        pile.addEventListener('click', function () { tryPick('card', p.id); });
      } else {
        pile.classList.add('jw-tpile--empty');
        pile.disabled = true;
      }
      board.appendChild(pile);
    });

    // Tile piles down the left side.
    tps.forEach(function (p, i) {
      var fx = layout.tiles[i].fx;
      var fy = layout.tiles[i].fy;
      var pile = el('button', 'jw-tpile jw-tpile--tile jw-tile-back-art');
      pile.type = 'button';
      placeAt(pile, fx, fy);
      if (!p.empty) {
        pile.style.boxShadow = stackShadow(p.stack, TILE_BACK_EDGES);
        pile.setAttribute('aria-label', tx('tile_pile', 'Tile pile, face down'));
        pile.addEventListener('click', function () { tryPick('tile', p.id); });
      } else if (state.tilesExhausted) {
        // Tiles ran out: this pile now dispenses an endless supply of blank tiles.
        pile.classList.add('jw-tpile--blank-source');
        pile.style.boxShadow = stackShadow(1, TILE_BACK_EDGES);
        pile.setAttribute('aria-label', tx('blank_tiles', 'Blank tiles'));
        pile.appendChild(el('span', 'jw-tpile-label', tx('blank_label', 'blank')));
        pile.addEventListener('click', function () { tryPick('tile', 'blank'); });
      } else {
        pile.classList.add('jw-tpile--empty');
        pile.disabled = true;
      }
      board.appendChild(pile);
    });

    // Sticky notes, left of the map: draw a new place, then lay it over a tile
    // where no piece stands (the second way to explore, in the rules).
    var sticky = el('button', 'jw-sticky-pad' + (inSetup() ? ' is-locked' : ''), tx('sticky_label', 'Sticky notes'));
    sticky.type = 'button';
    sticky.title = tx('sticky_help', 'Draw a new place on a sticky note and lay it over a tile where no piece stands.');
    sticky.addEventListener('click', drawSticky);
    board.appendChild(sticky);

    // Placed items. Tiles dropped onto the same spot form a pile: they stack
    // (last placed sits on top, exactly aligned) and the top shows a few offset
    // paper edges below it. Moving the top tile lifts it off and reveals the one
    // beneath (which is already rendered directly under it).
    // Placed cards ignore their spot: they line up in the card rail, one group
    // per player (mine first), like a log in front of each of them. Everyone
    // sees every group.
    var placed = state.placed || [];
    var beneathCount = computePileDepth(placed);
    var rail = el('div', 'jw-card-rail');
    board.appendChild(rail);
    var railGroups = {};
    var nameOf = {};
    (state.pieces || []).forEach(function (p) { nameOf[p.by] = p.name; });
    function railGroup(by) {
      if (railGroups[by]) return railGroups[by];
      var g = el('div', 'jw-rail-group' + (by === myId ? ' jw-rail-group--mine' : ''));
      g.appendChild(el('span', 'jw-rail-name', by === myId ? tx('you', 'You') : (nameOf[by] || tx('someone', 'Someone'))));
      if (by === myId) rail.insertBefore(g, rail.firstChild); else rail.appendChild(g);
      return (railGroups[by] = g);
    }
    placed.forEach(function (item) {
      var node = el('div', 'jw-placed jw-placed--' + item.kind);
      node.setAttribute('data-id', item.id);
      if (item.kind === 'card') {
        node.classList.add('jw-placed--rail');
        var card = buildCardNode(item.face);
        card.classList.add('jw-placed-card');
        card.classList.remove('is-zoomable');
        node.appendChild(card);
        attachDrag(node, item);
        railGroup(item.by).appendChild(node);
        return;
      } else {
        placeAt(node, item.fx, item.fy);
        var tnode = buildTileImg(item.face, 'jw-placed-tile');
        node.appendChild(tnode);
        var beneath = beneathCount[item.id] || 0;
        if (beneath > 0) {
          node.classList.add('jw-placed--piled');
          tnode.style.boxShadow = placedPileShadow(beneath);
          // Small chip with the number of tiles in this pile, e.g. (2), (5).
          node.appendChild(el('span', 'jw-pile-count', '(' + (beneath + 1) + ')'));
        }
      }
      attachDrag(node, item);
      map.appendChild(node);
    });

    renderPieces();
    renderPanArrows();
    renderDiscard();
    renderCountdown();
    renderSetupBanner();
    renderHeldItems();
    offerToCreateBlank();
    zoomHeld();
    aimZooms();
    field.classList.toggle('is-placing', amInspecting());
  }

  // --- Playing pieces -------------------------------------------------------
  // One piece per player: their character sketch (or profile picture) in a
  // circle, standing on a placed tile. Pieces sharing a tile fan out in a small
  // ring. Only the owner can move their piece; it always lands on a tile.
  function buildPieceNode(p) {
    var mine = p.by === myId;
    var node = el('div', 'jw-piece' + (mine ? ' jw-piece--mine' : ''));
    var who = mine ? tx('you', 'You') : (p.name || tx('someone', 'Someone'));
    node.title = who;
    node.setAttribute('aria-label', tx('piece_label', '{name}: playing piece', { name: who }));
    var img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = '/play/' + encodeURIComponent(roomCode) + '/piece/' + p.by + '?v=' + encodeURIComponent(p.v || 1);
    node.appendChild(img);
    return node;
  }

  function renderPieces() {
    var pieces = state.pieces || [];
    if (!pieces.length) return;
    var tileById = {};
    (state.placed || []).forEach(function (it) { if (it.kind === 'tile') tileById[it.id] = it; });
    var groups = {}; // one group per spot on the map (stacked tiles share a spot)
    pieces.slice().sort(function (a, b) { return a.by - b.by; }).forEach(function (p) {
      var t = tileById[p.on];
      if (!t) return; // no first tile yet: the piece waits off the table
      var key = t.fx + ',' + t.fy;
      (groups[key] = groups[key] || { t: t, list: [] }).list.push(p);
    });
    var s = fieldSize();
    Object.keys(groups).forEach(function (key) {
      var g = groups[key];
      var n = g.list.length;
      g.list.forEach(function (p, i) {
        var ang = (2 * Math.PI * i) / n - Math.PI / 2;
        var r = n > 1 ? 34 : 0;
        var node = buildPieceNode(p);
        placeAt(node, g.t.fx + (r * Math.cos(ang)) / s.w, g.t.fy + (r * Math.sin(ang)) / s.h);
        if (p.by === myId) attachPieceDrag(node, p);
        map.appendChild(node);
      });
    });
  }

  // The placed tile nearest to a point; of a stack, the top one (placed last).
  function nearestTileTo(fx, fy) {
    var s = fieldSize(), best = null, bestD = Infinity;
    (state.placed || []).forEach(function (it) {
      if (it.kind !== 'tile') return;
      var dx = (it.fx - fx) * s.w, dy = (it.fy - fy) * s.h;
      var d = dx * dx + dy * dy;
      if (d <= bestD) { bestD = d; best = it; }
    });
    return best;
  }

  // A research room with no researcher in it is read-only (room-lock.js sets
  // the class; the server refuses the writes anyway). Players can still look.
  function readOnly() { return document.body.classList.contains('room-readonly'); }
  function readOnlyToast() { showToast(tx('read_only', 'The room is read-only until a researcher comes back.')); }

  function attachPieceDrag(node, p) {
    node.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (readOnly()) { readOnlyToast(); return; }
      e.preventDefault();
      dragging = true;
      node.classList.add('is-dragging');
      function onMove(ev) {
        var f = fracFromClient(ev.clientX, ev.clientY, true);
        placeAt(node, f.fx, f.fy);
      }
      function onUp(ev) {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        dragging = false;
        var f = fracFromClient(ev.clientX, ev.clientY, true);
        var t = nearestTileTo(f.fx, f.fy);
        if (t && t.id !== p.on) socket.emit('table-piece-move', { roomCode: roomCode, tileId: t.id });
        if (pendingState) { state = pendingState; pendingState = null; }
        render(); // back onto its tile until the server confirms the move
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // --- Discard space --------------------------------------------------------
  // A framed corner of the board. Dropping a held or placed card or tile on it
  // takes that item out of the game; clicking the frame takes the last one back.
  var discardEl = null;
  function overDiscard(clientX, clientY) {
    if (!discardEl) return false;
    var r = discardEl.getBoundingClientRect();
    return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
  }
  function hintDiscard(clientX, clientY) {
    if (discardEl) discardEl.classList.toggle('is-over', overDiscard(clientX, clientY));
  }
  function renderDiscard() {
    discardEl = el('button', 'jw-discard');
    discardEl.type = 'button';
    discardEl.title = tx('discard_help', 'Drop a card or tile here to take it out of the game. Click to take the last one back.');
    discardEl.appendChild(el('span', 'jw-discard-label', tx('discard', 'Discard')));
    if (state.discardTop) {
      // What was discarded lies here face down: the back of the last item, on a
      // stack that thickens with the number of items.
      var isCard = state.discardTop.kind === 'card';
      var pile = el('span', 'jw-discard-pile ' + (isCard ? 'jw-discard-pile--card' : 'jw-discard-pile--tile jw-tile-back-art'));
      if (isCard) pile.style.backgroundImage = "url('" + state.discardTop.back + "')";
      pile.style.boxShadow = stackShadow(state.discardStack, CARD_EDGES);
      discardEl.appendChild(pile);
    }
    if (state.discard) discardEl.appendChild(el('span', 'jw-discard-count', String(state.discard)));
    discardEl.addEventListener('click', function () {
      if (amInspecting() || !state.discard || readOnly()) return; // while holding, the field's click drops the item here
      socket.emit('table-take-back', { roomCode: roomCode, fx: lastPointer.fx, fy: lastPointer.fy });
    });
    board.appendChild(discardEl);
  }

  // --- Countdown ------------------------------------------------------------
  // Black cards are set apart here as they are picked. The room's chosen one
  // (the fifth unless the organizer changed it) ends the game
  // (announced, never enforced: the group can agree to keep playing).
  function renderCountdown() {
    var cd = state.countdown || [];
    var end = state.countdownEnd || 5;
    var tray = el('div', 'jw-countdown' + (state.ended ? ' is-ended' : ''));
    tray.appendChild(el('div', 'jw-countdown-label', tx('countdown', 'Countdown')));
    tray.appendChild(el('div', 'jw-countdown-count', cd.length <= end ? (cd.length + ' / ' + end) : String(cd.length)));
    var stack = el('div', 'jw-countdown-stack');
    cd.forEach(function (face) {
      var c = buildCardNode(face);
      c.classList.add('jw-countdown-card');
      c.classList.remove('is-zoomable');
      c.addEventListener('click', function () { if (!amInspecting()) openFaceLightbox(face); });
      stack.appendChild(c);
    });
    tray.appendChild(stack);
    if (state.ended) tray.appendChild(el('div', 'jw-countdown-ended', tx('ended_short', 'The game has ended')));
    board.appendChild(tray);
  }

  function showEndNotice() {
    var back = el('div', 'jw-evpop-backdrop');
    var box = el('div', 'jw-evpop');
    var body = el('div', 'jw-evpop-body');
    body.appendChild(el('h3', 'jw-evpop-title', tx('end_title', 'The game ends')));
    body.appendChild(el('div', 'jw-evpop-pred', tx('end_body', 'The fifth Black card has been picked. You can add a last entry to your journal, or leave your story as it is. If everyone agrees, you can keep playing.')));
    var row = el('div', 'flex gap-2 mt-3');
    var sheet = el('button', 'btn btn-primary btn-sm', tx('end_sheet', 'Closing character sheet'));
    var ok = el('button', 'btn btn-ghost btn-sm', tx('end_ok', 'OK'));
    sheet.type = ok.type = 'button';
    function close() { if (back.parentNode) back.parentNode.removeChild(back); }
    ok.addEventListener('click', close);
    // The rules: after the game, each player can fill in the closing character sheet.
    sheet.addEventListener('click', function () { close(); document.dispatchEvent(new CustomEvent('jw-open-closing')); });
    back.addEventListener('click', function (ev) { if (ev.target === back) close(); });
    row.appendChild(sheet);
    row.appendChild(ok);
    body.appendChild(row);
    box.appendChild(body);
    back.appendChild(box);
    document.body.appendChild(back);
  }

  // --- Setup ----------------------------------------------------------------
  function renderSetupBanner() {
    if (!inSetup()) return;
    var banner = el('div', 'jw-setup-banner');
    var msg = tx('setup_intro', 'Setup: each player picks one tile and places it. The first tile is where the journey begins. Cards come after.');
    if (placedMySetupTile()) msg += ' ' + tx('setup_you_done', 'Your tile is placed.');
    banner.appendChild(el('span', 'jw-setup-msg', msg));
    if (isOrganizer) {
      var btn = el('button', 'btn btn-xs btn-primary', tx('setup_begin', 'Begin play'));
      btn.type = 'button';
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        socket.emit('table-setup-finish', { roomCode: roomCode });
      });
      banner.appendChild(btn);
    }
    field.appendChild(banner);
  }

  // Hover zoom (CSS, .jw-placed:hover): each placed face gets a transform-origin
  // that keeps its enlarged self inside the board, so a piece near an edge grows
  // inward instead of being cut off. Sizes are read in one pass, then written.
  var ZOOM = 2.6;
  board.style.setProperty('--jw-zoom', ZOOM);
  // Where to anchor the zoom of a face that starts at `start` and is `size` long,
  // so that the enlarged face stays within 0..max.
  function zoomOrigin(start, size, max) {
    var big = ZOOM * size;
    var bigStart = Math.min(Math.max(start + size / 2 - big / 2, 0), max - big);
    return (start - bigStart) / (ZOOM - 1);
  }
  // [face, x, y]: the zoom anchor of a node's face. The node is centred on its
  // spot (translate -50%), in board pixels.
  // Map nodes are measured in the view (minus the pan), so a tile at the edge of
  // the view grows inward too. The origin is relative to the face, so it holds.
  function zoomJob(node) {
    var face = node.querySelector('.jw-placed-card, .jw-placed-tile');
    if (!face) return null;
    var onMap = node.parentNode === map; // map nodes: measured as drawn in the view
    var k = onMap ? zoom : 1, px = onMap ? pan.x : 0, py = onMap ? pan.y : 0;
    var x = (node.offsetLeft - node.offsetWidth / 2 + face.offsetLeft - px) * k;
    var y = (node.offsetTop - node.offsetHeight / 2 + face.offsetTop - py) * k;
    return [face, zoomOrigin(x, face.offsetWidth * k, HUD.w) / k, zoomOrigin(y, face.offsetHeight * k, HUD.h) / k];
  }
  function aimZoom(job) { if (job) job[0].style.transformOrigin = job[1] + 'px ' + job[2] + 'px'; }
  function aimZooms() {
    var jobs = Array.prototype.map.call(map.querySelectorAll('.jw-placed'), zoomJob);
    jobs.forEach(aimZoom);
  }

  // The piece in my hand zooms the way a placed piece does under the pointer: it
  // is enlarged the moment I pick it, shrinks when I move it, and is enlarged
  // again whenever the pointer rests (REST_MS), so I can read it before placing
  // it. Only I see my piece enlarged. A piece already in my hand when the page
  // loads starts small.
  var REST_MS = 500;      // the same delay as the hover zoom (CSS)
  var REST_SLACK = 8;     // px the pointer may drift while "resting"
  var heldBefore = null;  // null until the first render
  var heldZoomed = false;
  var restTimer = null;
  var lastClient = null;  // the pointer, in window pixels
  var zoomedAt = null;    // where it was when the piece was enlarged
  // `animate`: the node was at normal size on screen, so let it grow or shrink.
  // Otherwise (a re-render made a new node) it must simply appear as it was.
  function showHeldZoom(animate) {
    var node = board.querySelector('.jw-held--mine');
    if (!node) return;
    if (!heldZoomed) { node.classList.remove('is-zoomed'); return; }
    if (animate) { aimZoom(zoomJob(node)); node.classList.add('is-zoomed'); } // sizes read first: the growth is drawn
    else { node.classList.add('is-zoomed'); aimZoom(zoomJob(node)); }
  }
  function setHeldZoom(on) {
    heldZoomed = on;
    zoomedAt = on ? lastClient : null;
    showHeldZoom(true);
  }
  function zoomHeld() { // from render(): the held node has just been rebuilt
    var holding = amInspecting();
    var justPicked = heldBefore === false && holding;
    heldBefore = holding;
    if (!holding) { heldZoomed = false; clearTimeout(restTimer); return; }
    if (justPicked) setHeldZoom(true); else showHeldZoom(false);
  }
  function heldMoved() { // from pointermove, while holding
    if (heldZoomed && zoomedAt && lastClient &&
        Math.abs(lastClient.x - zoomedAt.x) < REST_SLACK && Math.abs(lastClient.y - zoomedAt.y) < REST_SLACK) return;
    if (heldZoomed) setHeldZoom(false);
    clearTimeout(restTimer);
    restTimer = setTimeout(function () { if (amInspecting()) setHeldZoom(true); }, REST_MS);
  }

  // Held items: every picked-but-not-yet-placed card/tile, shown face up to the
  // whole table (nothing is hidden) with the holder's name. The local player's
  // item tracks their own cursor for zero lag; others sit at the last position
  // the server relayed (updated live by the 'table-pick-moved' event). Held nodes
  // are pointer-events:none so they never intercept the click that places them.
  function buildHeldNode(insp) {
    var mine = insp.by === myId;
    var node = el('div', 'jw-held' + (mine ? ' jw-held--mine' : ''));
    node.setAttribute('data-by', insp.by);
    node.appendChild(el('div', 'jw-held-label', mine ? tx('you', 'You') : (insp.byName || tx('someone', 'Someone'))));
    if (insp.face.kind === 'card') {
      var c = buildCardNode(insp.face);
      c.classList.add('jw-placed-card');
      c.classList.remove('is-zoomable');
      node.appendChild(c);
    } else {
      node.appendChild(buildTileImg(insp.face, 'jw-placed-tile'));
    }
    return node;
  }

  // Held items float on the board (above the rail and the discard space), but
  // their shared position is on the map: shown where that spot is in my view.
  function hudFromMap(fx, fy) {
    return { fx: (fx * BOARD.w - pan.x) * zoom / HUD.w, fy: (fy * BOARD.h - pan.y) * zoom / HUD.h };
  }
  function renderHeldItems() {
    (state.inspections || []).forEach(function (insp) {
      var node = buildHeldNode(insp);
      var mine = insp.by === myId;
      var pos = mine
        ? lastHudPointer
        : hudFromMap(insp.fx != null ? insp.fx : 0.5, insp.fy != null ? insp.fy : 0.5);
      placeAt(node, pos.fx, pos.fy);
      board.appendChild(node);
    });
  }

  // --- Actions --------------------------------------------------------------
  // The most recent pointer position over the field (as field fractions). A pick
  // seeds the held item here, and while holding, this is what we stream.
  var lastPointer = { fx: 0.5, fy: 0.5 };    // on the map (shared)
  var lastHudPointer = { fx: 0.5, fy: 0.5 }; // on the board (where my held item is drawn)

  // Throttle the held-item position stream so a fast mouse does not flood the
  // socket; always send a trailing update so the final resting spot is exact.
  var moveSentAt = 0;
  var moveTimer = null;
  var pendingMove = null;
  var MOVE_INTERVAL = 50; // ms => ~20 updates/s, under the server's per-event cap
  function flushMove() {
    moveTimer = null;
    if (!pendingMove) return;
    moveSentAt = Date.now();
    socket.emit('table-pick-move', { roomCode: roomCode, fx: pendingMove.fx, fy: pendingMove.fy });
    pendingMove = null;
  }
  function streamPickMove(fx, fy) {
    pendingMove = { fx: fx, fy: fy };
    var wait = MOVE_INTERVAL - (Date.now() - moveSentAt);
    if (wait <= 0) flushMove();
    else if (!moveTimer) moveTimer = setTimeout(flushMove, wait);
  }

  function tryPick(kind, pileId) {
    if (readOnly()) { readOnlyToast(); return; }
    if (amInspecting()) return; // must place the current pick first
    if (inSetup() && kind === 'card') { showToast(tx('setup_cards_locked', 'Cards come after setup: place a tile first.')); return; }
    if (placedMySetupTile()) { showToast(tx('setup_one_tile', 'You have placed your setup tile. Waiting for the others.')); return; }
    // Seed the held item at the cursor so it starts under the pointer for
    // everyone, including remote viewers, before the first move arrives.
    socket.emit('table-pick', {
      roomCode: roomCode, pileKind: kind, pileId: pileId,
      fx: lastPointer.fx, fy: lastPointer.fy,
    });
  }

  // Track the cursor; while holding a pick, make it follow and stream its
  // position so the whole table watches it move.
  function trackPointer(clientX, clientY) {
    lastPointer = fracFromClient(clientX, clientY, true);
    lastHudPointer = fracFromClient(clientX, clientY);
    lastClient = { x: clientX, y: clientY };
  }
  field.addEventListener('pointermove', function (e) {
    trackPointer(e.clientX, e.clientY);
    if (!amInspecting()) return;
    var mineNode = field.querySelector('.jw-held--mine');
    if (mineNode) placeAt(mineNode, lastHudPointer.fx, lastHudPointer.fy);
    heldMoved();
    hintDiscard(e.clientX, e.clientY);
    streamPickMove(lastPointer.fx, lastPointer.fy);
  });

  // Click the felt to drop the held item where the cursor is. Placed items are
  // click-through while placing (see .is-placing in CSS), so dropping onto an
  // existing tile is allowed and stacks it into a pile.
  field.addEventListener('click', function (e) {
    if (!amInspecting()) return;
    if (e.target.closest('.jw-tpile')) return; // not onto a face-down deck pile
    if (e.target.closest('.jw-pan')) return;
    var mine = state.inspections.filter(function (i) { return i.by === myId; })[0];
    if (!mine) return;
    // On the discard space the item leaves the game (a Black card never does:
    // it falls through and is set apart as usual).
    if (overDiscard(e.clientX, e.clientY) && mine.face.deckSlug !== 'countdown') {
      socket.emit('table-discard', { roomCode: roomCode });
      return;
    }
    // A blank tile is created before it is placed (the rules).
    if (mine.face.kind === 'tile' && mine.face.blank) { createBlank(); return; }
    var f = fracFromClient(e.clientX, e.clientY, true);
    if (mine.face.sticky) {
      // Over a tile where no piece stands, exactly on it.
      var under = nearestPlacedTile(f.fx, f.fy, fieldSize(), BOARD.cell * 0.6);
      var occupied = under && (state.pieces || []).some(function (p) { return p.on === under.id; });
      if (!under || occupied) { showToast(tx('sticky_where', 'Lay the sticky note over a tile where no piece stands.')); return; }
      socket.emit('table-place', { roomCode: roomCode, fx: under.fx, fy: under.fy });
      return;
    }
    var snapped = applySnap(mine.face.kind, f.fx, f.fy, e.altKey);
    socket.emit('table-place', { roomCode: roomCode, fx: snapped.fx, fy: snapped.fy });
  });

  // A remote player's held item moved: nudge just that floating node (no full
  // re-render). Our own item is driven locally by the pointer above.
  socket.on('table-pick-moved', function (d) {
    if (!d || d.roomCode !== roomCode || d.by === myId) return;
    var node = field.querySelector('.jw-held[data-by="' + d.by + '"]');
    if (node) { var h = hudFromMap(d.fx, d.fy); placeAt(node, h.fx, h.fy); }
  });

  // --- Drawing places ---------------------------------------------------------
  // A blank tile in hand is created (drawn or uploaded) before it is placed; the
  // pad opens by itself once per pick, and again on a click to place it.
  var padOpen = false;
  var offeredFor = null; // the pad already opened for the blank in hand
  function heldBlank() {
    var mine = state && (state.inspections || []).filter(function (i) { return i.by === myId; })[0];
    return mine && mine.face.kind === 'tile' && mine.face.blank ? mine : null;
  }
  function createBlank() {
    if (padOpen || !window.JWDrawPad) return;
    padOpen = true;
    window.JWDrawPad.open({
      kind: 'tile',
      title: tx('create_tile_title', 'Create this place'),
      hint: tx('create_tile_hint', 'You picked a blank tile. Draw the place, or upload a picture of it, before you place it.'),
    }).then(function (d) {
      padOpen = false;
      if (d && heldBlank()) socket.emit('table-create-tile', { roomCode: roomCode, drawingId: d.id });
    });
  }
  function offerToCreateBlank() {
    var mine = heldBlank();
    if (!mine) { offeredFor = null; return; }
    if (offeredFor) return; // once per pick
    offeredFor = true;
    createBlank();
  }
  function drawSticky() {
    if (padOpen || !window.JWDrawPad) return;
    if (readOnly()) { readOnlyToast(); return; }
    if (amInspecting()) { showToast(tx('place_first', 'Place what you hold first.')); return; }
    if (inSetup()) { showToast(tx('setup_cards_locked', 'Cards come after setup: place a tile first.')); return; }
    padOpen = true;
    window.JWDrawPad.open({
      kind: 'sticky',
      background: '#fde68a',
      title: tx('sticky_title', 'A new place on a sticky note'),
      hint: tx('sticky_help', 'Draw a new place on a sticky note and lay it over a tile where no piece stands.'),
    }).then(function (d) {
      padOpen = false;
      if (d) socket.emit('table-pick', { roomCode: roomCode, pileKind: 'sticky', drawingId: d.id, fx: lastPointer.fx, fy: lastPointer.fy });
    });
  }
  // A picture was approved or turned down: show what it is now.
  socket.on('drawing-reviewed', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    Array.prototype.forEach.call(document.querySelectorAll('img[src*="' + d.id + '"]'), function (img) {
      img.removeAttribute('srcset');
      img.src = img.src.split('?')[0] + '?r=' + Date.now();
    });
  });

  // Drag a placed item; a near-zero move is treated as a click (enlarge).
  function attachDrag(node, item) {
    node.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (readOnly()) { openFaceLightbox(item.face); return; }
      e.preventDefault();
      var startX = e.clientX, startY = e.clientY;
      var moved = false;
      var lastActSent = 0;
      dragging = true;
      node.classList.add('is-dragging');

      function onMove(ev) {
        if (!moved && (Math.abs(ev.clientX - startX) > 4 || Math.abs(ev.clientY - startY) > 4)) {
          moved = true;
          // The lifted tile is a single tile, not the pile: drop the pile edges
          // so the one left behind keeps reading as the stack.
          var t = node.querySelector('.jw-placed-tile');
          if (t) t.style.boxShadow = 'none';
          // A card leaves the rail while it is carried, to follow the pointer.
          if (node.classList.contains('jw-placed--rail')) {
            node.classList.remove('jw-placed--rail');
            board.appendChild(node);
          }
        }
        if (moved) {
          // Let the room watch this player rearrange (ephemeral presence line).
          var now = Date.now();
          if (now - lastActSent > 1500) {
            lastActSent = now;
            socket.emit('room-activity', { roomCode: roomCode, verb: 'moving', kind: item.kind });
          }
        }
        var f = fracFromClient(ev.clientX, ev.clientY, item.kind === 'tile');
        placeAt(node, f.fx, f.fy);
        hintDiscard(ev.clientX, ev.clientY);
      }
      function onUp(ev) {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        node.classList.remove('is-dragging');
        dragging = false;
        if (!moved) {
          openFaceLightbox(item.face);
        } else if (overDiscard(ev.clientX, ev.clientY)) {
          if ((state.pieces || []).some(function (p) { return p.on === item.id; })) {
            showToast(tx('discard_piece', 'A piece is standing on this tile. Move it first.'));
            pendingState = pendingState || state; // re-render: the tile goes back where it was
          } else {
            socket.emit('table-discard', { roomCode: roomCode, itemId: item.id });
          }
        } else if (item.kind === 'card') {
          pendingState = pendingState || state; // back into the rail
        } else {
          var f = fracFromClient(ev.clientX, ev.clientY, true);
          var snapped = applySnap(item.kind, f.fx, f.fy, ev.altKey, item.id);
          socket.emit('table-move', { roomCode: roomCode, itemId: item.id, fx: snapped.fx, fy: snapped.fy });
        }
        if (pendingState) { state = pendingState; pendingState = null; render(); }
      }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // --- Game Settings (organizer) + reshuffle consent ------------------------
  function byId(id) { return document.getElementById(id); }

  function showToast(msg) {
    var host = byId('journal-toast');
    if (!host) return;
    var t = el('div', 'alert bg-base-200 border border-archival-gold/30 text-sm shadow-lg mb-2', msg);
    host.classList.remove('hidden');
    host.appendChild(t);
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
      if (host.children.length === 0) host.classList.add('hidden');
    }, 4000);
  }

  // Edit Black Card Count: ask the server for the current config, then open the
  // modal prefilled. Saving sends the new count; the server adjusts the piles.
  var blackModal = byId('black-count-modal');
  var blackInput = byId('black-count-input');
  var blackMax = byId('black-count-max');
  var endInput = byId('countdown-end-input');
  var loadedCfg = null; // the config the modal was opened with
  if (byId('gs-black-count')) {
    byId('gs-black-count').addEventListener('click', function () {
      socket.emit('table-get-config', { roomCode: roomCode });
    });
  }
  socket.on('table-config', function (cfg) {
    if (!cfg || cfg.roomCode !== roomCode || !blackModal) return;
    if (blackInput) { blackInput.value = cfg.blackInPiles; blackInput.max = cfg.blackTotal; }
    if (blackMax) blackMax.textContent = tx('black_of_max', 'of {n} max', { n: cfg.blackTotal });
    loadedCfg = cfg;
    if (endInput) { endInput.value = cfg.countdownEnd; endInput.max = cfg.deckBlack; }
    if (byId('countdown-end-max')) byId('countdown-end-max').textContent = tx('black_of_max', 'of {n} max', { n: cfg.deckBlack });
    if (typeof blackModal.showModal === 'function' && !blackModal.open) blackModal.showModal();
  });
  if (byId('black-count-save')) {
    byId('black-count-save').addEventListener('click', function () {
      var n = parseInt(blackInput && blackInput.value, 10);
      if (isNaN(n) || n < 0) n = 0;
      // Send only what changed: setting the count deals the Black cards again.
      if (!loadedCfg || n !== loadedCfg.blackInPiles) socket.emit('table-set-black-count', { roomCode: roomCode, blackCount: n });
      var end = parseInt(endInput && endInput.value, 10);
      if (!isNaN(end) && (!loadedCfg || end !== loadedCfg.countdownEnd)) socket.emit('table-set-countdown-end', { roomCode: roomCode, countdownEnd: end });
      if (blackModal) blackModal.close();
    });
  }
  if (byId('black-count-cancel')) {
    byId('black-count-cancel').addEventListener('click', function () { if (blackModal) blackModal.close(); });
  }

  // Reshuffle: organizer requests it; everyone sees a 5s consent countdown and
  // any player may decline (abort), which cancels it for all.
  if (byId('gs-reshuffle')) {
    byId('gs-reshuffle').addEventListener('click', function () {
      socket.emit('table-reshuffle-request', { roomCode: roomCode });
    });
  }

  var reshuffleBanner = null;
  var reshuffleTick = null;
  function clearReshuffleBanner() {
    if (reshuffleTick) { clearInterval(reshuffleTick); reshuffleTick = null; }
    if (reshuffleBanner && reshuffleBanner.parentNode) reshuffleBanner.parentNode.removeChild(reshuffleBanner);
    reshuffleBanner = null;
  }
  socket.on('table-reshuffle-countdown', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    clearReshuffleBanner();
    var mine = d.by === myId;
    var remaining = d.seconds || 5;
    // Lives on <body> (not the field, which re-renders on every snapshot).
    reshuffleBanner = el('div', 'jw-reshuffle-banner');
    var msg = el('div', 'jw-reshuffle-msg');
    var counter = el('span', 'jw-reshuffle-count');
    var btn = el('button', 'btn btn-sm ' + (mine ? 'btn-ghost' : 'btn-error'));
    if (mine) {
      msg.textContent = tx('reshuffle_asking', 'Asking the other travellers to consent to a reshuffle. If anyone declines, it will not happen.') + ' ';
      btn.textContent = tx('reshuffle_cancel', 'Cancel');
    } else {
      msg.textContent = tx('reshuffle_wants', '{name} wants to reshuffle the deck.', { name: d.byName || tx('someone', 'Someone') }) + ' ';
      btn.textContent = tx('reshuffle_decline', 'Decline');
    }
    msg.appendChild(counter);
    btn.addEventListener('click', function () { socket.emit('table-reshuffle-abort', { roomCode: roomCode }); });
    reshuffleBanner.appendChild(msg);
    // My kept cards are my log: they stay unless I choose to shuffle them in.
    var kept = state && (state.placed || []).some(function (p) { return p.kind === 'card' && p.by === myId; });
    if (kept) {
      var ask = el('div', 'jw-reshuffle-ask');
      ask.appendChild(el('span', '', tx('reshuffle_keep_ask', 'The cards you kept stay in your row unless you shuffle them in.')));
      var choice = el('div', 'join');
      var keepBtn = el('button', 'btn btn-xs join-item btn-active', tx('reshuffle_keep_mine', 'Keep mine'));
      var addBtn = el('button', 'btn btn-xs join-item', tx('reshuffle_add_mine', 'Shuffle mine in'));
      [[keepBtn, false], [addBtn, true]].forEach(function (pair) {
        pair[0].type = 'button';
        pair[0].setAttribute('aria-pressed', pair[1] ? 'false' : 'true');
        pair[0].addEventListener('click', function () {
          socket.emit('table-reshuffle-keep', { roomCode: roomCode, add: pair[1] });
          keepBtn.classList.toggle('btn-active', !pair[1]); keepBtn.setAttribute('aria-pressed', String(!pair[1]));
          addBtn.classList.toggle('btn-active', pair[1]); addBtn.setAttribute('aria-pressed', String(pair[1]));
        });
        choice.appendChild(pair[0]);
      });
      ask.appendChild(choice);
      reshuffleBanner.appendChild(ask);
    }
    // A player with kept cards answers for their own cards only: no Decline, so
    // keeping them never reads as stopping the reshuffle. The organizer keeps Cancel.
    if (mine || !kept) reshuffleBanner.appendChild(btn);
    document.body.appendChild(reshuffleBanner);
    function paint() { counter.textContent = '(' + Math.max(0, remaining) + ')'; }
    paint();
    reshuffleTick = setInterval(function () {
      remaining -= 1; paint();
      if (remaining <= 0) { clearInterval(reshuffleTick); reshuffleTick = null; }
    }, 1000);
  });
  socket.on('table-reshuffle-aborted', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    clearReshuffleBanner();
    showToast(tx('reshuffle_declined', '{name} declined the reshuffle.', { name: d.byName || tx('someone', 'Someone') }));
  });
  socket.on('table-reshuffled', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    clearReshuffleBanner();
    showToast(tx('reshuffled', '{name} reshuffled the deck.', { name: d.byName || tx('someone', 'Someone') }));
  });

  // The fifth Black card was set apart, and setup finished.
  socket.on('table-ended', function (d) {
    if (d && d.roomCode === roomCode) showEndNotice();
  });
  socket.on('table-setup-done', function (d) {
    if (d && d.roomCode === roomCode) showToast(tx('setup_done', 'The map is ready. The journey begins.'));
  });

  // --- Activity bar ---------------------------------------------------------
  // A bottom bar: what other players are actively doing (one line each) or the
  // last completed action, expandable into a timestamped history. All text is
  // localized per viewer via DATA.i18n.activity (gender-neutral, name-free
  // predicates), with the server's English short/long as the fallback.
  var ACT = (DATA.i18n && DATA.i18n.activity) || {};
  var activityHost = document.getElementById('room-activity-lines');
  var logEntries = [];          // completed events, newest first
  var transientActs = {};       // userId -> { verb, kind, name, until } (moving/writing)
  var evPopEl = null;           // the open detail-popup element, or null
  var evPopBody = null;         // its content container (re-filled on prev/next)
  var evPopId = null;           // id of the log entry the popup is showing, kept
                                // stable as new events unshift onto logEntries
  var TRANSIENT_TTL = 4000;     // ms an unrefreshed moving/writing line survives

  function tstr(key, vars) {
    var s = ACT[key];
    if (typeof s !== 'string') return '';
    if (vars) Object.keys(vars).forEach(function (k) { s = s.replace('{' + k + '}', vars[k]); });
    return s;
  }
  function nounFor(detail) {
    if (!detail || detail.kind === 'card') return tstr('noun_card');
    return detail.blank ? tstr('noun_blank_tile') : tstr('noun_tile');
  }
  // Localize a predicate key, falling back to the server's English `short` (a
  // complete, name-free sentence) when the active locale is missing the key, so a
  // gap shows clean English rather than a bare name with no verb. The gap is
  // reported once so the missing string, or a new event's case, gets added.
  var warnedPredKeys = {};
  function pred(key, vars, e) {
    var s = tstr(key, vars);
    if (s) return s;
    if (!warnedPredKeys[key] && window.console && console.warn) {
      warnedPredKeys[key] = true;
      console.warn('[activity] missing i18n key "' + key + '"; using English fallback');
    }
    return (e && e.short) || '';
  }
  // Localized past-tense predicate for a completed event; English short as fallback.
  function entryPredicate(e) {
    var d = e.detail || {};
    var noun = nounFor(d);
    switch (e.eventType) {
      case 'pick_card': case 'pick_tile': return pred('did_pick', { noun: noun }, e);
      case 'place_card': case 'place_tile': return pred('did_place', { noun: noun }, e);
      case 'move_card': case 'move_tile': return pred('did_move', { noun: noun }, e);
      case 'return_card': case 'return_tile': return pred('did_return', { noun: noun }, e);
      case 'discard_card': case 'discard_tile': return pred('did_discard', { noun: noun }, e);
      case 'take_back_card': case 'take_back_tile': return pred('did_take_back', { noun: noun }, e);
      case 'draw_blank_tile': return pred('did_draw_blank', null, e);
      case 'draw_placed_tile': return pred('did_draw_placed', null, e);
      case 'set_apart': return pred(d.ends ? 'did_end' : 'did_set_apart', null, e);
      case 'move_piece': return pred('did_move_piece', null, e);
      case 'setup_done': return pred('did_setup_done', null, e);
      case 'reshuffle': return pred('did_reshuffle', null, e);
      case 'reshuffle_declined': return pred('did_reshuffle_declined', null, e);
      case 'countdown_end': return pred('did_countdown_end', { n: (d.count != null ? d.count : '') }, e);
      case 'black_count': return pred('did_black_count', { n: (d.count != null ? d.count : '') }, e);
      case 'journal_write': return pred('did_journal', null, e);
      case 'join': return pred('did_join', null, e);
      case 'leave': return pred('did_leave', null, e);
      case 'chat': return pred('did_chat', null, e);
      case 'ban': return pred('did_ban', null, e);
      default: return e.short || '';
    }
  }
  function holdPredicate(face) {
    if (!face) return '';
    if (face.kind === 'card') return tstr('doing_ponder', { noun: tstr('noun_card') });
    if (face.blank) return tstr('doing_draw_blank');
    return tstr('doing_place', { noun: tstr('noun_tile') });
  }
  function transientPredicate(t) {
    if (t.verb === 'writing') return tstr('doing_write');
    if (t.verb === 'moving') return tstr('doing_move', { noun: (t.kind === 'card' ? tstr('noun_card') : tstr('noun_tile')) });
    return '';
  }
  function composeLine(name, pred) {
    if (!pred) return name;
    return (ACT.line || '{name} {pred}').replace('{name}', name).replace('{pred}', pred);
  }
  function relTime(createdAt) {
    var t = new Date(createdAt).getTime();
    if (!t) return '';
    var s = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (s < 5) return tstr('ago_now') || 'just now';
    if (s < 60) return tstr('ago_s', { n: s });
    var m = Math.floor(s / 60);
    if (m < 60) return tstr('ago_m', { n: m });
    return tstr('ago_h', { n: Math.floor(m / 60) });
  }

  // Active "doing" lines, for OTHER players only (you see your own held item on
  // your cursor, your own journal editor, your own drag).
  function activeLines() {
    var byUser = {};
    (state && state.inspections ? state.inspections : []).forEach(function (insp) {
      if (insp.by === myId) return;
      byUser[insp.by] = { name: insp.byName || tx('someone', 'Someone'), pred: holdPredicate(insp.face) };
    });
    var now = Date.now();
    Object.keys(transientActs).forEach(function (uid) {
      var t = transientActs[uid];
      if (t.until < now || byUser[uid]) return; // a hold outranks moving/writing
      byUser[uid] = { name: t.name || tx('someone', 'Someone'), pred: transientPredicate(t) };
    });
    return Object.keys(byUser).map(function (uid) { return byUser[uid]; }).filter(function (l) { return l.pred; });
  }
  function pruneTransient() {
    var now = Date.now(), changed = false;
    Object.keys(transientActs).forEach(function (uid) {
      if (transientActs[uid].until < now) { delete transientActs[uid]; changed = true; }
    });
    return changed;
  }

  // The bottom bar's text: what is happening now, or else the latest action. The
  // history lives in the chat panel's feed (room-chat.js), which the bar opens.
  function renderActivity() {
    if (!activityHost) return;
    var lines = activeLines();
    activityHost.innerHTML = '';
    if (lines.length) {
      lines.forEach(function (l) { activityHost.appendChild(el('div', 'jw-activity-line jw-activity-live', composeLine(l.name, l.pred))); });
    } else if (logEntries.length) {
      var last = logEntries[0];
      activityHost.appendChild(el('div', 'jw-activity-line', composeLine(last.characterName || tx('someone', 'Someone'), entryPredicate(last))));
    }
  }

  // Detail popup for a log entry, styled like the shared lightbox: a dark box on a
  // dimmed backdrop, a circular close, and prev/next through the history. Shows a
  // title, the time (at the top), who, what, and a small card/tile preview.
  function showEventDetail(index) {
    closeEventDetail();
    evPopId = (logEntries[index] && logEntries[index].id) || null;
    var back = el('div', 'jw-evpop-backdrop');
    var box = el('div', 'jw-evpop');
    var close = el('button', 'jw-evpop-close', '×');
    close.type = 'button'; close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', function (ev) { ev.stopPropagation(); closeEventDetail(); });
    var prev = el('button', 'jw-evpop-nav jw-evpop-prev', '‹');
    var next = el('button', 'jw-evpop-nav jw-evpop-next', '›');
    prev.type = 'button'; next.type = 'button';
    prev.setAttribute('aria-label', 'Previous'); next.setAttribute('aria-label', 'Next');
    prev.addEventListener('click', function (ev) { ev.stopPropagation(); navEvPop(-1); });
    next.addEventListener('click', function (ev) { ev.stopPropagation(); navEvPop(1); });
    if (logEntries.length <= 1) { prev.style.display = 'none'; next.style.display = 'none'; }
    var body = el('div', 'jw-evpop-body');
    box.appendChild(close); box.appendChild(prev); box.appendChild(next); box.appendChild(body);
    back.appendChild(box);
    back.addEventListener('click', function (ev) { if (ev.target === back) { ev.stopPropagation(); closeEventDetail(); } });
    document.body.appendChild(back);
    evPopEl = back; evPopBody = body;
    renderEvPop();
  }
  // The popup follows a stable entry id, not a position: a new event unshifts onto
  // logEntries and shifts every index, but the id keeps pointing at the same event.
  function evPopCurrentIndex() {
    for (var i = 0; i < logEntries.length; i++) {
      if (logEntries[i].id === evPopId) return i;
    }
    return -1;
  }
  function renderEvPop() {
    if (!evPopBody) return;
    var e = logEntries[evPopCurrentIndex()];
    if (!e) { closeEventDetail(); return; }
    evPopBody.innerHTML = '';
    evPopBody.appendChild(el('h3', 'jw-evpop-title', ACT.title || 'Activity'));
    var when = '';
    try { when = new Date(e.createdAt).toLocaleString(); } catch (err) { when = relTime(e.createdAt); }
    evPopBody.appendChild(el('div', 'jw-evpop-when', when));
    evPopBody.appendChild(el('div', 'jw-evpop-who', e.characterName || tx('someone', 'Someone')));
    evPopBody.appendChild(el('div', 'jw-evpop-pred', entryPredicate(e)));
    var d = e.detail || {};
    if (d.image) {
      var img = document.createElement('img');
      img.className = 'jw-evpop-img';
      img.src = d.image;
      img.alt = d.kind === 'card' ? 'Card' : 'Tile';
      evPopBody.appendChild(img);
    }
  }
  function navEvPop(dir) {
    if (!logEntries.length) return;
    var idx = evPopCurrentIndex();
    if (idx < 0) idx = 0; // the shown entry aged out of the capped history
    idx = (idx + dir + logEntries.length) % logEntries.length;
    evPopId = logEntries[idx].id;
    renderEvPop();
  }
  function closeEventDetail() {
    if (evPopEl && evPopEl.parentNode) evPopEl.parentNode.removeChild(evPopEl);
    evPopEl = null; evPopBody = null;
  }

  // Escape, or a right-click on the table, puts the piece in my hand back where
  // it came from. Not while a popup or the large view is open (Escape closes
  // those) and not while typing.
  function putBackHeld() {
    if (amInspecting()) socket.emit('table-put-back', { roomCode: roomCode });
  }
  field.addEventListener('contextmenu', function (e) {
    if (!amInspecting()) return;
    e.preventDefault();
    putBackHeld();
  });
  document.addEventListener('keydown', function (e) {
    var lb = document.getElementById('lightbox');
    var typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    var dialogOpen = !!document.querySelector('dialog[open]'); // Escape closes the dialog, not the pick
    if (e.key === 'Escape' && !evPopEl && !typing && !dialogOpen && !(lb && lb.classList.contains('active'))) putBackHeld();
    if (evPopEl) {
      if (e.key === 'Escape') closeEventDetail();
      else if (e.key === 'ArrowLeft') navEvPop(-1);
      else if (e.key === 'ArrowRight') navEvPop(1);
    }
  });

  // The chat panel shows the log as terse lines among the messages. It gets them
  // through DOM events, already localized, so it needs to know nothing of the log.
  function feedLine(e) {
    return { id: e.id, name: e.characterName || tx('someone', 'Someone'), text: entryPredicate(e), at: e.createdAt };
  }
  function sendToFeed(entries, reset) {
    document.dispatchEvent(new CustomEvent('jw-log', { detail: { reset: reset, entries: entries.map(feedLine) } }));
  }
  // A click on a log line in the feed opens its detail (who, when, which card).
  document.addEventListener('jw-log-open', function (ev) {
    for (var i = 0; i < logEntries.length; i++) {
      if (logEntries[i].id === ev.detail.id) { showEventDetail(i); return; }
    }
  });

  socket.on('room-log', function (d) {
    if (!d || d.roomCode !== roomCode) return;
    logEntries = (d.entries || []).slice(0, 100);
    sendToFeed(logEntries.slice().reverse(), true); // oldest first
    renderActivity();
  });
  socket.on('room-log-entry', function (d) {
    if (!d || !d.entry) return;
    logEntries.unshift(d.entry);
    if (logEntries.length > 100) logEntries.length = 100;
    sendToFeed([d.entry], false);
    renderActivity();
  });
  socket.on('room-activity', function (d) {
    if (!d || d.roomCode !== roomCode || d.by === myId) return;
    if (d.verb !== 'moving' && d.verb !== 'writing') return;
    transientActs[d.by] = { verb: d.verb, kind: d.kind, name: d.byName, until: Date.now() + TRANSIENT_TTL };
    renderActivity();
  });
  setInterval(function () { if (pruneTransient()) renderActivity(); }, 1000);

  // --- Sync -----------------------------------------------------------------
  socket.on('table-snapshot', function (snap) {
    if (!snap || snap.roomCode !== roomCode) return;
    state = snap;
    if (snap.board && (snap.board.w !== BOARD.w || snap.board.h !== BOARD.h || snap.board.cell !== BOARD.cell)) {
      BOARD = snap.board;
      fitBoard();
    }
    render();
    renderActivity();
  });

  function isJourney() {
    var m = document.querySelector('main');
    return m && m.classList.contains('phase-journey');
  }
  function requestSync() {
    if (isJourney()) socket.emit('table-sync', { roomCode: roomCode });
  }

  // Sync now if the page already loaded into JOURNEY, and again whenever the
  // game starts. A small delay lets the phase classes settle first.
  requestSync();
  socket.on('connect', requestSync);
  socket.on('game-started', function (d) {
    if (d && d.roomCode === roomCode) setTimeout(requestSync, 80);
  });
})();
