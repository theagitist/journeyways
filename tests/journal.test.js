/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Debounce helper tests (Vitest).
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';

const { debounce } = require('../src/utils/debounce.js');

describe('Debounce helper', () => {
  it('should delay execution until after ms of inactivity', async () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 50);

    debounced();
    expect(fn).not.toHaveBeenCalled();

    await new Promise((r) => setTimeout(r, 60));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should reset timer on each call and only invoke once after last call', async () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 50);

    debounced();
    debounced();
    debounced();

    await new Promise((r) => setTimeout(r, 30));
    expect(fn).not.toHaveBeenCalled();

    await new Promise((r) => setTimeout(r, 40));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('should pass arguments to the debounced function', async () => {
    const fn = vi.fn();
    const debounced = debounce(fn, 20);

    debounced('a', 'b');
    await new Promise((r) => setTimeout(r, 30));
    expect(fn).toHaveBeenCalledWith('a', 'b');
  });
});
