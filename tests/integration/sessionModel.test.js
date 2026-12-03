/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Integration tests for sessionModel (real DB): scheduling, the next-upcoming
 * lookup used by the dashboard, upcoming list ordering, past-session exclusion,
 * and room-scoped deletion.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const db = require('../../src/db.js');
const { cleanTestUsers } = require('../helpers/dbCleanup.js');
const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const sessionModel = require('../../src/models/sessionModel.js');

function fmt(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function makeUser() {
  const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { id } = await userModel.create({
    username: `TEMP_USER_${random}`,
    email: `DELETE_ME_${random}@test.journeyways.ca`,
    password: 'TRASH_test-password-123!',
  });
  await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
  return id;
}

describe('sessionModel', () => {
  let creatorId;
  let roomId;

  beforeAll(async () => {
    await cleanTestUsers(db);
    creatorId = await makeUser();
    const room = await roomModel.createWithJournal(creatorId, 'TEMP_USER_session room');
    roomId = room.roomId;
  });

  afterAll(async () => {
    try { await cleanTestUsers(db); } catch { /* ignore */ }
  });

  it('returns {} for next-session lookup with no sessions or empty input', async () => {
    expect(await sessionModel.nextForRoomIds([])).toEqual({});
    expect(await sessionModel.nextForRoomIds([roomId])).toEqual({});
  });

  it('schedules sessions and returns the soonest upcoming per room', async () => {
    const soon = new Date(Date.now() + 24 * 3600 * 1000);
    const later = new Date(Date.now() + 72 * 3600 * 1000);
    const laterId = await sessionModel.create({ roomId, scheduledAt: fmt(later), title: 'Later', createdBy: creatorId });
    await sessionModel.create({ roomId, scheduledAt: fmt(soon), title: 'Soon', createdBy: creatorId });

    const next = await sessionModel.nextForRoomIds([roomId]);
    expect(next[roomId]).toBeTruthy();
    expect(next[roomId].title).toBe('Soon'); // earliest wins
    expect(laterId).toBeGreaterThan(0);
  });

  it('lists upcoming sessions soonest-first and excludes past ones', async () => {
    const past = new Date(Date.now() - 24 * 3600 * 1000);
    await sessionModel.create({ roomId, scheduledAt: fmt(past), title: 'Past', createdBy: creatorId });

    const upcoming = await sessionModel.listUpcomingForRoom(roomId);
    const titles = upcoming.map((s) => s.title);
    expect(titles).toContain('Soon');
    expect(titles).toContain('Later');
    expect(titles).not.toContain('Past');
    // ascending by scheduled_at
    const times = upcoming.map((s) => new Date(s.scheduled_at).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('removes only within the right room', async () => {
    const future = new Date(Date.now() + 48 * 3600 * 1000);
    const id = await sessionModel.create({ roomId, scheduledAt: fmt(future), title: 'Removable', createdBy: creatorId });

    expect(await sessionModel.remove(id, roomId + 999999)).toBe(false); // wrong room: no-op
    expect(await sessionModel.remove(id, roomId)).toBe(true);
    expect(await sessionModel.remove(id, roomId)).toBe(false); // already gone
  });
});
