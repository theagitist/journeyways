/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Server-authoritative state for a room's shared game table. Held in memory
 * per room (like presence.js) as the source of truth, and mirrored to the DB
 * (rooms.current_state.table) after every mutation, so a server restart
 * rehydrates the table from the mirror instead of resetting it (see getOrSeed
 * and persist below). The hidden pile order stays server-side only: clients
 * never receive the order of cards under a pile, nor a raw pile count. They get
 * the top card's deck back and a coarse thickness level, plus the placed items
 * and current inspections.
 *
 * Cards are shuffled together (mixed decks) into a few uneven piles, each shown
 * face down as the deck design of whatever card is currently on top. Tiles are
 * shuffled into a few piles with a shared painted back. Nothing is pre-placed:
 * the first tile a player places is the journey's origin. A player picks the
 * top of a pile, which everyone then sees face up for inspection; the picker
 * places it anywhere on the table.
 *
 * Three rules of the board game live here too, all kept loose (nothing locks):
 *  - Setup: each player places one tile before cards can be picked; a blank tile
 *    picked during setup goes back into its pile. An organizer can end setup early.
 *  - Playing pieces: one per player, standing on a placed tile (they all start on
 *    the first tile). The owner moves it; distance is not enforced.
 *  - Countdown: a picked Black card is set apart instead of placed. The fifth one
 *    marks the end of the game (announced, never enforced).
 */
const cardController = require('../controllers/cardController.js');
const tileController = require('../controllers/tileController.js');
const roomModel = require('../models/roomModel.js');
const { logger } = require('../config/logger.js');

// roomCode -> table state. Full state including hidden pile order; only the
// sanitized snapshot() leaves this module.
const tables = new Map();

// The game ends when this many Countdown (black) cards have been set apart.
const COUNTDOWN_END = 5; // the default; a room may set another number (tableConfig.countdownEnd)

/** The Black card that ends the game: 1 .. all the Black cards in the deck. */
function clampEnd(n, blackTotal) {
  const v = Math.round(Number(n));
  if (n == null || !Number.isFinite(v)) return COUNTDOWN_END;
  return Math.max(1, Math.min(blackTotal || COUNTDOWN_END, v));
}

// The table is one fixed logical board that every client scales to fit its own
// screen. Positions are fractions of this board, so a spot means the same place
// (and tiles keep the same spacing) whatever the size of a player's window.
// The board is the map of tiles: twice the screen's 1440x810 each way, and each
// player scrolls their own view of it. `cell` is the tile grid step: a placed
// tile (130px) plus a small gap.
const BOARD = { w: 2880, h: 1620, cell: 136 };
const BOARD_V = 3;
// Boards of older saves, to carry their tiles over (no boardV: tiles snapped to
// whichever window placed them, read as a 1440x810 board).
const OLD_BOARDS = {
  none: { w: 1440, h: 810, cell: BOARD.cell },
  1: { w: 1440, h: 810, cell: 106.8 },
  2: { w: 1440, h: 810, cell: 136 },
};

/** The nearest tile grid cell (the grid is centred on the board). */
function snapToGrid(fx, fy) {
  const stepX = BOARD.cell / BOARD.w;
  const stepY = BOARD.cell / BOARD.h;
  return {
    fx: clamp01(0.5 + Math.round((fx - 0.5) / stepX) * stepX),
    fy: clamp01(0.5 + Math.round((fy - 0.5) / stepY) * stepY),
  };
}

/** Fisher-Yates shuffle in place. Server-side runtime, Math.random is fine. */
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}

function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Splits units into `k` piles of deliberately uneven size. Random assignment
 * gives a natural spread; any pile left empty steals one unit from the largest
 * so every pile has at least one card.
 */
function partition(units, k) {
  const piles = Array.from({ length: k }, () => []);
  for (const u of units) piles[Math.floor(Math.random() * k)].push(u);
  for (const p of piles) {
    if (p.length === 0) {
      let largest = piles[0];
      for (const q of piles) if (q.length > largest.length) largest = q;
      if (largest.length > 1) p.push(largest.pop());
    }
  }
  return piles;
}

/** Expands a printed component by its copy count (0 or 1 = a single unit). */
function copiesOf(n) {
  return n && n > 0 ? n : 1;
}

/** Deck-back image (small) for a card slug, matching cardController.backVariants. */
function backFromSlug(slug) {
  return `/img/cards/backs/back-${slug}-300.webp`;
}

/**
 * Partitions units into prefix-labelled piles of uneven size, optionally keeping
 * black cards off the tops, and returns the piles plus the thickness divisor that
 * maps the largest pile near the top of the 1..8 stack range.
 */
function makePiles(units, prefix, minK, maxK, sink) {
  const k = Math.max(minK, Math.min(maxK, randInt(minK, maxK)));
  const piles = partition(units, k).map((u, i) => ({ id: prefix + i, units: u }));
  if (sink) piles.forEach(sinkBlackFromTop);
  const max = piles.reduce((m, p) => Math.max(m, p.units.length), 1);
  return { piles, divisor: Math.max(1, Math.ceil(max / 8)) };
}

