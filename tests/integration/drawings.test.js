/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Drawings (Vitest, real DB): pictures are re-encoded and must be real; an
 * uploaded picture waits for a reviewer and shows only to its maker and
 * reviewers; blank tiles are created before they are placed; sticky notes go
 * over a tile with no piece; journal drawings; the closing character sheet.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

require('../../app.js'); // boots i18next
const sharp = require('sharp');
const db = require('../../src/db.js');
const { makeUser, dropUsers } = require('../helpers/contractFactory.js');
const roomModel = require('../../src/models/roomModel.js');
const tableState = require('../../src/socket/tableState.js');
const drawings = require('../../src/controllers/drawingController.js');
const journal = require('../../src/controllers/journalController.js');

function mockRes() {
  return {
    headers: {},
    status(c) { this._status = c; return this; },
    json(d) { this._json = d; return this; },
    set(k, v) { this.headers[k] = v; return this; },
    type(t) { this._type = t; return this; },
    send(b) { this._body = b; return this; },
    end() { return this; },
    sendFile() { this._type = 'avatar'; return this; },
  };
}
const app = { get: () => null }; // no io in tests

describe('Drawings: review, tiles, sticky notes, journal, closing sheet', () => {
  const created = [];
  let owner; let player; let roomCode; let png;

  async function call(fn, user, params, body) {
    const res = mockRes();
    await fn({ user, params: { roomCode, ...params }, body: body || {}, app, fresh: false, t: (k) => k }, res);
    return res;
  }

  beforeAll(async () => {
    owner = await makeUser({ verified: true });
    player = await makeUser({ verified: true });
    created.push(owner.id, player.id);
    roomCode = (await roomModel.createWithJournal(owner.id, 'TRASH_Drawings')).room_code;
    await roomModel.joinRoom(player.id, roomCode);
    const buf = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c2577a' } }).png().toBuffer();
    png = 'data:image/png;base64,' + buf.toString('base64');
  });
  afterAll(async () => {
    tableState.clear(roomCode);
    await dropUsers(created);
  });

  it('keeps only real pictures, re-encoded to WebP', async () => {
    const bad = await call(drawings.create, player, {}, { image: 'data:image/png;base64,bm90IGFuIGltYWdl', kind: 'journal' });
    expect(bad._status).toBe(400);
    const odd = await call(drawings.create, player, {}, { image: png, kind: 'poster' });
    expect(odd._status).toBe(400);
    const ok = await call(drawings.create, player, {}, { image: png, kind: 'journal' });
    expect(ok._json).toMatchObject({ ok: true, status: 'approved' });
    const served = await call(drawings.serve, player, { id: ok._json.id });
    expect(served._type).toBe('image/webp');
    expect((await sharp(served._body).metadata()).format).toBe('webp');
  });

  it('an upload waits for a reviewer: hidden from the others until approved', async () => {
    const up = await call(drawings.create, player, {}, { image: png, kind: 'sticky', uploaded: true });
    expect(up._json.status).toBe('pending');
    const id = up._json.id;
    // The maker and the room's creator see it; another player does not.
    expect((await call(drawings.serve, player, { id }))._type).toBe('image/webp');
    expect((await call(drawings.serve, owner, { id }))._type).toBe('image/webp');
    const other = await makeUser({ verified: true });
    created.push(other.id);
    await roomModel.joinRoom(other.id, roomCode);
    expect((await call(drawings.serve, other, { id }))._type).toBe('image/svg+xml');
    // Only a reviewer lists and reviews.
    expect((await call(drawings.pending, player))._status).toBe(403);
    const list = await call(drawings.pending, owner);
    expect(list._json.items.map((i) => i.id)).toContain(id);
    expect((await call(drawings.review, player, { id }, { approve: true }))._status).toBe(403);
    expect((await call(drawings.review, owner, { id }, { approve: true }))._json.status).toBe('approved');
    expect((await call(drawings.serve, other, { id }))._type).toBe('image/webp');
    // A reviewer's own upload needs no approval.
    expect((await call(drawings.create, owner, {}, { image: png, kind: 'journal', uploaded: true }))._json.status).toBe('approved');
  });

  it('a blank tile is drawn before it is placed; a sticky note goes over a tile with no piece', async () => {
    await tableState.getOrSeed(roomCode, 'en');
    const st = await tableState.getOrSeed(roomCode, 'en');
    st.setup.done = true;
    // A first tile, with the player's piece on it.
    const pile = () => tableState.snapshot(roomCode).tilePiles.find((p) => !p.empty).id;
    tableState.ensurePiece(roomCode, player.id, 'Bee');
    tableState.pick(roomCode, player.id, 'Bee', 'tile', pile());
    tableState.place(roomCode, player.id, 0.5, 0.5);
    // A blank from the supply: drawn, then placed; put back, it goes back blank.
    expect(tableState.pick(roomCode, player.id, 'Bee', 'tile', 'blank').blank).toBe(true);
    const face = tableState.createTile(roomCode, player.id, '/play/x/drawings/abc', 'abc');
    expect(face).toMatchObject({ drawn: true, blank: false, drawingId: 'abc' });
    expect(tableState.createTile(roomCode, player.id, '/u', 'def')).toBeNull(); // already drawn
    tableState.place(roomCode, player.id, 0.6, 0.5);
    expect(tableState.snapshot(roomCode).placed.some((p) => p.face.drawingId === 'abc')).toBe(true);
    // Sticky note: not where the piece stands, not on bare felt; yes on the drawn tile.
    tableState.pickSticky(roomCode, player.id, 'Bee', '/play/x/drawings/st', 'st', 0.5, 0.5);
    const origin = tableState.snapshot(roomCode).placed.find((p) => p.kind === 'tile');
    expect(tableState.place(roomCode, player.id, origin.fx, origin.fy)).toBeNull();
    expect(tableState.place(roomCode, player.id, 0.1, 0.1)).toBeNull();
    expect(tableState.place(roomCode, player.id, 0.6, 0.5)).toMatchObject({ stackedOnto: true });
  });

  it('journal entries can hold a drawing, which goes with the entry', async () => {
    const d = await call(drawings.create, player, {}, { image: png, kind: 'journal' });
    const add = await call(journal.addEntry, player, {}, { text: '', drawingId: d._json.id });
    expect(add._json.ok).toBe(true);
    const entry = add._json.entries[add._json.entries.length - 1];
    expect(entry.drawing.id).toBe(d._json.id);
    // Someone else's drawing cannot be attached.
    const theirs = await call(drawings.create, owner, {}, { image: png, kind: 'journal' });
    expect((await call(journal.addEntry, player, {}, { text: 'x', drawingId: theirs._json.id }))._status).toBe(400);
    await call(journal.deleteEntry, player, { entryId: entry.id });
    const { rows } = await db.query('SELECT 1 FROM drawings WHERE id = $1', [d._json.id]);
    expect(rows).toHaveLength(0);
  });

  it('an uploaded picture in the character sketch waits for review before others see it on the piece', async () => {
    const sketch = JSON.stringify({ objects: [{ type: 'image', src: png }] });
    const piece = png.replace('image/png', 'image/png'); // a small picture, as the client sends
    const res = await call(journal.updateOrigins, player, {}, { sketch, piece });
    expect(res._json.ok).toBe(true);
    const roomId = (await roomModel.findRoomMetaByCode(roomCode)).id;
    const review = await roomModel.findUploadReviewId(player.id, roomId);
    expect(review).toBeTruthy();
    // Saved again unchanged (an autosave): no second review.
    await call(journal.updateOrigins, player, {}, { sketch, piece });
    expect((await roomModel.findUploadReviewId(player.id, roomId)).id).toBe(review.id);
    const other = await makeUser({ verified: true });
    created.push(other.id);
    await roomModel.joinRoom(other.id, roomCode);
    const servePiece = async (viewer) => {
      const r = mockRes();
      await journal.servePiece({ user: viewer, params: { roomCode, userId: String(player.id) }, app }, r, () => {});
      return r._type; // 'png' (the sketch) or 'avatar' (the profile picture)
    };
    expect(await servePiece(player)).toBe('png'); // the maker sees it
    expect(await servePiece(other)).toBe('avatar'); // the others see the profile picture
    await call(drawings.review, owner, { id: review.id }, { approve: true });
    expect(await servePiece(other)).toBe('png');
  });

  it('the closing character sheet is saved in the booklet order', async () => {
    const d = await call(drawings.create, player, {}, { image: png, kind: 'closing' });
    const res = await call(journal.saveClosing, player, {}, { answers: { what_changed: ' Almost everything. ', bogus: 'x' }, sketchId: d._json.id });
    expect(res._json.ok).toBe(true);
    const j = await roomModel.findJournalByUserAndRoom(player.id, (await roomModel.findRoomMetaByCode(roomCode)).id);
    expect(j.reflection_data.answers.map((a) => a.key)).toEqual(journal.CLOSING_KEYS);
    expect(j.reflection_data.answers.find((a) => a.key === 'what_changed').answer).toBe('Almost everything.');
    expect(j.reflection_data.sketch.id).toBe(d._json.id);
  });
});
