/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * THE single registry of room event kinds for the activity log (SCHEMA.sql §14,
 * room_events). Every event the application records lives here as one entry in
 * EVENTS: a function from context to its structured `detail` and its two
 * human descriptions (short for the live bar, long for the history).
 *
 * ====================================================================
 * HOW TO ADD A NEW EVENT (this is the whole process):
 *   1. Add one entry to EVENTS below: `my_event: (c) => ({ detail, short, long })`.
 *   2. At the point the action succeeds (a socket handler or a controller), call
 *      logRoomEvent(io, room, actor, 'my_event', ctx)  [see roomHandler.js].
 * That is it. No schema change (event_type is free text), no enum, no migration,
 * no second list to keep in sync. The allow-list IS the keys of EVENTS.
 * ====================================================================
 *
 * Conventions for the descriptions:
 *   - Name-free: never include the actor's name (the character's name is a
 *     separate column applied at display; the player's name is never stored). Write the predicate only, e.g. "placed a tile near the centre".
 *   - Title-free: never include a component's title or number (tile titles are
 *     hidden from players); say "a card" / "a tile" / "a blank tile". Specifics
 *     go in `detail`, which is not shown.
 *   - Present the verb in past tense (these are completed actions).
 */

// A coarse three-by-three position label for a fractional point on the table.
function positionLabel(fx, fy) {
  const col = fx < 1 / 3 ? 'left' : fx < 2 / 3 ? 'centre' : 'right';
  const row = fy < 1 / 3 ? 'upper' : fy < 2 / 3 ? 'middle' : 'lower';
  if (row === 'middle' && col === 'centre') return 'centre';
  if (row === 'middle') return col;                  // left | right
  if (col === 'centre') return row === 'upper' ? 'top' : 'bottom';
  return `${row} ${col}`;                            // upper left, lower right, ...
}

const tileNoun = (blank) => (blank ? 'a blank tile' : 'a tile');
const stackNote = (stacked) => (stacked ? ', onto a pile' : '');

// Identity of the component a pick/place/move acted on, for the log-entry detail
// popup: kind, blank flag, its visible number, and an art thumbnail URL. NO title
// (titles stay hidden); the art identifies it visually. Stored in `detail`.
function componentDetail(face) {
  if (!face) return { kind: null };
  const img = face.image ? (face.image.md || face.image.sm || face.image.full || null) : null;
  const number = face.number != null ? face.number : (face.card_number != null ? face.card_number : null);
  return { kind: face.kind, blank: !!face.blank, number: number, image: img };
}

/**
 * The event registry. Picks/places/moves are kind-specific (a card pick and a
 * tile pick are different acts). Entries marked "reserved" are wired here so the
 * feature only needs the call site when it ships.
 */