/** A Countdown (black) card: its face is the only one we keep off pile tops. */
function isBlackUnit(u) {
  return !!(u && u.face && u.face.deckSlug === 'countdown');
}

/**
 * Countdown (black) cards must never sit on top of a pile (the face-down top is
 * what players see). If the top is black, bring the topmost non-black card up to
 * the top and drop the black into the bottom 66% of the pile. One pass surfaces
 * a non-black whenever the pile has any (even if it sat at the very bottom); an
 * all-black pile is left unchanged (the rule is then impossible). The pile's top
 * is its LAST element (what pick() pops).
 * @param {{units: object[]}} pile
 */
function sinkBlackFromTop(pile) {
  const u = pile && pile.units;
  if (!u || u.length < 2) return;
  if (!isBlackUnit(u[u.length - 1])) return; // top already fine

  let j = -1; // index of the topmost non-black card
  for (let i = u.length - 2; i >= 0; i--) {
    if (!isBlackUnit(u[i])) { j = i; break; }
  }
  if (j === -1) return; // all black; unavoidable

  const black = u.pop();          // remove the black from the top
  const nonBlack = u.splice(j, 1)[0]; // lift the topmost non-black ...
  u.push(nonBlack);               // ... onto the top
  const n = u.length;
  const maxIdx = Math.max(0, Math.floor(n * 0.66)); // bottom-66% upper bound
  u.splice(Math.floor(Math.random() * (maxIdx + 1)), 0, black);
}

/** Coarse thickness level for a pile, so the raw count never reaches a client. */
function stackLevel(count, per) {
  if (count <= 0) return 0;
  return Math.max(1, Math.min(8, Math.ceil(count / per)));
}

/**
 * Builds the inspection face for a card from its DB row and parent deck.
 * Shared by buildUnits and buildBlackUnits so the face shape stays in one place.
 */
function cardFaceFromRow(c, deck) {
  return {
    kind: 'card',
    number: c.card_number || '',
    title: c.title || '',
    content: c.content || '',
    image: c.img || null,
    alt: c.alt || '',
    color: deck.color,
    deckSlug: deck.slug,
    deckType: deck.type,
    isText: !c.img,
    author: c.show_author ? (c.author_name || '') : '',
  };
}

/**
 * Builds the flat, shuffled unit lists for a room from the live DB data. Each
 * card unit carries the front face (for inspection) and its deck back (shown on
 * top of a pile). Tile units carry the front face; the back is the one shared
 * painted tile back, rendered in CSS.
 *
 * The number of Countdown (black) cards included is per-table: `blackCount` is
 * clamped to [0, total black cards in the deck]; `null`/undefined means all of
 * them (the default). The chosen subset is random.
 * @param {string} lng
 * @param {number|null} blackCount
 */
async function buildUnits(lng, blackCount) {
  const { decks } = await cardController.buildDecks(lng);
  const otherUnits = [];
  const blackUnits = [];
  for (const deck of decks) {
    for (const c of deck.cards) {
      const face = cardFaceFromRow(c, deck);
      const unit = { kind: 'card', face, back: deck.back ? deck.back.sm : null, color: deck.color };
      const bucket = deck.slug === 'countdown' ? blackUnits : otherUnits;
      for (let i = 0; i < copiesOf(c.copies); i++) bucket.push({ ...unit, face: { ...face } });
    }
  }

  // Include the requested number of black cards (default: all).
  const blackTotal = blackUnits.length;
  const blackUsed = (blackCount == null)
    ? blackTotal
    : Math.max(0, Math.min(blackTotal, Math.round(Number(blackCount) || 0)));
  const selectedBlack = shuffle(blackUnits).slice(0, blackUsed);
  const cardUnits = shuffle(otherUnits.concat(selectedBlack));

  const { tiles } = await tileController.buildTiles(lng);
  const tileUnits = [];
  let blankFace = null;
  // Every tile is equal: there is no dedicated start tile and nothing is
  // pre-placed. The first tile a player picks and places becomes the journey's
  // origin (the "first tile" the Homecoming card refers to), wherever it lands.
  for (const t of tiles) {
    const face = {
      kind: 'tile',
      number: t.tile_number || '',
      name: t.name || '',
      image: t.img || null,
      alt: t.alt || '',
      blank: !!t.blank,
    };
    if (face.blank) blankFace = { ...face }; // template for the infinite blanks
    for (let i = 0; i < copiesOf(t.copies); i++) tileUnits.push({ kind: 'tile', face: { ...face } });
  }
  // Fallback blank face if the deck somehow has no blank tile.
  if (!blankFace) blankFace = { kind: 'tile', number: '', name: 'Blank', image: null, blank: true };

  return { cardUnits, tileUnits: shuffle(tileUnits), blankFace, blackTotal, blackUsed };
}

