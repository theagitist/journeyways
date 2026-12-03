/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Pure unit tests (no live database) for the side-effect-free helpers added
 * with the per-room researcher, demographics, availability, and invitation
 * features: demographicCatalog.resolveQuestions / hasQuestions / catalogEntry,
 * roomController.parseAvailableAt / isRoomOpen, and invitationModel.normalizeEmail.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });

const demographicCatalog = require('../../src/config/demographicCatalog.js');
const roomController = require('../../src/controllers/roomController.js');
const invitationModel = require('../../src/models/invitationModel.js');

describe('demographicCatalog.resolveQuestions', () => {
  it('filters unknown keys and returns catalog order, not input order', () => {
    const r = demographicCatalog.resolveQuestions({ enabledKeys: ['gender_identity', 'nope', 'age_range'] });
    expect(r.catalog).toEqual(['age_range', 'gender_identity']);
  });

  it('returns empty sets for empty input', () => {
    const r = demographicCatalog.resolveQuestions({});
    expect(r).toEqual({ catalog: [], custom: [] });
    expect(demographicCatalog.hasQuestions(r)).toBe(false);
  });

  it('trims labels/help, drops empty labels, and caps to MAX_CUSTOM_QUESTIONS', () => {
    const custom = [{ label: '  one  ', help: '  hi  ' }, { label: '' }, { label: '   ' }];
    for (let i = 0; i < 10; i++) custom.push({ label: `extra ${i}` });
    const r = demographicCatalog.resolveQuestions({ custom });
    expect(r.custom.length).toBe(demographicCatalog.MAX_CUSTOM_QUESTIONS);
    expect(r.custom[0].label).toBe('one');
    expect(r.custom[0].help).toBe('hi');
  });

  it('enforces label and help length caps', () => {
    const longLabel = 'x'.repeat(demographicCatalog.CUSTOM_LABEL_MAX + 50);
    const longHelp = 'y'.repeat(demographicCatalog.CUSTOM_HELP_MAX + 50);
    const r = demographicCatalog.resolveQuestions({ custom: [{ label: longLabel, help: longHelp }] });
    expect(r.custom[0].label.length).toBe(demographicCatalog.CUSTOM_LABEL_MAX);
    expect(r.custom[0].help.length).toBe(demographicCatalog.CUSTOM_HELP_MAX);
  });

  it('keeps ids unique even when provided ids collide', () => {
    const r = demographicCatalog.resolveQuestions({
      custom: [{ id: 'dup', label: 'a' }, { id: 'dup', label: 'b' }, { id: 'dup', label: 'c' }],
    });
    const ids = r.custom.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('sanitizes provided ids to a safe slug', () => {
    const r = demographicCatalog.resolveQuestions({ custom: [{ id: 'Bad Id!@#', label: 'q' }] });
    expect(r.custom[0].id).toMatch(/^[a-z0-9_]+$/);
  });

  it('null help becomes null, present help is a string', () => {
    const r = demographicCatalog.resolveQuestions({ custom: [{ label: 'q' }] });
    expect(r.custom[0].help).toBeNull();
  });

  it('catalogEntry looks up by key; gender_identity is open text', () => {
    expect(demographicCatalog.catalogEntry('bogus')).toBeUndefined();
    expect(demographicCatalog.catalogEntry('gender_identity').type).toBe('text');
    expect(demographicCatalog.catalogEntry('age_range').type).toBe('select');
  });

  it('hasQuestions is true when catalog or custom is non-empty', () => {
    expect(demographicCatalog.hasQuestions({ catalog: ['age_range'], custom: [] })).toBe(true);
    expect(demographicCatalog.hasQuestions({ catalog: [], custom: [{ id: 'q', label: 'x' }] })).toBe(true);
    expect(demographicCatalog.hasQuestions(null)).toBe(false);
  });
});

describe('roomController.parseAvailableAt', () => {
  it('normalises a datetime-local value to a MySQL DATETIME', () => {
    expect(roomController.parseAvailableAt('2026-06-01T14:30')).toBe('2026-06-01 14:30:00');
    expect(roomController.parseAvailableAt('2026-06-01T14:30:45')).toBe('2026-06-01 14:30:45');
  });

  it('returns null for blank, non-string, or malformed input', () => {
    expect(roomController.parseAvailableAt('')).toBeNull();
    expect(roomController.parseAvailableAt('   ')).toBeNull();
    expect(roomController.parseAvailableAt(undefined)).toBeNull();
    expect(roomController.parseAvailableAt(12345)).toBeNull();
    expect(roomController.parseAvailableAt('2026/06/01 14:30')).toBeNull();
    expect(roomController.parseAvailableAt('not-a-date')).toBeNull();
  });
});

describe('roomController.isRoomOpen', () => {
  it('is open with no available_at', () => {
    expect(roomController.isRoomOpen({ available_at: null })).toBe(true);
    expect(roomController.isRoomOpen({})).toBe(true);
    expect(roomController.isRoomOpen(null)).toBe(true);
  });

  it('is closed before and open after available_at', () => {
    expect(roomController.isRoomOpen({ available_at: new Date(Date.now() + 3600e3) })).toBe(false);
    expect(roomController.isRoomOpen({ available_at: new Date(Date.now() - 3600e3) })).toBe(true);
  });

  it('does not lock people out on an unparseable value', () => {
    expect(roomController.isRoomOpen({ available_at: 'garbage' })).toBe(true);
  });
});

describe('invitationModel.normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(invitationModel.normalizeEmail('  Foo@Bar.COM ')).toBe('foo@bar.com');
    expect(invitationModel.normalizeEmail(null)).toBe('');
    expect(invitationModel.normalizeEmail(undefined)).toBe('');
  });
});
