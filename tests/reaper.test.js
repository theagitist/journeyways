/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Inactivity Reaper tests: data minimization logic with mocked database.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';

const {
  deleteUnverifiedUsers,
  deleteOrphanedAccounts,
  runCleanup,
  scheduleCleanup,
} = require('../src/tasks/cleanup.js');

describe('Inactivity Reaper', () => {

  describe('Scenario A: Unverified Purge', () => {
    it('deletes unverified user created 25 hours ago', async () => {
      const mockDb = { query: vi.fn().mockResolvedValue({ rowCount: 1, rows: [] }) };

      const result = await deleteUnverifiedUsers(mockDb);

      expect(result.deleted).toBe(1);
      expect(mockDb.query).toHaveBeenCalledTimes(1);
      const sql = mockDb.query.mock.calls[0][0];
      expect(sql).toContain('DELETE FROM users');
      expect(sql).toMatch(/is_verified\s*=\s*FALSE/);
    });
  });

  describe('Scenario B: Active User Protection', () => {
    it('does NOT delete verified user inactive 7 months (has journal entries)', async () => {
      const mockDb = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };

      const result = await deleteOrphanedAccounts(mockDb);

      expect(result.deleted).toBe(0);
      expect(mockDb.query).toHaveBeenCalledTimes(1);
      expect(mockDb.query).toHaveBeenCalledWith(
        expect.stringContaining('SELECT u.id')
      );
    });
  });

  describe('Scenario C: Verified Inactive Purge', () => {
    it('deletes verified user with no journals and last_login 7 months ago', async () => {
      const mockDb = {
        query: vi.fn()
          .mockResolvedValueOnce({ rows: [{ id: 42 }], rowCount: 1 })
          .mockResolvedValueOnce({ rowCount: 1, rows: [] }),
      };

      const result = await deleteOrphanedAccounts(mockDb);

      expect(result.deleted).toBe(1);
      expect(mockDb.query).toHaveBeenCalledTimes(2);
      expect(mockDb.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('SELECT u.id')
      );
      expect(mockDb.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('DELETE FROM users'),
        [42]
      );
    });
  });

  describe('Cron Verification', () => {
    it('default schedule runs daily at 03:00 UTC (0 3 * * *)', () => {
      const cron = require('node-cron');
      const scheduleSpy = vi.spyOn(cron, 'schedule').mockImplementation(() => ({}));

      const originalCron = process.env.CLEANUP_CRON;
      const originalTz = process.env.TZ;
      delete process.env.CLEANUP_CRON;
      process.env.TZ = 'UTC';

      scheduleCleanup();

      expect(scheduleSpy).toHaveBeenCalledWith(
        '0 3 * * *',
        expect.any(Function),
        expect.objectContaining({
          scheduled: true,
          timezone: 'UTC',
        })
      );

      scheduleSpy.mockRestore();
      if (originalCron !== undefined) process.env.CLEANUP_CRON = originalCron;
      process.env.TZ = originalTz;
    });
  });
});