/**
 * Brings a saved table's faces up to date with the game as it is now. A room
 * keeps the faces it was dealt, so a card or tile renamed or repainted since
 * then would show its old text and a picture that no longer exists. Matched by
 * number. A number that has left the game is taken out of the piles (it could
 * not be shown properly once picked); one already on the table stays as it is.
 */
async function refreshFaces(state, lng) {
  const { cardUnits, tileUnits, blankFace, blackTotal } = await buildUnits(lng, null);
  const cards = new Map(cardUnits.map((u) => [u.face.number, u]));
  const tiles = new Map(tileUnits.map((u) => [u.face.number, u]));
  const fresh = (face) => {
    if (!face || face.drawingId) return face; // a player's own drawing has no catalogue face
    const u = (face.kind === 'card' ? cards : tiles).get(face.number);
    return u ? { ...u.face } : face;
  };
  for (const p of state.cardPiles) {
    p.units = p.units.filter((u) => cards.has(u.face && u.face.number));
    for (const u of p.units) {
      const now = cards.get(u.face.number);
      u.face = { ...now.face }; u.back = now.back; u.color = now.color;
    }
    sinkBlackFromTop(p);
  }
  for (const p of state.tilePiles) {
    p.units = p.units.filter((u) => tiles.has(u.face && u.face.number));
    for (const u of p.units) u.face = fresh(u.face);
  }
  for (const item of state.placed) item.face = fresh(item.face);
  for (const insp of state.inspections.values()) insp.face = fresh(insp.face);
  for (const c of state.countdown) c.face = fresh(c.face);
  state.discard = state.discard.map(fresh);
  state.blankTileFace = { ...blankFace };
  state.blackTotal = blackTotal;
  state.blackUsed = state.cardPiles.reduce((n, p) => n + p.units.filter(isBlackUnit).length, 0);
}

/** All Countdown (black) card units in the deck, expanded by copies. */
async function buildBlackUnits(lng) {
  const { decks } = await cardController.buildDecks(lng);
  const units = [];
  for (const deck of decks) {
    if (deck.slug !== 'countdown') continue;
    for (const c of deck.cards) {
      const face = cardFaceFromRow(c, deck);
      const back = deck.back ? deck.back.sm : backFromSlug(deck.slug);
      for (let i = 0; i < copiesOf(c.copies); i++) units.push({ kind: 'card', face: { ...face }, back, color: deck.color });
    }
  }
  return units;
}

/**
 * Returns the room's table, seeding it on first use. Seeding shuffles the cards
 * into 3-6 uneven mixed piles and the tiles into 2-4 piles (nothing is
 * pre-placed). The number of Countdown (black) cards is per-table, read from
 * `current_state.tableConfig.blackCount` (0 .. all; default all when unset).
 * @param {string} roomCode
 * @param {string} lng - language for localized faces
 */
async function getOrSeed(roomCode, lng) {
  let state = tables.get(roomCode);
  if (state && state.seeded) return state;

  // Rehydrate the restart-durable mirror (current_state.table) if one exists,
  // so a server restart mid-game does not reshuffle the table.
  const room = await roomModel.findByRoomCode(roomCode);
  if (room && room.current_state && room.current_state.table) {
    state = deserialize(room.current_state.table);
    try {
      await refreshFaces(state, lng || 'en');
    } catch (err) {
      logger.error('Table face refresh failed', { roomCode, message: err.message });
    }
    tables.set(roomCode, state);
    return state;
  }

  const cfg = (room && room.current_state && room.current_state.tableConfig) || {};
  const blackCount = (cfg.blackCount == null) ? null : cfg.blackCount;
  const { cardUnits, tileUnits, blankFace, blackTotal, blackUsed } = await buildUnits(lng || 'en', blackCount);

  const card = makePiles(cardUnits, 'cp', 3, 6, true);  // keep black off the tops
  const tile = makePiles(tileUnits, 'tp', 2, 4, false);

  state = {
    seeded: true,
    cardPiles: card.piles,
    tilePiles: tile.piles,
    cardDivisor: card.divisor,
    tileDivisor: tile.divisor,
    blankTileFace: blankFace, // template for the infinite blanks once tiles run out
    placed: [],
    inspections: new Map(), // userId -> { face, by, byName }
    nextId: 1,
    blackTotal, // total black cards available in the deck
    blackUsed,  // how many were dealt into this table (per-table parameter)
    origin: null,    // id of the first placed tile (where every piece starts)
    pieces: {},      // userId -> { by, name, on: placed tile id | null, v }
    countdown: [],   // Black cards set apart, in the order they were picked
    countdownEnd: clampEnd(cfg.countdownEnd, blackTotal), // the Black card that ends the game
    ended: false,    // true once that Black card is set apart
    setup: { done: false, placedBy: [] }, // who has placed their setup tile
    discard: [],     // faces dropped in the discard space, last one on top
  };
  tables.set(roomCode, state);
  await roomModel.saveTableState(roomCode, serialize(state));
  return state;
}

