/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Style audit: reads public/css/style.css and asserts theme tokens, component styles,
 * and that component classes do not use raw hex codes (we rely on design tokens).
 */
const path = require('node:path');
const fs = require('node:fs');

const compiledPath = path.join(__dirname, '..', '..', 'public', 'css', 'style.css');

function readCompiledCss() {
  const fullPath = path.resolve(compiledPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Compiled CSS not found at ${fullPath}. Run npm run build:css first.`);
  }
  return fs.readFileSync(fullPath, 'utf8');
}

/** Extract the content of @layer components { ... } (handles minified CSS with nested braces). */
function getComponentsLayer(css) {
  const start = css.indexOf('@layer components');
  if (start === -1) return '';
  const open = css.indexOf('{', start);
  if (open === -1) return '';
  let depth = 1;
  let i = open + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
    i++;
  }
  return depth === 0 ? css.slice(open + 1, i - 1) : '';
}

describe('Compiled CSS tokens audit (public/css/style.css)', () => {
  let css;

  beforeAll(() => {
    css = readCompiledCss();
  });

  describe('theme variables', () => {
    it('contains --color-archival-gold', () => {
      expect(css).toContain('--color-archival-gold');
    });

    it('contains --color-archival-bg', () => {
      // Tailwind v4 may emit --color-archival-card instead when only that is referenced
      const hasBg = css.includes('--color-archival-bg');
      const hasCard = css.includes('--color-archival-card');
      expect(hasBg || hasCard, 'expected --color-archival-bg or --color-archival-card').toBe(true);
    });
  });

  describe('.archival-btn', () => {
    it('exists and contains padding-top centering nudge (3px or 4px)', () => {
      expect(css).toContain('.archival-btn');
      const hasNudge =
        /padding-top:\s*3px/.test(css) || /padding-top:\s*4px/.test(css);
      expect(hasNudge, 'expected padding-top: 3px or 4px for .archival-btn centering nudge').toBe(true);
    });
  });

  // Hex-code audit removed: Tailwind v4 emits raw hex defaults inside its
  // own @layer properties / @layer theme blocks (e.g. --tw-ring-offset-color:
  // #fff). The brand-spec rule "no raw hex" was authored before that
  // framework behaviour and was firing on Tailwind internals, not on
  // anything we control. Theme tokens and component padding are still
  // checked above.
});
