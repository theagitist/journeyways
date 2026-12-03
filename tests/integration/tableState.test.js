/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Game-table persistence (the restart-durable mirror in rooms.current_state.table).
 * Pins the round trip that the MySQL->PostgreSQL migration must not break and that
 * a future change must not regress: a placed item is mirrored to the DB and
 * rehydrated after the in-memory table is dropped (the server-restart case).
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

// Boot app.js so i18next is initialized (the table seeder localizes card faces).
require('../../app.js');

const { makeUser, dropUsers } = require('../helpers/contractFactory.js');
const roomModel = require('../../src/models/roomModel.js');
const tableState = require('../../src/socket/tableState.js');

describe('Game table: restart-durable persistence', () => {
  const created = [];
  let roomCode;
  let ownerId;

  beforeAll(async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    ownerId = owner.id;
    const room = await roomModel.createWithJournal(owner.id, 'TRASH_Table Persist');
    roomCode = room.room_code;
  });

  afterAll(async () => {
    tableState.clear(roomCode);
    await dropUsers(created);
  });

  it('persists a placed item to current_state.table and rehydrates it after an in-memory reset', async () => {
    // Seed the table (fresh: no placed items yet).
    await tableState.getOrSeed(roomCode, 'en');
    const seeded = tableState.snapshot(roomCode);
    expect(seeded.placed).toHaveLength(0);
    expect(seeded.cardPiles.length).toBeGreaterThan(0);

    // Cards are only pickable once setup is over (each player places a tile first).
    tableState.finishSetup(roomCode);

    // Pick the top of a card pile, then place it on the table. pick returns the
    // picked face; place returns the placed face + position (both truthy).
    const pileId = seeded.cardPiles[0].id;
    const picked = tableState.pick(roomCode, ownerId, 'Tester', 'card', pileId);
    expect(picked).toBeTruthy();
    expect(picked.kind).toBe('card');
    const placed = tableState.place(roomCode, ownerId, 0.5, 0.5);
    expect(placed).toBeTruthy();
    expect(placed.fx).toBeCloseTo(0.5, 5);
    expect(tableState.snapshot(roomCode).placed).toHaveLength(1);

    // Mirror to the DB (what persistTable does after every mutation).
    await tableState.persist(roomCode);

    // The mirror actually holds the placement.
    const room = await roomModel.findByRoomCode(roomCode);
    expect(room.current_state.table.placed).toHaveLength(1);

    // Simulate a server restart: drop the in-memory table entirely.
    tableState.clear(roomCode);
    expect(tableState.snapshot(roomCode)).toBeNull();

    // Reopening the room must rehydrate the placed item from the mirror,
    // NOT reseed a blank table.
    await tableState.getOrSeed(roomCode, 'en');
    const rehydrated = tableState.snapshot(roomCode);
    expect(rehydrated.placed).toHaveLength(1);
    expect(rehydrated.placed[0].fx).toBeCloseTo(0.5, 5);
    expect(rehydrated.placed[0].fy).toBeCloseTo(0.5, 5);
  });

  it('reopening an older table refreshes its faces and puts its tiles on the board grid', async () => {
    // An older save: a card whose text and picture have since changed, and tiles
    // snapped to the grid of some other window (no boardV marker).
    const room = await roomModel.findByRoomCode(roomCode);
    const table = room.current_state.table;
    const card = table.placed[0];
    const current = { title: card.face.title, image: card.face.image };
    card.face.title = 'An old name';
    card.face.image = { sm: '/img/cards/gone-400.webp', md: '/img/cards/gone.webp', full: '/img/cards/gone-full.webp' };
    delete table.boardV;
    table.placed.push(
      { id: 'pl900', kind: 'tile', fx: 0.5649, fy: 0.384, by: ownerId, face: { kind: 'tile', number: 'T1', name: 'x', image: null } },
      { id: 'pl901', kind: 'tile', fx: 0.5945, fy: 0.6387, by: ownerId, face: { kind: 'tile', number: 'T2', name: 'x', image: null } },
    );
    await roomModel.saveTableState(roomCode, table);
    tableState.clear(roomCode);

    await tableState.getOrSeed(roomCode, 'en');
    const snap = tableState.snapshot(roomCode);
    const again = snap.placed.find((p) => p.id === card.id);
    expect(again.face.title).toBe(current.title);
    expect(again.face.image).toEqual(current.image);

    // Both tiles land one column right of centre, one row above and one below.
    const { w, h, cell } = snap.board;
    const [t1, t2] = ['pl900', 'pl901'].map((id) => snap.placed.find((p) => p.id === id));
    expect(t1.fx).toBeCloseTo(0.5 + cell / w, 6);
    expect(t2.fx).toBeCloseTo(0.5 + cell / w, 6);
    expect(t1.fy).toBeCloseTo(0.5 - cell / h, 6);
    expect(t2.fy).toBeCloseTo(0.5 + cell / h, 6);
    expect(t1.face.image).toBeTruthy(); // the tile got its current picture back
  });
});