/**
 * Flattens the in-memory state (including the hidden pile order and the
 * inspections Map) into a plain JSON-safe object for current_state.table.
 */
function serialize(state) {
  return {
    v: 1,
    boardV: BOARD_V, // positions are fractions of BOARD (tables without it are older)
    cardPiles: state.cardPiles,
    tilePiles: state.tilePiles,
    cardDivisor: state.cardDivisor,
    tileDivisor: state.tileDivisor,
    blankTileFace: state.blankTileFace,
    placed: state.placed,
    nextId: state.nextId,
    inspections: Array.from(state.inspections.entries()),
    blackTotal: state.blackTotal,
    blackUsed: state.blackUsed,
    origin: state.origin,
    pieces: state.pieces,
    countdown: state.countdown,
    countdownEnd: state.countdownEnd,
    ended: state.ended,
    setup: state.setup,
    discard: state.discard,
  };
}

/** Rebuilds in-memory state from a persisted blob (inverse of serialize). */
function deserialize(obj) {
  const placed = Array.isArray(obj.placed) ? obj.placed : [];
  // Tables saved before the fixed board: their tiles were snapped to the grid of
  // whichever window placed them, so they no longer line up. Put each on the
  // nearest cell of the board's grid (two that land on one cell become a pile).
  // Older saves: keep the map centred, scale it by the change in tile size, then
  // snap, so neighbours stay neighbours.
  if (obj.boardV !== BOARD_V) {
    const old = OLD_BOARDS[obj.boardV] || OLD_BOARDS.none;
    const k = BOARD.cell / old.cell;
    const kx = k * old.w / BOARD.w;
    const ky = k * old.h / BOARD.h;
    for (const p of placed) {
      if (p.kind === 'tile') Object.assign(p, snapToGrid(0.5 + (p.fx - 0.5) * kx, 0.5 + (p.fy - 0.5) * ky));
    }
  }
  // Tables saved before pieces and setup existed: the first placed tile is the
  // origin, and a table that already has tiles is past its setup.
  const firstTile = placed.find((p) => p.kind === 'tile');
  return {
    seeded: true,
    origin: obj.origin || (firstTile ? firstTile.id : null),
    pieces: (obj.pieces && typeof obj.pieces === 'object') ? obj.pieces : {},
    countdown: Array.isArray(obj.countdown) ? obj.countdown : [],
    countdownEnd: clampEnd(obj.countdownEnd, obj.blackTotal),
    ended: !!obj.ended,
    setup: (obj.setup && Array.isArray(obj.setup.placedBy))
      ? { done: !!obj.setup.done, placedBy: obj.setup.placedBy }
      : { done: !!firstTile, placedBy: [] },
    cardPiles: Array.isArray(obj.cardPiles) ? obj.cardPiles : [],
    tilePiles: Array.isArray(obj.tilePiles) ? obj.tilePiles : [],
    cardDivisor: obj.cardDivisor || 3,
    tileDivisor: obj.tileDivisor || 2,
    blankTileFace: obj.blankTileFace || null,
    placed,
    inspections: new Map(Array.isArray(obj.inspections) ? obj.inspections : []),
    nextId: obj.nextId || 1,
    blackTotal: obj.blackTotal,
    blackUsed: obj.blackUsed,
    discard: Array.isArray(obj.discard) ? obj.discard : [],
  };
}

/**
 * Writes the room's current in-memory table to its restart-durable mirror.
 * Memory stays the source of truth; this is eventual and best-effort. Callers
 * fire-and-forget after a mutation so it never blocks the broadcast.
 */
async function persist(roomCode) {
  const state = tables.get(roomCode);
  if (!state) return false;
  return roomModel.saveTableState(roomCode, serialize(state));
}

/** A unit rebuilt from a placed/inspected card face (its back follows its deck). */
function unitFromCardFace(face) {
  return { kind: 'card', face: { ...face }, back: backFromSlug(face.deckSlug), color: face.color };
}

/** True when every tile pile is empty (real tiles are used up). */
function tilesExhausted(state) {
  return state.tilePiles.every((p) => p.units.length === 0);
}

/**
 * Setup rule: a blank tile on top of a pile is put back lower in the same pile,
 * so the next tile comes up. Returns false when the pile holds nothing but blanks
 * (or nothing at all). The pile's top is its LAST element.
 */
function buryBlankTop(pile) {
  const u = pile.units;
  if (!u.some((t) => !t.face.blank)) return false;
  while (u[u.length - 1].face.blank) {
    const blank = u.pop();
    u.splice(Math.floor(Math.random() * u.length), 0, blank); // never back on top
  }
  return true;
}

