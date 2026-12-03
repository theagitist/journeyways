/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The room's text chat: every room saves its messages, a message can be deleted
 * by its author or by an organizer, and only a research room keeps a record of
 * the deletion.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const { makeUser, dropUsers } = require('../helpers/contractFactory.js');
const roomModel = require('../../src/models/roomModel.js');
const chat = require('../../src/socket/chat.js');

describe('Room chat', () => {
  const created = [];
  let a;
  let b;
  let open;
  let research;

  const stored = async (room) => (await db.query(
    'SELECT character_name, body, deleted_at, deleted_by FROM chat_messages WHERE room_id = $1 ORDER BY id', [room.id]
  )).rows;

  beforeAll(async () => {
    a = await makeUser({ verified: true });
    b = await makeUser({ verified: true });
    created.push(a.id, b.id);
    open = await roomModel.findRoomMetaByCode((await roomModel.createWithJournal(a.id, 'TRASH_Chat open')).room_code);
    research = await roomModel.findRoomMetaByCode(
      (await roomModel.createWithJournal(a.id, 'TRASH_Chat research', { purpose: 'research' })).room_code
    );
  });

  afterAll(async () => {
    await dropUsers(created);
  });

  it('cleans a message to one line of plain text, 500 characters at most', () => {
    expect(chat.cleanBody('  hello\n\tthere  ')).toBe('hello there');
    expect(chat.cleanBody('x'.repeat(700))).toHaveLength(chat.BODY_MAX);
    expect(chat.cleanBody('   ')).toBe('');
    expect(chat.cleanBody(42)).toBe('');
  });

  it('an open room saves its chat too, and a deletion removes the row', async () => {
    expect(await chat.send(open, a, 'Ash', '   ')).toBeNull();
    const first = await chat.send(open, a, 'Ash', 'hello');
    await chat.send(open, b, '', 'hi <b>there</b>');
    expect(first).toMatchObject({ by: a.id, name: 'Ash', body: 'hello' });

    const seen = (await chat.history(open)).messages;
    expect(seen.map((m) => m.body)).toEqual(['hello', 'hi <b>there</b>']);
    expect(seen[1].name).toBe(b.username); // no character name yet: the name the room already shows
    expect((await stored(open)).map((r) => r.character_name)).toEqual(['Ash', '']); // never the username

    // The page before a message: what was written earlier, and no more than that.
    const second = seen[1];
    expect(await chat.history(open, second.id)).toMatchObject({ messages: [{ body: 'hello' }], more: false, before: second.id });
    expect((await chat.history(open, first.id)).messages).toEqual([]);
    expect((await chat.history(open, 'x; drop')).messages).toHaveLength(2); // a bad id is ignored

    // Only the author or an organizer can delete; nothing of the message is kept.
    expect(await chat.remove(open, b, false, first.id)).toBe(false);
    expect(await chat.remove(open, a, false, first.id)).toBe(true);
    expect(await chat.remove(open, a, false, first.id)).toBe(false);
    expect((await chat.history(open)).messages.map((m) => m.body)).toEqual(['hi <b>there</b>']);
    expect((await stored(open)).map((r) => r.body)).toEqual(['hi <b>there</b>']);
  });

  it('a research room saves its chat under the character name, and a deletion empties the text', async () => {
    const kept = await chat.send(research, a, 'Ash', 'this stays');
    const gone = await chat.send(research, b, '', 'this goes');
    expect((await chat.history(research)).messages.map((m) => m.body)).toEqual(['this stays', 'this goes']);

    let rows = await stored(research);
    expect(rows.map((r) => r.character_name)).toEqual(['Ash', '']); // never the username
    expect(rows.map((r) => r.body)).toEqual(['this stays', 'this goes']);

    expect(await chat.remove(research, b, false, kept.id)).toBe(false); // not the author
    expect(await chat.remove(research, a, true, gone.id)).toBe(true);   // an organizer can
    expect(await chat.remove(research, a, true, gone.id)).toBe(false);  // already deleted
    expect(await chat.remove(research, a, true, 'not-an-id')).toBe(false);

    rows = await stored(research);
    expect(rows[1].body).toBe('');
    expect(rows[1].deleted_by).toBe(a.id);
    expect(rows[1].deleted_at).toBeTruthy();
    expect((await chat.history(research)).messages.map((m) => m.body)).toEqual(['this stays']);
  });
});
