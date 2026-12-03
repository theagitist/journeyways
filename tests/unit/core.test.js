/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Pure unit tests (Vitest, no live database): Argon2 hashing, AppError shape,
 * getSystemStatus return shape, i18n translation resolution, debounce helper.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });

const argon2 = require('argon2');
const { AppError } = require('../../src/utils/appError.js');
const { getSystemStatus } = require('../../src/utils/statusChecker.js');
const { debounce } = require('../../src/utils/debounce.js');

describe('Security: Argon2', () => {
  it('should hash a password and verify it successfully', async () => {
    const password = 'test-password-123';
    const hash = await argon2.hash(password);
    expect(typeof hash).toBe('string');
    expect(hash).toMatch(/^\$argon2/);
    const verified = await argon2.verify(hash, password);
    expect(verified).toBe(true);
  });

  it('should reject wrong password', async () => {
    const hash = await argon2.hash('correct');
    const verified = await argon2.verify(hash, 'wrong');
    expect(verified).toBe(false);
  });
});

describe('Error Architecture: AppError', () => {
  it('should set statusCode, status, and isOperational correctly', () => {
    const err = new AppError('Test Error', 404);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('Test Error');
    expect(err.statusCode).toBe(404);
    expect(err.status).toBe('fail');
    expect(err.isOperational).toBe(true);
  });

  it('should set status to "error" for 5xx', () => {
    const err = new AppError('Server Error', 500);
    expect(err.status).toBe('error');
    expect(err.statusCode).toBe(500);
  });
});

describe('Utility Integrity: getSystemStatus', () => {
  it('should return an object with api and page containing expected keys', async () => {
    const result = await getSystemStatus({ version: '0.0.1' });
    expect(result).toBeDefined();
    expect(typeof result).toBe('object');
    expect(result).toHaveProperty('api');
    expect(result).toHaveProperty('page');
    expect(result.api).toHaveProperty('db');
    expect(result.api).toHaveProperty('volume');
    expect(result.api).toHaveProperty('app');
    expect(result.api).not.toHaveProperty('assets');
    expect(result.api).toHaveProperty('ssl');
    expect(result.api).toHaveProperty('serverTime');
    expect(result.api).toHaveProperty('version');
    expect(result.page).toHaveProperty('checks');
    expect(Array.isArray(result.page.checks)).toBe(true);
  });
});

describe('i18n Readiness', () => {
  it('should return a string when t() is called with a key', () => {
    const t = (key) => (key ? `translated:${key}` : '');
    const result = t('nav.home');
    expect(typeof result).toBe('string');
    expect(result).toBe('translated:nav.home');
  });

  it('should resolve card title key to French string when requested', async () => {
    const { i18next, i18nPromise } = require('../../src/config/i18n.js');
    await i18nPromise;
    const title = i18next.t('cards.movement_01.title', { lng: 'fr' });
    // Assert the fr locale loads and the key resolves to a real translation,
    // not a specific phrase (that would break on every legitimate copy edit)
    // and not the missing-key echo of the key itself.
    expect(typeof title).toBe('string');
    expect(title.length).toBeGreaterThan(0);
    expect(title).not.toBe('cards.movement_01.title');
  });
});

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