/** A user picks the top unit of a pile. Returns the face, or a falsy value. */
function pick(roomCode, userId, userName, pileKind, pileId, fx, fy) {
  const state = tables.get(roomCode);
  if (!state) return false;
  // One inspection per player at a time: they must place before picking again.
  if (state.inspections.has(userId)) return false;
  // The pick is held on the picker's cursor; seed it at the position they picked
  // from so it starts in the right place for everyone (clamp01 falls back to
  // centre if the client sent nothing).
  const x = clamp01(fx);
  const y = clamp01(fy);

  // Setup: each player places one tile, and no cards are picked yet.
  const inSetup = !!(state.setup && !state.setup.done);
  if (inSetup && pileKind !== 'tile') return null;
  if (inSetup && state.setup.placedBy.includes(userId)) return null;

  if (pileKind === 'tile') {
    if (inSetup) {
      // A blank tile picked during setup goes back in the pile; pick again.
      if (pileId === 'blank' || tilesExhausted(state)) return null;
      const setupPile = state.tilePiles.find((p) => p.id === pileId);
      if (!setupPile || !buryBlankTop(setupPile)) return null;
    }
    // Once the real tiles run out, every further tile picked is a blank (an
    // infinite supply): the explicit 'blank' dispenser, or any pile when all are
    // empty. Players draw their own location on a blank.
    if (pileId === 'blank' || tilesExhausted(state)) {
      if (!state.blankTileFace) return null;
      const face = { ...state.blankTileFace };
      state.inspections.set(userId, { face, by: userId, byName: userName || '', fx: x, fy: y, from: { kind: 'supply' } });
      return face;
    }
    const pile = state.tilePiles.find((p) => p.id === pileId);
    if (!pile || pile.units.length === 0) return null;
    const face = pile.units.pop().face;
    state.inspections.set(userId, { face, by: userId, byName: userName || '', fx: x, fy: y, from: { kind: 'tile', pile: pileId } });
    return face;
  }

  const pile = state.cardPiles.find((p) => p.id === pileId);
  if (!pile || pile.units.length === 0) return null;
  const face = pile.units.pop().face;
  state.inspections.set(userId, { face, by: userId, byName: userName || '', fx: x, fy: y, from: { kind: 'card', pile: pileId } });
  sinkBlackFromTop(pile); // a pick exposes a new top; keep a black card from surfacing
  return face;
}

/** A tile face showing a player's drawing (a created blank, or a sticky note). */
function drawnFace(base, url, drawingId, extra) {
  return { ...base, kind: 'tile', image: { sm: url, md: url, full: url }, alt: '', blank: false, drawn: true, drawingId, ...extra };
}

/**
 * The player draws the blank tile they hold: the rules say a blank is created
 * before it is placed. Its blank face is remembered, so putting it back returns
 * a blank. Returns the new face, or null.
 */
function createTile(roomCode, userId, url, drawingId) {
  const state = tables.get(roomCode);
  const insp = state && state.inspections.get(userId);
  if (!insp || insp.face.kind !== 'tile' || !insp.face.blank) return null;
  insp.faceBefore = insp.face;
  insp.face = drawnFace(insp.face, url, drawingId);
  return insp.face;
}

/**
 * The player draws a new place on a sticky note (the second way to explore) and
 * holds it, to lay it over a tile on the map. Not during setup. Returns the face.
 */
function pickSticky(roomCode, userId, userName, url, drawingId, fx, fy) {
  const state = tables.get(roomCode);
  if (!state || state.inspections.has(userId) || !state.setup.done) return null;
  const face = drawnFace({ number: '', name: '' }, url, drawingId, { sticky: true });
  state.inspections.set(userId, { face, by: userId, byName: userName || '', fx: clamp01(fx), fy: clamp01(fy), from: { kind: 'sticky' } });
  return face;
}

/**
 * Updates the on-cursor position of a player's in-flight (picked but not yet
 * placed) item so everyone can watch it move. Ephemeral: callers relay it to the
 * room but do NOT persist (only the final placement is durable). Returns the
 * clamped { fx, fy } that was stored so callers relay sanitized coordinates, or
 * null when there is no such in-flight item.
 */
function moveInspection(roomCode, userId, fx, fy) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const insp = state.inspections.get(userId);
  if (!insp) return null;
  insp.fx = clamp01(fx);
  insp.fy = clamp01(fy);
  return { fx: insp.fx, fy: insp.fy };
}

/**
 * Sets the number of Countdown (black) cards in the piles (a per-table playtime
 * tweak). Clamped to [0, total black in the deck]. Removes the undrawn black from
 * the piles (keeping the non-black order), then deals `n` fresh black units into
 * the bottom 66% of random piles and re-sinks. Placed/inspected cards are not
 * touched. Async: it reads the black cards from the deck.
 */
