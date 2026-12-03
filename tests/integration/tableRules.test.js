/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The three board-game rules the shared table carries: setup (each player
 * places one tile before any card is picked), playing pieces (they start on the
 * first tile and their owner moves them), and the countdown (a Black card is
 * set apart, and the fifth one ends the game).
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

require('../../app.js'); // boots i18next for the localized card and tile faces

const { makeUser, dropUsers } = require('../helpers/contractFactory.js');
const roomModel = require('../../src/models/roomModel.js');
const tableState = require('../../src/socket/tableState.js');

describe('Game table: setup, pieces, countdown', () => {
  const created = [];
  let roomCode;
  let a;
  let b;

  beforeAll(async () => {
    a = (await makeUser({ verified: true })).id;
    b = (await makeUser({ verified: true })).id;
    created.push(a, b);
    roomCode = (await roomModel.createWithJournal(a, 'TRASH_Table Rules')).room_code;
    await tableState.getOrSeed(roomCode, 'en');
  });

  afterAll(async () => {
    tableState.clear(roomCode);
    await dropUsers(created);
  });

  const firstPile = (kind) => {
    const snap = tableState.snapshot(roomCode);
    return kind === 'tile' ? snap.tilePiles.find((p) => !p.empty).id : snap.cardPiles.find((p) => p.top).id;
  };

  it('setup: one tile per player, no cards, then play opens', () => {
    tableState.ensurePiece(roomCode, a, 'Ash');
    tableState.ensurePiece(roomCode, b, 'Bee');
    expect(tableState.snapshot(roomCode).setup.done).toBe(false);

    // No cards during setup.
    expect(tableState.pick(roomCode, a, 'Ash', 'card', firstPile('card'))).toBeFalsy();

    // Player A places the first tile; never a blank during setup.
    const tile = tableState.pick(roomCode, a, 'Ash', 'tile', firstPile('tile'));
    expect(tile.kind).toBe('tile');
    expect(tile.blank).toBe(false);
    tableState.place(roomCode, a, 0.5, 0.5);

    // A second setup tile for the same player is refused; B is still awaited.
    expect(tableState.pick(roomCode, a, 'Ash', 'tile', firstPile('tile'))).toBeFalsy();
    expect(tableState.checkSetup(roomCode, [a, b])).toBe(false);

    tableState.pick(roomCode, b, 'Bee', 'tile', firstPile('tile'));
    tableState.place(roomCode, b, 0.6, 0.5);
    expect(tableState.checkSetup(roomCode, [a, b])).toBe(true);
    expect(tableState.snapshot(roomCode).setup.done).toBe(true);
  });

  it('pieces: start on the first tile, and only move onto a placed tile', () => {
    const snap = tableState.snapshot(roomCode);
    const [first, second] = snap.placed;
    expect(snap.pieces.map((p) => p.on)).toEqual([first.id, first.id]);

    expect(tableState.movePiece(roomCode, b, 'not-a-tile')).toBeNull();
    expect(tableState.movePiece(roomCode, b, second.id)).toBeTruthy();
    const moved = tableState.snapshot(roomCode).pieces.find((p) => p.by === b);
    expect(moved.on).toBe(second.id);
    expect(moved.name).toBe('Bee');
  });

  it('countdown: Black cards are set apart, and the fifth ends the game', () => {
    let last = null;
    // Pick and place cards until five Black cards have come up (the deck has 12).
    for (let i = 0; i < 200 && !(last && last.ends); i++) {
      const face = tableState.pick(roomCode, a, 'Ash', 'card', firstPile('card'));
      expect(face).toBeTruthy();
      const placed = tableState.place(roomCode, a, 0.3, 0.8);
      if (placed.setApart) last = placed;
    }
    expect(last.ends).toBe(true);
    expect(last.count).toBe(tableState.COUNTDOWN_END);

    const snap = tableState.snapshot(roomCode);
    expect(snap.ended).toBe(true);
    expect(snap.countdown).toHaveLength(5);
    // Set apart, not placed: no Black card lies on the table.
    expect(snap.placed.some((p) => p.kind === 'card' && p.face.deckSlug === 'countdown')).toBe(false);

    // A reshuffle gathers the placed cards but leaves the countdown row alone.
    tableState.reshuffle(roomCode);
    expect(tableState.snapshot(roomCode).countdown).toHaveLength(5);
  });

  it('reshuffle: kept cards stay unless their player chose to shuffle them in', () => {
    const kept = () => tableState.snapshot(roomCode).placed.filter((p) => p.kind === 'card' && p.by === a).length;
    for (let i = 0; i < 50 && kept() === 0; i++) {
      tableState.pick(roomCode, a, 'Ash', 'card', firstPile('card'));
      tableState.place(roomCode, a, 0.3, 0.8);
    }
    const n = kept();
    expect(n).toBeGreaterThan(0);
    expect(tableState.hasKeptCards(roomCode, a)).toBe(true);
    tableState.reshuffle(roomCode); // nobody chose: everyone keeps theirs
    expect(kept()).toBe(n);
    tableState.reshuffle(roomCode, new Set([a]));
    expect(kept()).toBe(0);
  });

  it('countdown end: the organizer can move it, within the Black cards of the deck', () => {
    // Raising it past the cards set apart reopens the game; the next one ends it.
    expect(tableState.setCountdownEnd(roomCode, 6)).toBe(true);
    expect(tableState.snapshot(roomCode).ended).toBe(false);
    let last = null;
    for (let i = 0; i < 200 && !last; i++) {
      tableState.pick(roomCode, a, 'Ash', 'card', firstPile('card'));
      const placed = tableState.place(roomCode, a, 0.3, 0.8);
      if (placed.setApart) last = placed;
    }
    expect(last.count).toBe(6);
    expect(last.ends).toBe(true);

    // Clamped to 1 .. all the Black cards in the deck.
    tableState.setCountdownEnd(roomCode, 999);
    expect(tableState.snapshot(roomCode).countdownEnd).toBe(tableState.getConfig(roomCode).deckBlack);
    tableState.setCountdownEnd(roomCode, 0);
    expect(tableState.snapshot(roomCode).countdownEnd).toBe(1);
  });
  it('discard space: items leave the game, and the last one can be taken back', () => {
    const tiles = () => tableState.snapshot(roomCode).placed.filter((p) => p.kind === 'tile');
    // A tile a piece is standing on stays on the table.
    expect(tableState.discard(roomCode, a, tiles()[0].id)).toBeNull();

    // A tile with no piece on it can go.
    tableState.pick(roomCode, a, 'Ash', 'tile', firstPile('tile'));
    tableState.place(roomCode, a, 0.7, 0.5);
    const spare = tiles()[2];
    expect(tableState.discard(roomCode, b, spare.id).face.number).toBe(spare.face.number);
    expect(tiles()).toHaveLength(2);
    expect(tableState.snapshot(roomCode).discard).toBe(1);

    // A held card can be discarded, except a Black one (it is always set apart).
    let card = null;
    for (let i = 0; i < 200 && !card; i++) {
      const face = tableState.pick(roomCode, a, 'Ash', 'card', firstPile('card'));
      if (face.deckSlug === 'countdown') {
        expect(tableState.discard(roomCode, a)).toBeNull();
        tableState.place(roomCode, a, 0.3, 0.8);
      } else {
        expect(tableState.discard(roomCode, a).face.number).toBe(face.number);
        card = face;
      }
    }
    expect(tableState.snapshot(roomCode).discard).toBe(2);
    // Clients get the back of the last item only, never its face.
    expect(tableState.snapshot(roomCode).discardTop).toEqual({ kind: 'card', back: `/img/cards/backs/back-${card.deckSlug}-300.webp` });

    // The last item comes back in hand.
    expect(tableState.takeBack(roomCode, b, 'Bee', 0.9, 0.9).number).toBe(card.number);
    expect(tableState.takeBack(roomCode, b, 'Bee', 0.9, 0.9)).toBeNull(); // one item in hand at a time
    const snap = tableState.snapshot(roomCode);
    expect(snap.discard).toBe(1);
    expect(snap.inspections.find((i) => i.by === b).face.number).toBe(card.number);
    expect(tableState.discard(roomCode, b).face.number).toBe(card.number);

    // A wrong pick goes back where it came from: taken from the discard space,
    // it returns there; picked from a pile, it is the next one picked again.
    expect(tableState.putBack(roomCode, b)).toBeNull(); // nothing in hand
    const again = tableState.takeBack(roomCode, b, 'Bee', 0.9, 0.9);
    expect(tableState.putBack(roomCode, b)).toMatchObject({ to: 'discard', face: { number: again.number } });
    expect(tableState.snapshot(roomCode).discard).toBe(2);
    const pileId = firstPile('tile');
    const held = tableState.pick(roomCode, b, 'Bee', 'tile', pileId);
    expect(tableState.putBack(roomCode, b)).toMatchObject({ to: 'pile', face: { number: held.number } });
    expect(tableState.snapshot(roomCode).inspections.find((i) => i.by === b)).toBeUndefined();
    expect(tableState.pick(roomCode, b, 'Bee', 'tile', pileId).number).toBe(held.number);
    tableState.putBack(roomCode, b);

    // A reshuffle empties the discard space: its card rejoins the deck and its
    // tile goes back into a tile pile.
    const stateOf = async () => (await tableState.getOrSeed(roomCode, 'en'));
    const count = (st) => ({
      cards: st.cardPiles.reduce((n, p) => n + p.units.length, 0),
      tiles: st.tilePiles.reduce((n, p) => n + p.units.length, 0),
    });
    return stateOf().then((st) => {
      const before = count(st);
      // Kept cards (placed on the table) stay: nobody chose to shuffle theirs in.
      const kept = st.placed.filter((p) => p.kind === 'card').length;
      tableState.reshuffle(roomCode);
      expect(tableState.snapshot(roomCode).discard).toBe(0);
      expect(count(st).cards).toBe(before.cards + 1);
      expect(st.placed.filter((p) => p.kind === 'card').length).toBe(kept);
      expect(count(st).tiles).toBe(before.tiles + 1);
    });
  });
});