const EVENTS = {
  // ---- Cards (c.face carries the identity stored in detail) ----
  pick_card: (c) => ({ detail: componentDetail(c.face), short: 'picked a card', long: 'picked a card from a pile' }),
  place_card: (c) => ({
    detail: Object.assign(componentDetail(c.face), { fx: c.fx, fy: c.fy }),
    short: 'placed a card',
    long: `placed a card near the ${positionLabel(c.fx, c.fy)}`,
  }),
  move_card: (c) => ({
    detail: Object.assign(componentDetail(c.face), { fromFx: c.fromFx, fromFy: c.fromFy, fx: c.fx, fy: c.fy }),
    short: 'moved a card',
    long: `moved a card from the ${positionLabel(c.fromFx, c.fromFy)} to the ${positionLabel(c.fx, c.fy)}`,
  }),
  discard_card: (c) => ({ detail: componentDetail(c.face), short: 'discarded a card', long: 'dropped a card in the discard space' }),
  take_back_card: (c) => ({ detail: componentDetail(c.face), short: 'took a card back', long: 'took a card back from the discard space' }),
  return_card: (c) => ({ detail: componentDetail(c.face), short: 'put a card back', long: 'put a card back on a pile' }),

  // ---- Tiles (blank is a flag, not a separate kind; c.face carries identity) ----
  pick_tile: (c) => ({
    detail: componentDetail(c.face),
    short: `picked ${tileNoun(c.face && c.face.blank)}`,
    long: `picked ${tileNoun(c.face && c.face.blank)} from a pile`,
  }),
  place_tile: (c) => ({
    detail: Object.assign(componentDetail(c.face), { fx: c.fx, fy: c.fy, stackedOnto: !!c.stackedOnto }),
    short: `placed ${tileNoun(c.face && c.face.blank)}`,
    long: `placed ${tileNoun(c.face && c.face.blank)} near the ${positionLabel(c.fx, c.fy)}${stackNote(c.stackedOnto)}`,
  }),
  move_tile: (c) => ({
    detail: Object.assign(componentDetail(c.face), { fromFx: c.fromFx, fromFy: c.fromFy, fx: c.fx, fy: c.fy, stackedOnto: !!c.stackedOnto }),
    short: `moved ${tileNoun(c.face && c.face.blank)}`,
    long: `moved ${tileNoun(c.face && c.face.blank)} from the ${positionLabel(c.fromFx, c.fromFy)} to the ${positionLabel(c.fx, c.fy)}${stackNote(c.stackedOnto)}`,
  }),
  discard_tile: (c) => ({ detail: componentDetail(c.face), short: `discarded ${tileNoun(c.face && c.face.blank)}`, long: `dropped ${tileNoun(c.face && c.face.blank)} in the discard space` }),
  take_back_tile: (c) => ({ detail: componentDetail(c.face), short: `took ${tileNoun(c.face && c.face.blank)} back`, long: `took ${tileNoun(c.face && c.face.blank)} back from the discard space` }),
  return_tile: (c) => ({ detail: componentDetail(c.face), short: `put ${tileNoun(c.face && c.face.blank)} back`, long: `put ${tileNoun(c.face && c.face.blank)} back on a pile` }),
  draw_blank_tile: (c) => ({ // reserved: draw on / upload an image to a blank tile (make your own place)
    detail: { medium: c.medium === 'image' ? 'image' : 'drawing' },
    short: c.medium === 'image' ? 'added an image to a blank tile' : 'drew on a blank tile',
    long: c.medium === 'image' ? 'added an image to a blank tile' : 'drew on a blank tile',
  }),
  draw_placed_tile: (c) => ({ // reserved: draw on top of a tile already on the table
    detail: { medium: c.medium === 'image' ? 'image' : 'drawing' },
    short: 'drew on a placed tile',
    long: 'drew on top of a tile already on the table',
  }),

  // ---- Countdown, pieces, setup ----
  // A Black card is set apart instead of placed; `ends` marks the one that ends the game.
  set_apart: (c) => ({
    detail: Object.assign(componentDetail(c.face), { count: Number(c.count) || 0, ends: !!c.ends }),
    short: c.ends ? 'picked the last Black card: the game ends' : 'set a Black card apart',
    long: c.ends
      ? `set apart Black card number ${Number(c.count) || 0}: the game ends`
      : `set apart Black card number ${Number(c.count) || 0}`,
  }),
  move_piece: (c) => ({ detail: componentDetail(c.face), short: 'moved their piece', long: 'moved their piece to another tile' }),
  setup_done: () => ({ detail: null, short: 'ended the setup', long: 'ended the setup so play can begin' }),

  // ---- Deck / config ----
  reshuffle: () => ({ detail: null, short: 'reshuffled the deck', long: 'reshuffled the card deck' }),
  reshuffle_declined: () => ({ detail: null, short: 'declined a reshuffle', long: 'declined a reshuffle, so it did not happen' }),
  countdown_end: (c) => ({ detail: { count: Number(c.count) || 0 }, short: 'changed the end of the game', long: `set the game to end at Black card ${Number(c.count) || 0}` }),
  black_count: (c) => ({ detail: { count: Number(c.count) || 0 }, short: 'changed the countdown', long: `set the countdown cards to ${Number(c.count) || 0}` }),

  // ---- Journal (content-free; content stays in journals, cross-referenced by time) ----
  journal_write: () => ({ detail: null, short: 'wrote in their journal', long: 'wrote in their journal' }),

  // ---- Room presence / social (reserved) ----
  join: () => ({ detail: null, short: 'joined the room', long: 'joined the room' }),
  leave: () => ({ detail: null, short: 'left the room', long: 'left the room' }),
  chat: (c) => ({ detail: { messageId: c.messageId || null }, short: 'sent a message', long: 'sent a message in the room' }), // content-free; message lives elsewhere

  // ---- Moderation (reserved; target + reason in detail) ----
  ban: (c) => ({
    detail: { targetUserId: c.targetUserId || null, reason: c.reason || null },
    short: 'banned a player',
    long: `banned a player${c.reason ? `: ${c.reason}` : ''}`,
  }),
};

const EVENT_TYPES = Object.freeze(Object.keys(EVENTS));

function isKnownEvent(type) {
  return Object.prototype.hasOwnProperty.call(EVENTS, type);
}

/**
 * Build the detail + descriptions for an event. Throws on an unknown type, which
 * is the only validation gate (event_type is free text in the DB), so an unknown
 * event can never be recorded.
 * @returns {{ detail: object|null, short: string, long: string }}
 */
function buildRoomEvent(type, ctx = {}) {
  const def = EVENTS[type];
  if (!def) throw new Error(`Unknown room event type: ${type}`);
  return def(ctx);
}

module.exports = { buildRoomEvent, isKnownEvent, EVENT_TYPES, positionLabel };