async function setBlackCount(roomCode, lng, n) {
  const state = tables.get(roomCode);
  if (!state) return false;
  // Black cards already set apart stay apart; they are not dealt a second time.
  const apart = new Set(state.countdown.map((c) => c.face.number));
  const blackTemplates = (await buildBlackUnits(lng || 'en')).filter((u) => !apart.has(u.face.number));
  const total = blackTemplates.length + apart.size;
  const target = Math.max(0, Math.min(blackTemplates.length, Math.round(Number(n) || 0)));

  for (const pile of state.cardPiles) pile.units = pile.units.filter((u) => !isBlackUnit(u));
  const chosen = shuffle(blackTemplates).slice(0, target);
  for (const black of chosen) {
    const pile = state.cardPiles[Math.floor(Math.random() * state.cardPiles.length)];
    const m = pile.units.length;
    const maxIdx = Math.max(0, Math.floor(m * 0.66));
    pile.units.splice(Math.floor(Math.random() * (maxIdx + 1)), 0, black);
  }
  state.cardPiles.forEach(sinkBlackFromTop);
  const max = state.cardPiles.reduce((mx, p) => Math.max(mx, p.units.length), 1);
  state.cardDivisor = Math.max(1, Math.ceil(max / 8));
  state.blackTotal = total;
  state.blackUsed = target;
  return true;
}

/**
 * Reshuffles the cards (those in piles, being inspected, in the discard space,
 * and the kept cards of the players in `addIn`) into fresh piles. A player's
 * kept cards are their log: they stay unless that player chose to shuffle
 * them in (a Set of user ids; none by default). Tiles on the table and in the piles are
 * left as they are (no tile reshuffle), and so are the Black cards already set
 * apart (they keep counting the time). Clears card inspections so
 * picked-but-unplaced cards return to the deck. The discard space is emptied:
 * its cards rejoin the deck and its tiles go back into the tile piles. Returns true.
 */
function reshuffle(roomCode, addIn = new Set()) {
  const state = tables.get(roomCode);
  if (!state) return false;

  const units = [];
  for (const pile of state.cardPiles) for (const u of pile.units) units.push(u);

  const keepPlaced = [];
  for (const item of state.placed) {
    if (item.kind === 'card' && addIn.has(item.by)) units.push(unitFromCardFace(item.face));
    else keepPlaced.push(item);
  }
  state.placed = keepPlaced;

  for (const [uid, insp] of Array.from(state.inspections.entries())) {
    if (insp.face.kind === 'card') { units.push(unitFromCardFace(insp.face)); state.inspections.delete(uid); }
  }

  for (const face of state.discard) {
    if (face.kind === 'card') { units.push(unitFromCardFace(face)); continue; }
    if (face.sticky) continue; // a sticky note is made for the map, not dealt again
    const pile = state.tilePiles[Math.floor(Math.random() * state.tilePiles.length)];
    if (pile) pile.units.splice(Math.floor(Math.random() * (pile.units.length + 1)), 0, { kind: 'tile', face });
  }
  state.discard = [];

  const card = makePiles(shuffle(units), 'cp', 3, 6, true);
  state.cardPiles = card.piles;
  state.cardDivisor = card.divisor;
  state.blackUsed = units.filter(isBlackUnit).length;
  return true;
}

/**
 * Sets which Black card ends the game (1 .. all the Black cards in the deck).
 * Raising it past the cards already set apart reopens a game that had ended.
 */
/** True when this player has kept cards on the table (their row). */
function hasKeptCards(roomCode, userId) {
  const state = tables.get(roomCode);
  return !!state && state.placed.some((p) => p.kind === 'card' && p.by === userId);
}

function setCountdownEnd(roomCode, n) {
  const state = tables.get(roomCode);
  if (!state || !Number.isFinite(Number(n))) return false;
  state.countdownEnd = clampEnd(n, state.blackTotal);
  if (state.countdown.length < state.countdownEnd) state.ended = false;
  return true;
}

/** Organizer-only config readout: total black available and how many are in piles. */
function getConfig(roomCode) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const blackInPiles = state.cardPiles.reduce((n, p) => n + p.units.filter(isBlackUnit).length, 0);
  // Black cards already set apart cannot be dealt again, so they leave the maximum.
  return {
    blackTotal: Math.max(0, (state.blackTotal || 0) - state.countdown.length),
    blackInPiles,
    countdownEnd: state.countdownEnd,
    deckBlack: state.blackTotal || 0, // the most the end can be set to
  };
}

/**
 * The picker places their inspected unit on the table at fractional coords.
 * Returns the placed item's face + position (and whether it landed on an existing
 * tile, forming a pile) for the activity log, or null if there was nothing to place.
 */
