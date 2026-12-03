/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: JSON columns. play stores ~10 JSON columns, now PostgreSQL
 * jsonb that node-postgres hands back already parsed (no app-side parse step).
 * The contract is that values round-trip unchanged, the
 * column DEFAULT for users.preferences still materializes, unicode/emoji survive
 * (utf8mb4 -> UTF8), and nested arrays/objects/booleans inside JSON are preserved.
 * Reads go through findByEmail (not the findById cache) to avoid stale reads.
 */
const { makeUser, dropUsers } = require('../helpers/contractFactory.js');

const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const systemModel = require('../../src/models/systemModel.js');

describe('DB contract: JSON columns', () => {
  const created = [];

  afterAll(async () => {
    await dropUsers(created);
  });

  it('users.preferences materializes its column DEFAULT for a new user', async () => {
    const u = await makeUser();
    created.push(u.id);

    const row = await userModel.findByEmail(u.email);
    expect(row.preferences).toBeTypeOf('object');
    expect(row.preferences).not.toBeNull();
    expect(row.preferences.language).toBe('en');
    // accessibility.highContrast is false by default (a boolean inside JSON).
    expect(Boolean(row.preferences.accessibility && row.preferences.accessibility.highContrast)).toBe(false);
  });

  it('users.preferences round-trips unicode, nested arrays, and JSON booleans', async () => {
    const u = await makeUser();
    created.push(u.id);

    const payload = {
      language: 'es',
      accessibility: { highContrast: true },
      board: { label: 'Bosque del retorno \u{1F332}\u{1F3B2}', shades: [1, 2, 3] },
    };
    await userModel.updatePreferences(u.id, payload);
    userModel.invalidateUserCache(u.id);

    const row = await userModel.findByEmail(u.email);
    expect(row.preferences.language).toBe('es');
    expect(row.preferences.accessibility.highContrast).toBe(true);
    expect(row.preferences.board.label).toBe('Bosque del retorno \u{1F332}\u{1F3B2}');
    expect(row.preferences.board.shades).toEqual([1, 2, 3]);
  });

  it('journals.character_data round-trips a deeply nested object with unicode', async () => {
    const owner = await makeUser({ verified: true });
    created.push(owner.id);
    const { roomId } = await roomModel.createWithJournal(owner.id, 'TRASH_JSON Journal');

    const updates = {
      who: 'La viajera \u{1F31F}',
      why: 'para volver a casa',
      sketch: { objects: [{ type: 'path', closed: true, points: [0, 1, 2] }] },
    };
    const ok = await roomModel.updateCharacterData(owner.id, roomId, updates);
    expect(ok).toBe(true);

    const journal = await roomModel.findJournalByUserAndRoom(owner.id, roomId);
    expect(journal.character_data.who).toBe('La viajera \u{1F31F}');
    expect(journal.character_data.why).toBe('para volver a casa');
    expect(journal.character_data.sketch).toEqual({
      objects: [{ type: 'path', closed: true, points: [0, 1, 2] }],
    });
  });

  it('system_config.settings reads back as a parsed object', async () => {
    // Read-only on the shared singleton row (id = 1): do not mutate it here, to
    // avoid interfering with registration flows in other test files.
    const settings = await systemModel.getSettings();
    expect(settings).toBeTypeOf('object');
    expect(settings).not.toBeNull();
    expect(typeof settings.allow_registration).toBe('boolean');
  });
});
