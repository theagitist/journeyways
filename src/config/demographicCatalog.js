/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Curated catalog of standard demographic questions a researcher can enable on
 * a research room, plus a validator that resolves a researcher's selection
 * (enabled catalog keys + any custom free-text questions) into the shape stored
 * in rooms.demographic_questions.
 *
 * Design notes for this project's gender-affirming research context:
 *  - Gender identity is OPEN TEXT, never a fixed list, so participants describe
 *    themselves in their own words.
 *  - Age is a coarse range, not a birth date, to minimise what is collected.
 *  - Every catalog label and option is an i18next key (see locales under
 *    demographics.*) so the questions localize at render time. Custom questions
 *    store their literal label because the researcher authored them.
 *
 * Answers are stored per (user, room) on journals.demographic_answers and are
 * never copied to the account profile. Open-play rooms never use any of this.
 */

// Stable catalog. Order here is the order shown to researchers and to joiners.
const CATALOG = Object.freeze([
  {
    key: 'age_range',
    type: 'select',
    labelKey: 'demographics.age_range.label',
    options: Object.freeze([
      // The study's participants are 19 or older, so the ranges start at 19.
      { value: '19_24', labelKey: 'demographics.age_range.19_24' },
      { value: '25_34', labelKey: 'demographics.age_range.25_34' },
      { value: '35_44', labelKey: 'demographics.age_range.35_44' },
      { value: '45_54', labelKey: 'demographics.age_range.45_54' },
      { value: '55_64', labelKey: 'demographics.age_range.55_64' },
      { value: '65_plus', labelKey: 'demographics.age_range.65_plus' },
      { value: 'prefer_not', labelKey: 'demographics.prefer_not' },
    ]),
  },
  {
    key: 'gender_identity',
    type: 'text',
    labelKey: 'demographics.gender_identity.label',
    helpKey: 'demographics.gender_identity.help',
  },
  {
    key: 'country_region',
    type: 'text',
    labelKey: 'demographics.country_region.label',
  },
]);

const CATALOG_KEYS = Object.freeze(CATALOG.map((q) => q.key));

const MAX_CUSTOM_QUESTIONS = 5;
const CUSTOM_LABEL_MAX = 160;
const CUSTOM_HELP_MAX = 280;

/** @returns {object|undefined} the catalog entry for a key. */
function catalogEntry(key) {
  return CATALOG.find((q) => q.key === key);
}

/**
 * Resolve a researcher's selection into the persisted shape. Pure, defensive,
 * and reused by the controller and tests.
 *
 * @param {{ enabledKeys?: string[], custom?: Array<{ id?: string, label?: string, help?: string }> }} input
 * @returns {{ catalog: string[], custom: Array<{ id: string, label: string, help: string|null }> }}
 *   Returns { catalog: [], custom: [] } when nothing is enabled. Callers may
 *   persist null instead of an empty set to mean "no demographics".
 */
function resolveQuestions(input = {}) {
  const enabled = Array.isArray(input.enabledKeys) ? input.enabledKeys : [];
  // Keep only known catalog keys, de-duplicated, in catalog order.
  const catalog = CATALOG_KEYS.filter((k) => enabled.includes(k));

  const rawCustom = Array.isArray(input.custom) ? input.custom : [];
  const custom = [];
  for (const item of rawCustom) {
    if (custom.length >= MAX_CUSTOM_QUESTIONS) break;
    const label = typeof item?.label === 'string' ? item.label.trim() : '';
    if (!label) continue; // reject empty
    const help = typeof item?.help === 'string' ? item.help.trim() : '';
    custom.push({
      // Stable per-question id used as the answer key and form field name.
      // Use the provided id when it is safe, else derive a positional one.
      id: sanitizeId(item?.id) || `q${custom.length + 1}`,
      label: label.slice(0, CUSTOM_LABEL_MAX),
      help: help ? help.slice(0, CUSTOM_HELP_MAX) : null,
    });
  }
  // Guarantee unique ids (positional fallback can collide with a provided id).
  dedupeIds(custom);
  return { catalog, custom };
}

/** True when a resolved set actually asks something. */
function hasQuestions(resolved) {
  if (!resolved) return false;
  const catalog = Array.isArray(resolved.catalog) ? resolved.catalog : [];
  const custom = Array.isArray(resolved.custom) ? resolved.custom : [];
  return catalog.length > 0 || custom.length > 0;
}

function sanitizeId(id) {
  if (typeof id !== 'string') return '';
  const clean = id.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 32);
  return clean;
}

function dedupeIds(custom) {
  const seen = new Set();
  custom.forEach((q, i) => {
    let id = q.id;
    while (seen.has(id)) {
      id = `q${i + 1}_${seen.size}`;
    }
    seen.add(id);
    q.id = id;
  });
}

module.exports = {
  CATALOG,
  CATALOG_KEYS,
  MAX_CUSTOM_QUESTIONS,
  CUSTOM_LABEL_MAX,
  CUSTOM_HELP_MAX,
  catalogEntry,
  resolveQuestions,
  hasQuestions,
};