function place(roomCode, userId, fx, fy) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const insp = state.inspections.get(userId);
  if (!insp) return null;
  // A sticky note goes over a tile with no piece on it (the rules), exactly.
  if (insp.face.sticky) {
    const under = state.placed.filter((p) => p.kind === 'tile' && p.fx === clamp01(fx) && p.fy === clamp01(fy)).pop();
    if (!under || Object.values(state.pieces).some((p) => p.on === under.id)) return null;
  }
  state.inspections.delete(userId);

  // A Black (Countdown) card is set apart, not placed. The room's
  // countdownEnd-th one marks the end of the game; `ends` is true only for that
  // card. Nothing locks afterwards: the group may keep playing.
  if (insp.face.kind === 'card' && insp.face.deckSlug === 'countdown') {
    state.countdown.push({ face: insp.face, by: userId });
    const count = state.countdown.length;
    const ends = count >= state.countdownEnd && !state.ended;
    if (ends) state.ended = true;
    return { face: insp.face, setApart: true, count, ends };
  }

  const x = clamp01(fx);
  const y = clamp01(fy);
  const stackedOnto = state.placed.some((p) => p.kind === 'tile' && p.fx === x && p.fy === y);
  const item = {
    id: 'pl' + state.nextId++,
    kind: insp.face.kind,
    face: insp.face,
    fx: x,
    fy: y,
    by: userId,
  };
  state.placed.push(item);
  if (item.kind === 'tile') {
    if (!state.origin) {
      // The first tile: every piece waiting for it now stands here.
      state.origin = item.id;
      for (const p of Object.values(state.pieces)) if (!p.on) p.on = item.id;
    }
    if (!state.setup.done && !state.setup.placedBy.includes(userId)) state.setup.placedBy.push(userId);
  }
  return { face: insp.face, fx: x, fy: y, stackedOnto };
}

/**
 * Ends setup once every required player has placed a tile. `requiredIds` is the
 * list of players currently in the room (the caller knows presence; this module
 * does not). Returns true only on the transition to done.
 */
function checkSetup(roomCode, requiredIds) {
  const state = tables.get(roomCode);
  if (!state || state.setup.done || state.setup.placedBy.length === 0) return false;
  if (!requiredIds.every((id) => state.setup.placedBy.includes(id))) return false;
  state.setup.done = true;
  return true;
}

/** An organizer ends setup early. Returns true only on the transition to done. */
function finishSetup(roomCode) {
  const state = tables.get(roomCode);
  if (!state || state.setup.done) return false;
  state.setup.done = true;
  return true;
}

/**
 * Makes sure a player has a playing piece, standing on the first tile (or waiting
 * for it), and keeps the piece's character name current. Returns true if anything
 * changed, so the caller knows to broadcast.
 */
function ensurePiece(roomCode, userId, name) {
  const state = tables.get(roomCode);
  if (!state) return false;
  const p = state.pieces[userId];
  if (!p) {
    state.pieces[userId] = { by: userId, name: name || '', on: state.origin || null, v: 1 };
    return true;
  }
  if (name != null && p.name !== name) { p.name = name; return true; }
  return false;
}

/**
 * A player moves their own piece onto a placed tile. Distance is not enforced
 * (the rules say one or two spaces; the table stays loose). Returns the tile's
 * face for the activity log, or null if nothing moved.
 */
function movePiece(roomCode, userId, tileId) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const p = state.pieces[userId];
  if (!p || p.on === tileId) return null;
  const tile = state.placed.find((i) => i.id === tileId && i.kind === 'tile');
  if (!tile) return null;
  p.on = tileId;
  return { face: tile.face };
}

/**
 * The player saved their character: update the piece's character name and/or its
 * picture version (`v`, a hash of the picture; clients refetch when it changes).
 * Pass undefined to leave a field alone. Only touches a table already in memory.
 * Returns true if anything changed, so the caller knows to broadcast.
 */
function updatePiece(roomCode, userId, name, v) {
  const state = tables.get(roomCode);
  const p = state && state.pieces[userId];
  if (!p) return false;
  let changed = false;
  if (name !== undefined && p.name !== name) { p.name = name; changed = true; }
  if (v !== undefined && p.v !== v) { p.v = v; changed = true; }
  return changed;
}

/**
 * Moves an already-placed item. Any member may rearrange the shared table. Returns
 * the item's face, its old and new position, and whether it landed on another tile,
 * or null if the item was not found.
 */
function move(roomCode, itemId, fx, fy) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const item = state.placed.find((p) => p.id === itemId);
  if (!item) return null;
  const fromFx = item.fx;
  const fromFy = item.fy;
  const x = clamp01(fx);
  const y = clamp01(fy);
  item.fx = x;
  item.fy = y;
  const stackedOnto = state.placed.some((p) => p.id !== itemId && p.kind === 'tile' && p.fx === x && p.fy === y);
  return { face: item.face, fromFx, fromFy, fx: x, fy: y, stackedOnto };
}

/**
 * Drops something in the discard space, out of the game: the player's held item,
 * or a placed item when `itemId` is given. Two things stay: a Black card (it is
 * always set apart) and a tile a piece is standing on. Returns the face, or null.
 * A reshuffle empties the discard space back into the piles.
 */
