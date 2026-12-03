/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * DB-engine contract: canonical set-0 immutability triggers. card_sets and
 * tile_sets row id = 0 is the immutable canonical deck/map, protected by
 * BEFORE UPDATE / BEFORE DELETE triggers that SIGNAL an error in MySQL. The
 * migration must reproduce these as PostgreSQL triggers that RAISE EXCEPTION.
 * If the translation is dropped, the canonical content becomes silently
 * editable/deletable. These tests assert the guard still fires (the operations
 * reject) and that the canonical rows exist. The rejected operations change
 * nothing, so there is no cleanup.
 */
const { db } = require('../helpers/contractFactory.js');

describe('DB contract: canonical set-0 immutability', () => {
  it('card_sets row id = 0 exists', async () => {
    const { rows } = await db.query('SELECT id FROM card_sets WHERE id = 0');
    expect(rows).toHaveLength(1);
  });

  it('updating canonical card_sets (id = 0) is rejected', async () => {
    await expect(
      db.query("UPDATE card_sets SET name = 'TRASH_hacked' WHERE id = 0")
    ).rejects.toThrow();
  });

  it('deleting canonical card_sets (id = 0) is rejected', async () => {
    await expect(db.query('DELETE FROM card_sets WHERE id = 0')).rejects.toThrow();
  });

  it('tile_sets row id = 0 exists', async () => {
    const { rows } = await db.query('SELECT id FROM tile_sets WHERE id = 0');
    expect(rows).toHaveLength(1);
  });

  it('updating canonical tile_sets (id = 0) is rejected', async () => {
    await expect(
      db.query("UPDATE tile_sets SET name = 'TRASH_hacked' WHERE id = 0")
    ).rejects.toThrow();
  });

  it('deleting canonical tile_sets (id = 0) is rejected', async () => {
    await expect(db.query('DELETE FROM tile_sets WHERE id = 0')).rejects.toThrow();
  });
});