function discard(roomCode, userId, itemId) {
  const state = tables.get(roomCode);
  if (!state) return null;
  let face;
  if (itemId) {
    const i = state.placed.findIndex((p) => p.id === itemId);
    if (i < 0 || Object.values(state.pieces).some((p) => p.on === itemId)) return null;
    face = state.placed.splice(i, 1)[0].face;
    if (state.origin === itemId) {
      const next = state.placed.find((p) => p.kind === 'tile');
      state.origin = next ? next.id : null; // none left: the next tile placed starts the journey
    }
  } else {
    const insp = state.inspections.get(userId);
    if (!insp || insp.face.deckSlug === 'countdown') return null;
    state.inspections.delete(userId);
    face = insp.face;
  }
  state.discard.push(face);
  return { face };
}

/**
 * Takes the last discarded item back in hand (the way out of a slip). It is then
 * held like any pick. Returns the face, or null.
 */
function takeBack(roomCode, userId, userName, fx, fy) {
  const state = tables.get(roomCode);
  if (!state || state.inspections.has(userId) || state.discard.length === 0) return null;
  const face = state.discard.pop();
  state.inspections.set(userId, { face, by: userId, byName: userName || '', fx: clamp01(fx), fy: clamp01(fy), from: { kind: 'discard' } });
  return face;
}

/**
 * Puts the held item back where it came from (the way out of a wrong pick): on
 * top of its pile, or in the discard space if it was taken from there. A blank
 * tile from the endless supply simply goes. A Black card returns to its pile but
 * never to the top (sinkBlackFromTop), like any Black card. Returns
 * { face, to: 'pile' | 'discard' }, or null (nothing held, or a pick made before
 * picks remembered their pile).
 */
function putBack(roomCode, userId) {
  const state = tables.get(roomCode);
  const insp = state && state.inspections.get(userId);
  if (!insp || !insp.from) return null;
  const { from } = insp;
  const face = insp.faceBefore || insp.face; // a blank drawn on goes back blank
  if (from.kind === 'discard') {
    state.discard.push(face);
  } else if (from.kind === 'tile' || from.kind === 'card') {
    const pile = (from.kind === 'tile' ? state.tilePiles : state.cardPiles).find((p) => p.id === from.pile);
    if (!pile) return null;
    pile.units.push(from.kind === 'tile' ? { kind: 'tile', face } : unitFromCardFace(face));
    if (from.kind === 'card') sinkBlackFromTop(pile);
  }
  state.inspections.delete(userId);
  return { face, to: from.kind === 'discard' ? 'discard' : 'pile' };
}

function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, v));
}

/**
 * Sanitized snapshot for clients: pile tops + coarse thickness only (never the
 * hidden order or a raw count), placed items, and who is currently inspecting
 * what.
 */
function snapshot(roomCode) {
  const state = tables.get(roomCode);
  if (!state) return null;
  const lastOut = state.discard[state.discard.length - 1];
  return {
    roomCode,
    cardPiles: state.cardPiles.map((p) => {
      const top = p.units[p.units.length - 1] || null;
      return {
        id: p.id,
        top: top ? { back: top.back, color: top.color } : null,
        stack: stackLevel(p.units.length, state.cardDivisor || 3),
      };
    }),
    tilePiles: state.tilePiles.map((p) => ({
      id: p.id,
      empty: p.units.length === 0,
      stack: stackLevel(p.units.length, state.tileDivisor || 2),
    })),
    // Once true, every tile pile is empty and further tiles are blanks.
    tilesExhausted: tilesExhausted(state),
    placed: state.placed,
    inspections: Array.from(state.inspections.values()),
    pieces: Object.values(state.pieces),
    countdown: state.countdown.map((c) => c.face),
    countdownEnd: state.countdownEnd,
    discard: state.discard.length, // how many items are in the discard space
    // Drawn as a face-down pile: only the back of the last item is sent.
    discardTop: lastOut ? { kind: lastOut.kind, back: lastOut.kind === 'card' ? backFromSlug(lastOut.deckSlug) : null } : null,
    discardStack: stackLevel(state.discard.length, 2),
    board: BOARD,
    ended: !!state.ended,
    setup: { done: !!state.setup.done, placedBy: state.setup.placedBy },
  };
}

/** Drops a room's table (e.g. when it is reset). Mainly for tests/cleanup. */
function clear(roomCode) {
  tables.delete(roomCode);
}

module.exports = {
  hasKeptCards, createTile, pickSticky,
  getOrSeed, pick, moveInspection, place, move, discard, takeBack, putBack, snapshot, persist, clear,
  setBlackCount, setCountdownEnd, reshuffle, getConfig,
  checkSetup, finishSetup, ensurePiece, movePiece, updatePiece, COUNTDOWN_END,
};
